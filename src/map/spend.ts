// Spend history from your real OVHcloud bills (/me/bill), month by month, next to the map's
// estimate of the current monthly run rate. Read-only, and only totals are kept.
import type { OvhConfig } from "../config.js";
import { ovhRequest } from "../http.js";
import { seg } from "../security.js";
import { oneLine } from "../text.js";
import type { InfraGraph } from "./types.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** One bill, reduced to what the history needs. No PDF link, no password, no address. */
export interface BillSummary {
  account: string;
  billId: string;
  date: string;
  net: number;
  tax: number;
  gross: number;
  currency: string;
}

export interface SpendMonth {
  month: string;
  net: number;
  tax: number;
  gross: number;
  bills: number;
}

export interface SpendReport {
  source: "live" | "sample";
  currency: string;
  generatedAt: string;
  months: SpendMonth[];
  /** The map's estimate of what the estate costs per month today. */
  runRate: number;
  /** Mean net of the last three finished months with bills. */
  recentAverage: number | null;
  /** Change of the last finished month against the one before, in percent. */
  lastChange: number | null;
  biggestBills: Array<{ account: string; billId: string; date: string; net: number }>;
  summary: string;
  notes: string[];
}

const MAX_BILLS = 240;
const round = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Reads the bills of the last `months` months, newest first, capped at MAX_BILLS. */
export async function fetchBills(cfg: OvhConfig, account: string, months = 24, now = Date.now()): Promise<BillSummary[]> {
  const from = new Date(now);
  from.setUTCMonth(from.getUTCMonth() - months);
  const ids = ((await ovhRequest(cfg, { path: "/me/bill", query: { "date.from": from.toISOString().slice(0, 10) } })) ?? []) as unknown[];
  const list = (Array.isArray(ids) ? ids : []).map(String).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).slice(0, MAX_BILLS);
  const rows = await Promise.all(list.map(async (id) => {
    try {
      return (await ovhRequest(cfg, { path: `/me/bill/${seg(id)}` })) as Json;
    } catch {
      return undefined;
    }
  }));
  return rows.filter((b): b is Json => !!b && typeof b.date === "string").map((b) => ({
    account,
    billId: oneLine(b.billId, 40),
    date: b.date,
    net: round(num(b.priceWithoutTax?.value)),
    tax: round(num(b.tax?.value)),
    gross: round(num(b.priceWithTax?.value)),
    currency: b.priceWithoutTax?.currencyCode ?? "EUR",
  }));
}

const money = (v: number, currency: string) => new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(v);

/** Folds bills into months and compares them with the map's run rate. Pure, so it is tested offline. */
export function spendReport(graph: InfraGraph, bills: BillSummary[], now = new Date()): SpendReport {
  const currency = bills[0]?.currency ?? graph.currency;
  const byMonth = new Map<string, SpendMonth>();
  const seen = new Set<string>();
  for (const b of bills) {
    const key = `${b.account}\u0000${b.billId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const month = b.date.slice(0, 7);
    const m = byMonth.get(month) ?? { month, net: 0, tax: 0, gross: 0, bills: 0 };
    m.net = round(m.net + b.net);
    m.tax = round(m.tax + b.tax);
    m.gross = round(m.gross + b.gross);
    m.bills++;
    byMonth.set(month, m);
  }
  const months = [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month));
  const current = now.toISOString().slice(0, 7);
  const finished = months.filter((m) => m.month < current);
  const recent = finished.slice(0, 3);
  const recentAverage = recent.length ? round(recent.reduce((s, m) => s + m.net, 0) / recent.length) : null;
  const lastChange = finished.length >= 2 && finished[1]!.net > 0 ? Math.round(((finished[0]!.net - finished[1]!.net) / finished[1]!.net) * 1000) / 10 : null;
  const runRate = graph.totals.monthly;
  const biggestBills = [...bills].sort((a, b) => b.net - a.net).slice(0, 5).map((b) => ({ account: b.account, billId: b.billId, date: b.date.slice(0, 10), net: b.net }));
  let summary: string;
  if (!seen.size) summary = `No bills in the last 24 months. The map estimates ${money(runRate, currency)} a month for what runs now.`;
  else {
    const parts = [`${seen.size} bill(s) over ${months.length} month(s).`];
    if (recentAverage !== null) parts.push(`The last ${recent.length} finished month(s) averaged ${money(recentAverage, currency)} net.`);
    if (lastChange !== null) parts.push(`${finished[0]!.month} was ${lastChange >= 0 ? "up" : "down"} ${Math.abs(lastChange)}% on the month before.`);
    parts.push(`The map estimates ${money(runRate, currency)} a month for what runs now.`);
    summary = parts.join(" ");
  }
  return {
    source: graph.source,
    currency,
    generatedAt: now.toISOString(),
    months,
    runRate,
    recentAverage,
    lastChange,
    biggestBills,
    summary,
    notes: [
      "Bill totals come from OVHcloud and are exact. A bill is dated when it is issued, so prepaid periods land in the month they were billed.",
      "The run rate is the map's estimate from renewal and catalog prices, net of VAT.",
      "Bills are kept on this computer as totals only (id, date, amounts), so the history stays visible after OVHcloud's own list moves on.",
    ],
  };
}
