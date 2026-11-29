// Builds the spend report for a workspace: fresh bills from every account, merged into the
// local history, then folded by month. One unreadable account never sinks the rest.
import type { OvhConfig } from "../config.js";
import { discoverAccounts, readStored } from "./accounts.js";
import { settleWithLimit } from "./limit.js";
import { ACCOUNT_CONCURRENCY } from "./collect.js";
import { fetchBills, spendReport, type BillSummary, type SpendReport } from "./spend.js";
import { mergeHistory, readHistory } from "./spend-store.js";
import type { InfraGraph } from "./types.js";

const DAY = 86_400_000;

export async function liveSpend(cfg: OvhConfig, env: NodeJS.ProcessEnv, graph: InfraGraph, opts: { workspace?: string; months?: number; save?: boolean } = {}): Promise<SpendReport> {
  const accounts = discoverAccounts(cfg, env, readStored(env)).filter((a) => opts.workspace === undefined || a.workspace === opts.workspace);
  const results = await settleWithLimit(accounts, ACCOUNT_CONCURRENCY, (a) => fetchBills(a.cfg, a.name, opts.months ?? 24));
  const fresh = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const names = new Set(accounts.map((a) => a.name));
  let all: BillSummary[];
  try {
    all = opts.save === false ? [...readHistory(env), ...fresh] : mergeHistory(env, fresh);
  } catch {
    all = [...readHistory(env), ...fresh];
  }
  const since = new Date(Date.now() - (opts.months ?? 24) * 31 * DAY).toISOString();
  const report = spendReport(graph, all.filter((b) => names.has(b.account) && b.date >= since));
  const failed = results.map((r, i) => (r.status === "rejected" ? accounts[i]!.name : "")).filter(Boolean);
  if (failed.length) report.notes.unshift(`Bills could not be read for ${failed.join(", ")}. Months shown for them come from the local history only.`);
  return report;
}

/** Twelve months of plausible bills for the sample estate, no network call. */
export function sampleSpend(graph: InfraGraph, now = new Date()): SpendReport {
  const bills: BillSummary[] = [];
  const base = graph.totals.monthly;
  for (let i = 1; i <= 12; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 2));
    const net = Math.round(base * (0.82 + 0.03 * ((12 - i) % 7)) * 100) / 100;
    bills.push({ account: "Acme GmbH", billId: `FR${String(5_000_000 + i).padStart(8, "0")}`, date: d.toISOString(), net, tax: Math.round(net * 0.19 * 100) / 100, gross: Math.round(net * 1.19 * 100) / 100, currency: "EUR" });
  }
  return { ...spendReport(graph, bills, now), source: "sample" };
}
