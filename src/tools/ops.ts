// Guarded day-two operations: Public Cloud power and snapshots, dedicated reboot, reverse DNS,
// and DNS as a plan then apply, with a plan id so a changed zone is never applied blindly.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { ovhRequest } from "../http.js";
import { seg } from "../security.js";
import { resultBlocks } from "../format.js";
import { DATA_FENCE } from "../text.js";
import { cloudAddonRate } from "../catalog.js";
import { HUMAN_DECLINED, READ_ONLY_MSG, askHuman, fail, guard, name, subsidiary, text, type ToolText } from "./common.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const call = (cfg: OvhConfig, method: string, path: string, body?: unknown) => ovhRequest(cfg, { method, path, body }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const confirm = z.boolean().optional().describe("Must be true to proceed.");
const project = name.describe("Public Cloud project id.");

export interface DnsRecord {
  fieldType: string;
  subDomain: string;
  target: string;
  ttl?: number;
}
export interface DnsStep {
  op: "create" | "update" | "delete" | "keep";
  fieldType: string;
  subDomain: string;
  target: string;
  ttl?: number;
  id?: number;
  from?: { target: string; ttl?: number };
}

// Host names compare case-insensitively without the final dot; every other target is exact.
const HOSTNAME_TYPES = new Set(["CNAME", "DNAME", "MX", "NS", "PTR", "SRV"]);
const norm = (t: string, type: string) => {
  if (type === "TXT" || type === "SPF") return t.trim().replace(/^"|"$/g, "");
  // The final dot is meaningful: without it OVHcloud appends the zone, so only case is folded.
  return HOSTNAME_TYPES.has(type) ? t.trim().toLowerCase() : t.trim();
};

/**
 * The diff from the current records to the desired ones, per type and subdomain. Only the
 * pairs named in desired are touched. With prune, other targets of those pairs are deleted.
 */
export function planDns(current: Array<DnsRecord & { id: number }>, desired: DnsRecord[], prune: boolean): DnsStep[] {
  const steps: DnsStep[] = [];
  // Owner names are case-insensitive in DNS, so www and WWW are the same pair.
  const key = (r: DnsRecord) => `${r.fieldType}|${r.subDomain.toLowerCase()}`;
  const pool = new Map<string, Array<DnsRecord & { id: number }>>();
  for (const r of current) pool.set(key(r), [...(pool.get(key(r)) ?? []), r]);
  const used = new Set<number>();
  for (const d of desired) {
    const same = (pool.get(key(d)) ?? []).filter((r) => !used.has(r.id));
    const exact = same.find((r) => norm(r.target, r.fieldType) === norm(d.target, d.fieldType));
    if (exact) {
      used.add(exact.id);
      const ttlChanged = d.ttl !== undefined && d.ttl !== exact.ttl;
      steps.push(ttlChanged ? { op: "update", ...d, id: exact.id, from: { target: exact.target, ttl: exact.ttl } } : { op: "keep", ...d, id: exact.id, ttl: exact.ttl });
      continue;
    }
    // A single-valued type such as CNAME is changed in place rather than duplicated.
    const single = ["CNAME", "DNAME"].includes(d.fieldType) ? same[0] : undefined;
    if (single) {
      used.add(single.id);
      steps.push({ op: "update", ...d, id: single.id, from: { target: single.target, ttl: single.ttl } });
    } else steps.push({ op: "create", ...d });
  }
  if (prune) {
    const named = new Set(desired.map(key));
    for (const r of current) if (named.has(key(r)) && !used.has(r.id)) steps.push({ op: "delete", fieldType: r.fieldType, subDomain: r.subDomain, target: r.target, ttl: r.ttl, id: r.id });
  }
  return steps;
}

/** A short, stable id for a plan, so apply can refuse when the zone moved since the plan. */
export const planId = (zone: string, steps: DnsStep[]): string => createHash("sha256").update(JSON.stringify([zone, steps.filter((s) => s.op !== "keep")])).digest("hex").slice(0, 12);

const MAX_RECORDS = 500;

