// The cheap live-status poll: VPS, instance and dedicated server states, read-only GETs.
import type { OvhConfig } from "../config.js";
import { ovhRequest } from "../http.js";
import { seg } from "../security.js";
import { discoverAccounts, readStored, type AccountRef } from "./accounts.js";
import { settleWithLimit } from "./limit.js";
import { ACCOUNT_CONCURRENCY } from "./collect.js";
import { sampleGraph } from "./sample.js";
import type { LiveEntry, StatusSnapshot } from "./status.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const get = (cfg: OvhConfig, path: string) => ovhRequest(cfg, { path }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const MAX_POLLED = 200;

async function poll(ref: AccountRef): Promise<{ entries: Record<string, LiveEntry>; failed: string[] }> {
  const { cfg, name: acct } = ref;
  const entries: Record<string, LiveEntry> = {};
  const failed: string[] = [];
  const S = `p:${acct}/services`;
  const [vps, ded, projects] = await Promise.all([get(cfg, "/vps"), get(cfg, "/dedicated/server"), get(cfg, "/cloud/project")]);
  const states = await Promise.allSettled([
    ...((vps ?? []) as string[]).slice(0, MAX_POLLED).map(async (s) => ({ s, kind: "vps", v: (await get(cfg, `/vps/${seg(s)}`)) as Json })),
    ...((ded ?? []) as string[]).slice(0, MAX_POLLED).map(async (s) => ({ s, kind: "ded", v: (await get(cfg, `/dedicated/server/${seg(s)}`)) as Json })),
  ]);
  for (const r of states) {
    if (r.status !== "fulfilled") continue;
    const { s, kind, v } = r.value;
    entries[kind === "vps" ? `${S}/vps:${s}` : `${S}/ded:${s}`] = { status: v.state };
  }
  await Promise.all(((projects ?? []) as string[]).slice(0, MAX_POLLED).map(async (pid) => {
    try {
      for (const i of (await get(cfg, `/cloud/project/${seg(pid)}/instance`)) as Json[]) entries[`p:${acct}/${pid}/inst:${i.id}`] = { status: i.status };
    } catch {
      failed.push(`p:${acct}/${pid}`);
    }
  }));
  return { entries, failed };
}

export async function collectStatuses(base: OvhConfig, env: NodeJS.ProcessEnv = process.env, opts: { workspace?: string; accounts?: AccountRef[] } = {}): Promise<StatusSnapshot> {
  const all = opts.accounts ?? discoverAccounts(base, env, readStored(env));
  const accounts = all.filter((a) => opts.workspace === undefined || a.workspace === opts.workspace);
  const results = await settleWithLimit(accounts, ACCOUNT_CONCURRENCY, poll);
  const snap: StatusSnapshot = { checkedAt: new Date().toISOString(), entries: {}, failedProjects: [] };
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      snap.failedProjects.push(`p:${accounts[i]!.name}/services`);
      return;
    }
    Object.assign(snap.entries, r.value.entries);
    snap.failedProjects.push(...r.value.failed);
  });
  if (opts.workspace !== undefined) snap.workspace = opts.workspace;
  return snap;
}

/** The sample estate's states, with no network call. */
export function sampleStatuses(workspace?: string): StatusSnapshot {
  const entries: Record<string, LiveEntry> = {};
  for (const n of sampleGraph().nodes) if (n.kind === "vps" || n.kind === "instance" || n.kind === "dedicated") entries[n.id] = { status: n.status };
  const snap: StatusSnapshot = { checkedAt: new Date().toISOString(), entries, failedProjects: [] };
  if (workspace !== undefined) snap.workspace = workspace;
  return snap;
}