const recordSchema = z.object({
  fieldType: z.enum(["A", "AAAA", "CAA", "CNAME", "DKIM", "DMARC", "DNAME", "HTTPS", "LOC", "MX", "NAPTR", "NS", "PTR", "RP", "SPF", "SRV", "SSHFP", "SVCB", "TLSA", "TXT"]),
  subDomain: z.string().max(200).regex(/^[A-Za-z0-9._*-]*$/).describe("Empty for the apex."),
  target: z.string().min(1).max(4000),
  ttl: z.number().int().min(0).max(86400).optional(),
});

export function registerOpsTools(server: McpServer, cfg: OvhConfig): void {
  const tool = (toolName: string, title: string, description: string, inputSchema: Record<string, z.ZodTypeAny>, fn: (a: any) => Promise<ToolText>) => // eslint-disable-line @typescript-eslint/no-explicit-any
    server.registerTool(toolName, { title, description, inputSchema }, async (a: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      try {
        return await fn(a);
      } catch (err) {
        return fail(err);
      }
    });

  const send = async (o: { method: string; path: string; body?: unknown; confirm?: boolean; label: string; preview?: string; done: string; billed?: boolean }): Promise<ToolText> => {
    const refused = guard(cfg, o);
    if (refused) return refused;
    if (o.billed && (await askHuman(server, `${o.label}. ${o.preview ?? "This is billed."}`)) === "decline") return text(HUMAN_DECLINED, true);
    const res = await call(cfg, o.method, o.path, o.body);
    return { content: [{ type: "text", text: o.done }, ...(res === null || res === undefined ? [] : resultBlocks(res, false))] };
  };

  tool("cloud_instance_power", "Start, stop or reboot an instance", "Start, stop, or soft or hard reboot a Public Cloud instance. Free. Stop and reboot interrupt it, so they need confirm true. A stopped instance is still billed.", {
    project, instance_id: name.describe("Instance id."), action: z.enum(["start", "stop", "reboot_soft", "reboot_hard"]), confirm,
  }, async (a) => {
    const base = `/cloud/project/${seg(a.project)}/instance/${seg(a.instance_id)}`;
    const reboot = a.action.startsWith("reboot");
    return send({ method: "POST", path: reboot ? `${base}/reboot` : `${base}/${a.action}`, body: reboot ? { type: a.action === "reboot_hard" ? "hard" : "soft" } : undefined, confirm: a.confirm, label: `${a.action} on instance ${a.instance_id}`, done: `${a.action} of ${a.instance_id} accepted.` });
  });

  tool("cloud_snapshot", "Snapshot an instance or a volume", "Take a snapshot of a Public Cloud instance or block volume. Billed per GB stored. Needs OVH_MCP_ALLOW_BILLED=1 and confirm true; without confirm it shows the catalog rate.", {
    project, kind: z.enum(["instance", "volume"]), id: name.describe("Instance or volume id."), snapshot_name: z.string().min(1).max(100), confirm,
  }, async (a) => {
    if (cfg.readOnly) return text(READ_ONLY_MSG, true);
    const p = seg(a.project);
    const path = a.kind === "instance" ? `/cloud/project/${p}/instance/${seg(a.id)}/snapshot` : `/cloud/project/${p}/volume/${seg(a.id)}/snapshot`;
    let preview = "";
    if (a.confirm !== true || cfg.allowBilled) {
      const code = a.kind === "instance" ? "snapshot.consumption" : "volume.snapshot.consumption";
      const r = await cloudAddonRate(cfg, await subsidiary(cfg), code).catch(() => undefined);
      preview = r ? `Catalog rate ${r.rate} ${r.currency} per GB per hour (${code}), about ${Math.round(r.rate * 730 * 1e4) / 1e4} ${r.currency} per GB per month, net of VAT.` : "Billed per GB stored. Check the public catalog for the rate.";
    }
    const body = a.kind === "instance" ? { snapshotName: a.snapshot_name } : { name: a.snapshot_name, description: "ovh-mcp snapshot" };
    return send({ method: "POST", path, body, confirm: a.confirm, label: `Snapshot of ${a.kind} ${a.id}`, preview, done: "Snapshot accepted. It is billed while it is stored. Remove it with ovh_request DELETE when done.", billed: true });
  });

  tool("dedicated_reboot", "Reboot a dedicated server", "Hard reboot a dedicated server. Free, but it interrupts everything on the server, so it needs confirm true.", {
    service_name: name.describe("Dedicated server name, for example ns1234567.ip-1-2-3.eu."), confirm,
  }, (a) => send({ method: "POST", path: `/dedicated/server/${seg(a.service_name)}/reboot`, confirm: a.confirm, label: `Rebooting ${a.service_name}`, done: `Reboot of ${a.service_name} queued as a task.` }));

  tool("ip_reverse", "Reverse DNS of an IP", "Read, set or delete the reverse DNS (PTR) of an IP you own. Free. Set is idempotent; delete needs confirm true.", {
    ip_block: z.string().min(3).max(60).regex(/^[0-9a-fA-F:./]+$/).describe("The IP block it belongs to, for example 1.2.3.4/32."),
    ip: z.string().min(3).max(45).regex(/^[0-9a-fA-F:.]+$/).optional().describe("The single IP. Default the block address."),
    action: z.enum(["get", "set", "delete"]),
    reverse: z.string().max(253).regex(/^[A-Za-z0-9.-]+\.?$/).optional().describe("Hostname for set, for example mail.example.com."),
    confirm,
  }, async (a) => {
    const block = seg(a.ip_block);
    const ip = a.ip ?? a.ip_block.split("/")[0];
    if (a.action === "get") {
      if (a.ip) {
        const r = await call(cfg, "GET", `/ip/${block}/reverse/${seg(a.ip)}`); // the requested address, never the block
        return { content: resultBlocks({ count: 1, items: [{ ip: r.ipReverse, reverse: r.reverse }] }, false) };
      }
      const ids = ((await call(cfg, "GET", `/ip/${block}/reverse`)) ?? []) as string[];
      const rows = await Promise.all(ids.slice(0, 50).map((i) => call(cfg, "GET", `/ip/${block}/reverse/${seg(i)}`)));
      return { content: resultBlocks({ total: ids.length, items: rows.map((r: Json) => ({ ip: r.ipReverse, reverse: r.reverse })), ...(ids.length > 50 ? { truncated: `Showing 50 of ${ids.length}. Pass ip for one address.` } : {}) }, false) };
    }
    if (a.action === "delete") return send({ method: "DELETE", path: `/ip/${block}/reverse/${seg(ip)}`, confirm: a.confirm, label: `Deleting the reverse of ${ip}`, done: `Reverse of ${ip} deleted.` });
    if (!a.reverse) throw new Error("needs reverse for action set");
    return send({ method: "POST", path: `/ip/${block}/reverse`, body: { ipReverse: ip, reverse: a.reverse }, label: `Setting the reverse of ${ip}`, done: `Reverse of ${ip} set to ${a.reverse}. OVHcloud checks that the name resolves to the IP first.` });
  });

  const currentRecords = async (zone: string, desired: DnsRecord[]): Promise<Array<DnsRecord & { id: number }>> => {
    const z0 = seg(zone);
    await call(cfg, "GET", `/domain/zone/${z0}`); // a missing zone fails here, before any plan is shown
    const pairs = [...new Set(desired.map((d) => `${d.fieldType}|${d.subDomain}`))].map((p) => p.split("|") as [string, string]);
    // A failed read must stop the plan; an empty list here would turn into creates.
    const lists = await Promise.all(pairs.map(([fieldType, subDomain]) => ovhRequest(cfg, { path: `/domain/zone/${z0}/record`, query: { fieldType, subDomain } }) as Promise<unknown[]>));
    const ids = [...new Set(lists.flat().map(Number))];
    if (ids.length > MAX_RECORDS) throw new Error(`needs fewer records: these types and subdomains hold ${ids.length}, above ${MAX_RECORDS}. Plan fewer at a time.`);
    const rows = await Promise.all(ids.map((id) => call(cfg, "GET", `/domain/zone/${z0}/record/${seg(id)}`)));
    return rows.map((r: Json) => ({ id: Number(r.id), fieldType: r.fieldType, subDomain: r.subDomain ?? "", target: r.target, ttl: r.ttl }));
  };
  const dnsArgs = {
    zone: name.describe("Zone, for example example.com."),
    records: z.array(recordSchema).min(1).max(100).describe("The records you want to exist."),
    prune: z.boolean().optional().describe("Also delete other targets of the same type and subdomain. Default false."),
  };

  tool("dns_plan", "Plan DNS changes", "Dry run. Compares the records you want with the zone and returns the creates, updates, deletes and records already in place, plus a plan_id. Changes nothing. Then run dns_apply with the same input.", dnsArgs, async (a) => {
    const steps = planDns(await currentRecords(a.zone, a.records), a.records, a.prune === true);
    const count = (op: string) => steps.filter((s) => s.op === op).length;
    // Targets are shown whole, a DKIM key runs past any display cap, and the fence marks them as data.
    const plan = { zone: a.zone, plan_id: planId(a.zone, steps), summary: { create: count("create"), update: count("update"), delete: count("delete"), keep: count("keep") }, steps };
    return { content: [{ type: "text", text: JSON.stringify(plan) }, { type: "text", text: DATA_FENCE }] };
  });

  /** Publishes the zone; returns why it failed, or undefined when it worked. */
  const publish = (z0: string): Promise<string | undefined> => call(cfg, "POST", `/domain/zone/${z0}/refresh`).then(() => undefined, (err: unknown) => (err instanceof Error ? err.message : String(err)));
  const applyStep = (z0: string, s: DnsStep): Promise<unknown> => {
    const ttl = s.ttl !== undefined ? { ttl: s.ttl } : {};
    if (s.op === "create") return call(cfg, "POST", `/domain/zone/${z0}/record`, { fieldType: s.fieldType, subDomain: s.subDomain, target: s.target, ...ttl });
    if (s.op === "update") return call(cfg, "PUT", `/domain/zone/${z0}/record/${seg(s.id!)}`, { subDomain: s.subDomain, target: s.target, ...ttl });
    return call(cfg, "DELETE", `/domain/zone/${z0}/record/${seg(s.id!)}`);
  };

  tool("dns_apply", "Apply DNS changes", "Applies the dns_plan for the same input, then refreshes the zone. Idempotent: records already in place are kept. Needs confirm true; pass plan_id from dns_plan to refuse if the zone changed since.", {
    ...dnsArgs, plan_id: z.string().regex(/^[0-9a-f]{12}$/).optional().describe("plan_id from dns_plan."), confirm,
  }, async (a) => {
    if (cfg.readOnly) return text(READ_ONLY_MSG, true);
    const z0 = seg(a.zone);
    const steps = planDns(await currentRecords(a.zone, a.records), a.records, a.prune === true);
    const id = planId(a.zone, steps);
    const work = steps.filter((s) => s.op !== "keep");
    if (!work.length) {
      // A retry after a failed refresh lands here, so the zone is published again either way.
      if (a.confirm === true) {
        const failed = await publish(z0);
        if (failed) return text(`Every record is in place, but publishing the zone failed: ${failed} Run dns_apply again to publish.`, true);
      }
      return text({ zone: a.zone, plan_id: id, applied: 0, refreshed: a.confirm === true, note: "Nothing to change. Every record is already in place." });
    }
    if (a.plan_id && a.plan_id !== id) return text(`Refused. The zone changed since dns_plan: plan ${a.plan_id} is now ${id}. Run dns_plan again.`, true);
    if (a.confirm !== true) return text(`DNS GUARD. ${work.length} change(s) to ${a.zone}. Re-run with confirm set to true. ${JSON.stringify({ plan_id: id, steps: work })}`, true);
    const done: string[] = [];
    for (const s of work) {
      try {
        await applyStep(z0, s); // BESTPRACTICE_OK changes to one zone run in order so a failure stops cleanly
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        return text(`Stopped at ${s.op} ${s.fieldType} ${s.subDomain || "@"} ${s.target}: ${why} ${JSON.stringify({ zone: a.zone, applied: done.length, done, refreshed: false })} The applied changes are staged, not yet published. Run dns_plan again, then dns_apply with the new plan_id; it plans only what is left and publishes the zone at the end.`, true);
      }
      done.push(`${s.op} ${s.fieldType} ${s.subDomain || "@"} ${s.target}`);
    }
    const failed = await publish(z0);
    if (failed) return text(`All changes were applied but publishing the zone failed: ${failed} ${JSON.stringify({ zone: a.zone, applied: done.length, done, refreshed: false })} They are staged, not yet published. Run dns_apply again with the same records; it finds nothing left to change and publishes the zone.`, true);
    return text({ zone: a.zone, plan_id: id, applied: done.length, done, refreshed: true });
  });
}
