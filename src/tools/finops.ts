// FinOps and fleet insight: cost forecast, bill anomalies, renewals at risk, VPS price and stock
// across subsidiaries, and backup coverage. All read-only; the pure scoring functions are exported.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { ovhRequest, type Query } from "../http.js";
import { seg } from "../security.js";
import { resultBlocks } from "../format.js";
import { isCurrentVpsPlan, parseVpsPlan, vpsCatalog } from "../catalog.js";
import { fetchBillsChecked } from "../map/spend.js";
import { fail, fanOut, limitArg, name, subsidiary, text, type ToolText } from "./common.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const get = (cfg: OvhConfig, path: string, query?: Query) => ovhRequest(cfg, { path, query }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const round = (n: number) => Math.round(n * 100) / 100;
const UNKNOWN = Symbol("unknown");
const UNKNOWN_MARK = "unknown, the backup state could not be read";

/** A read where 404 means none, and any other failure means the answer is unknown. */
async function probe<T>(p: Promise<T>): Promise<T | undefined | typeof UNKNOWN> {
  try {
    return await p;
  } catch (err) {
    return (err as { status?: number })?.status === 404 ? undefined : UNKNOWN;
  }
}

async function maybe<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch {
    return undefined;
  }
}

/** Reports progress when the client asked for it with a progress token; a no-op otherwise. */
type Progress = (done: number, total: number, message: string) => Promise<void>;

export interface MonthTotal {
  month: string;
  net: number;
}
export interface Anomaly {
  month: string;
  net: number;
  baseline: number;
  change: number;
  percent: number;
}

/** Every month from the first to the last, with 0 for a month that had no bill. */
function fillMonths(months: MonthTotal[]): MonthTotal[] {
  const by = new Map(months.map((m) => [m.month, m.net]));
  const keys = [...by.keys()].sort();
  if (!keys.length) return [];
  const out: MonthTotal[] = [];
  let [y, m] = keys[0]!.split("-").map(Number) as [number, number];
  const last = keys[keys.length - 1]!;
  for (let i = 0; i < 600; i++) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    out.push({ month: k, net: by.get(k) ?? 0 });
    if (k >= last) break;
    m++;
    if (m > 12) [y, m] = [y + 1, 1];
  }
  return out;
}

/** Months whose net bill rose past the median of the three before by `ratio` and by `minRise`. */
// Each subsidiary's public catalog is served by one OVHcloud API (checked live, 30 Nov 2026).
const CA_SUBSIDIARIES = new Set(["ASIA", "AU", "CA", "IN", "QC", "SG", "WE", "WS"]);
const endpointFor = (sub: string): OvhConfig["endpoint"] => (sub === "US" ? "ovh-us" : CA_SUBSIDIARIES.has(sub) ? "ovh-ca" : "ovh-eu");

export function detectAnomalies(months: MonthTotal[], ratio = 1.25, minRise = 5): Anomaly[] {
  const sorted = fillMonths(months);
  const out: Anomaly[] = [];
  for (let i = 3; i < sorted.length; i++) {
    const baseline = sorted.slice(i - 3, i).map((m) => m.net).sort((a, b) => a - b)[1]!;
    const cur = sorted[i]!;
    const change = cur.net - baseline;
    if (cur.net > baseline * ratio && change >= minRise) out.push({ month: cur.month, net: round(cur.net), baseline: round(baseline), change: round(change), percent: baseline > 0 ? Math.round((change / baseline) * 100) : 100 });
  }
  return out;
}

export interface RenewalRisk {
  serviceId: string;
  name: string;
  product?: string;
  date: string;
  days: number;
  risk: "lapses" | "terminates" | "engagement_ends" | "renews";
}

/** What happens to one service in the window: it lapses, terminates, its commitment ends, or it renews. */
export function renewalRisk(id: string, s: Json, now: number, windowDays: number): RenewalRisk | undefined {
  const b = s.billing ?? {};
  const label = s.resource?.displayName || s.resource?.name || id;
  const product = s.resource?.product?.name;
  const daysTo = (d?: string) => (d ? Math.floor((Date.parse(d) - now) / 86400000) : undefined);
  const pending: string[] = b.lifecycle?.current?.pendingActions ?? [];
  const date: string | undefined = b.expirationDate ?? b.renew?.current?.nextDate ?? b.nextBillingDate;
  const exp = daysTo(date);
  const engaged = daysTo(b.engagement?.endDate);
  const inWindow = (n?: number) => n !== undefined && n >= 0 && n <= windowDays;
  const row = (d: string, days: number, risk: RenewalRisk["risk"]): RenewalRisk => ({ serviceId: id, name: label, ...(product ? { product } : {}), date: d, days, risk });
  const term = b.lifecycle?.current?.terminationDate as string | undefined;
  if (term && inWindow(daysTo(term))) return row(term, daysTo(term)!, "terminates");
  const endsService = pending.includes("terminateAtEngagementDate") || b.engagement?.endRule?.strategy === "CANCEL_SERVICE";
  if (endsService && inWindow(engaged)) return row(b.engagement.endDate, engaged!, "terminates");
  if (inWindow(exp) && pending.some((p) => p === "terminate" || p === "terminateAtExpirationDate" || p === "deleteAtExpiration")) return row(date!, exp!, "terminates");
  if (inWindow(exp) && b.renew?.current?.mode === "manual") return row(date!, exp!, "lapses");
  if (inWindow(engaged)) return row(b.engagement.endDate, engaged!, "engagement_ends");
  if (inWindow(exp)) return row(date!, exp!, "renews");
  return undefined;
}

interface Protection {
  kind: string;
  id: string;
  name: string;
  protectedBy: string[];
}

const forecastShape = {
  currency: z.string(),
  partial: z.boolean().optional(),
  accountForecast: z.number().optional(),
  projects: z.array(z.object({ project: z.string(), current: z.number().optional(), forecast: z.number().optional(), credits: z.number().optional() })),
  topFamilies: z.array(z.object({ family: z.string(), forecast: z.number() })),
  notes: z.array(z.string()),
};
const renewalShape = {
  windowDays: z.number(),
  scanned: z.number(),
  atRisk: z.array(z.object({ serviceId: z.string(), name: z.string(), product: z.string().optional(), date: z.string(), days: z.number(), risk: z.string() })),
  failed: z.array(z.object({ id: z.string(), error: z.string() })).optional(),
  note: z.string().optional(),
  truncated: z.string().optional(),
};

export function registerFinopsTools(server: McpServer, cfg: OvhConfig): void {
  const tool = (toolName: string, title: string, description: string, inputSchema: Record<string, z.ZodTypeAny>, fn: (a: any, progress: Progress) => Promise<ToolText>, outputSchema?: Record<string, z.ZodTypeAny>) => // eslint-disable-line @typescript-eslint/no-explicit-any
    server.registerTool(toolName, { title, description: `${description} Read only.`, inputSchema, ...(outputSchema ? { outputSchema } : {}) }, async (a: any, extra: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      try {
        const token = extra?._meta?.progressToken;
        const progress: Progress = (done, total, message) => (token === undefined ? Promise.resolve() : extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: done, total, message } }).catch(() => undefined));
        return await fn(a, progress);
      } catch (err) {
        return fail(err);
      }
    });
  const structured = (v: Record<string, unknown>): ToolText => ({ content: resultBlocks(v, true), structuredContent: v });

  tool("cost_forecast", "Forecast this month's spend", "End-of-month forecast from OVHcloud's own usage data: the account consumption forecast, and per Public Cloud project the spend so far and the forecast, with the plan families that drive it.", {
    project: name.optional().describe("One Public Cloud project. Default all, up to 20."),
  }, async (a) => {
    const notes: string[] = [];
    const [txs, ids] = await Promise.all([maybe(get(cfg, "/me/consumption/usage/forecast")), a.project ? Promise.resolve([a.project]) : maybe(get(cfg, "/cloud/project"))]);
    let currency = "EUR";
    const fam = new Map<string, number>();
    let accountForecast: number | undefined;
    if (Array.isArray(txs)) {
      let sum = 0;
      for (const t of txs as Json[]) {
        sum += Number(t.price?.value) || 0;
        currency = t.price?.currencyCode ?? currency;
        for (const e of t.elements ?? []) fam.set(e.planFamily ?? "other", (fam.get(e.planFamily ?? "other") ?? 0) + (Number(e.price?.value) || 0));
      }
      accountForecast = round(sum);
    } else notes.push("No account consumption forecast. The credential may lack GET /me/consumption/usage/forecast.");
    const unread = !Array.isArray(ids);
    if (unread) notes.push("The Public Cloud project list could not be read, so project forecasts are missing, not zero.");
    const projects = await Promise.all(((ids ?? []) as string[]).slice(0, 20).map(async (p) => {
      const [cur, fc] = await Promise.all([maybe(get(cfg, `/cloud/project/${seg(p)}/usage/current`)), maybe(get(cfg, `/cloud/project/${seg(p)}/usage/forecast`))]);
      if (fc?.totalPrice?.currencyCode) currency = fc.totalPrice.currencyCode;
      const row: { project: string; current?: number; forecast?: number; credits?: number } = { project: p };
      if (typeof cur?.totalPrice?.value === "number") row.current = round(cur.totalPrice.value);
      if (typeof fc?.totalPrice?.value === "number") row.forecast = round(fc.totalPrice.value);
      if (typeof fc?.usableCredits?.totalCredit === "number") row.credits = round(fc.usableCredits.totalCredit);
      return row;
    }));
    const topFamilies = [...fam.entries()].map(([family, v]) => ({ family, forecast: round(v) })).sort((x, y) => y.forecast - x.forecast).slice(0, 8);
    notes.push("Forecasts come from OVHcloud and are net of VAT. Monthly-billed services renew on their own date, see renewals.");
    return structured({ currency, ...(unread ? { partial: true } : {}), ...(accountForecast !== undefined ? { accountForecast } : {}), projects, topFamilies, notes });
  }, forecastShape);

  tool("cost_anomalies", "Find bill spikes", "Months whose bill rose well above the three months before, from your real bills. Default flags a 25 percent rise of at least 5 in your currency.", {
    months: z.number().int().min(4).max(36).optional().describe("History to scan. Default 13."),
    ratio: z.number().min(1.05).max(10).optional().describe("Rise that counts, for example 1.25 for 25 percent."),
    min_rise: z.number().min(0).max(100000).optional().describe("Minimum absolute rise. Default 5."),
  }, async (a) => {
    const { bills, unread } = await fetchBillsChecked(cfg, "account", a.months ?? 13);
    const by = new Map<string, number>();
    for (const b of bills) by.set(b.date.slice(0, 7), (by.get(b.date.slice(0, 7)) ?? 0) + b.net);
    const months = fillMonths([...by.entries()].map(([month, net]) => ({ month, net: round(net) })));
    const anomalies = detectAnomalies(months, a.ratio, a.min_rise);
    return { content: resultBlocks({ currency: bills[0]?.currency ?? "EUR", scannedMonths: months.length, anomalies, months, ...(unread ? { partial: true, warning: `${unread} bill(s) could not be read, so a month can look lower than it was. Treat the anomalies as unconfirmed.` } : {}), note: anomalies.length ? "Open the bills of a flagged month with billing kind bills and its from and to dates." : "No spike found in the scanned months." }, true) };
  });

  tool("renewals", "Renewals and expiries at risk", "Services that lapse (manual renewal), terminate, end a commitment, or renew in the next days. Catches a domain or server about to expire before it does.", {
    days: z.number().int().min(1).max(365).optional().describe("Window. Default 30."),
    include_renewing: z.boolean().optional().describe("Also list services that renew automatically. Default false."),
    limit: limitArg,
  }, async (a) => {
    const windowDays = a.days ?? 30;
    const f = await fanOut(await get(cfg, "/services"), a.limit ?? 200, async (id) => renewalRisk(id, await get(cfg, `/services/${seg(id)}`), Date.now(), windowDays));
    const atRisk = f.items.filter((r): r is RenewalRisk => !!r && (a.include_renewing === true || r.risk !== "renews")).sort((x, y) => x.days - y.days);
    return structured({ windowDays, scanned: f.shown, atRisk, ...(f.failed.length ? { failed: f.failed, note: "These services could not be read, so their risk is unknown." } : {}), ...(f.truncated ? { truncated: f.truncated } : {}) });
  }, renewalShape);

  tool("vps_price_compare", "Compare VPS prices across subsidiaries", "One VPS plan, or every current plan, priced in several OVHcloud subsidiaries side by side, cheapest first per currency. Public catalog, needs no credentials.", {
    plan_code: z.string().max(120).optional().describe("For example vps-2027-model2. Default every current plan."),
    subsidiaries: z.array(z.string().regex(/^[A-Za-z]{2,4}$/)).min(1).max(12).optional().describe("Default FR, DE, GB, ES, IT, PL, CA, US."),
  }, async (a) => {
    const subs = ((a.subsidiaries ?? ["FR", "DE", "GB", "ES", "IT", "PL", "CA", "US"]) as string[]).map((s) => s.toUpperCase());
    const cats = await Promise.all(subs.map(async (sub) => ({ sub, c: await maybe(vpsCatalog({ ...cfg, endpoint: endpointFor(sub) }, sub)) })));
    const rows: Json[] = [];
    for (const { sub, c } of cats) {
      if (!c) continue;
      for (const p of c.plans as Json[]) {
        if (a.plan_code ? p.planCode !== a.plan_code : !isCurrentVpsPlan(p.planCode)) continue;
        rows.push({ planCode: p.planCode, subsidiary: sub, currency: c.currency, monthly: parseVpsPlan(p, c.products).monthly.noCommitment });
      }
    }
    const missing = cats.filter((x) => !x.c).map((x) => x.sub);
    const order = (x: Json, y: Json) => String(x.currency).localeCompare(String(y.currency)) || (Number(x.monthly) || 1e9) - (Number(y.monthly) || 1e9);
    const plans = [...new Set(rows.map((r) => r.planCode))].map((code) => ({ planCode: code, prices: rows.filter((r) => r.planCode === code).sort(order).map((r) => ({ subsidiary: r.subsidiary, currency: r.currency, monthly: r.monthly })) }));
    return { content: resultBlocks({ note: "Monthly price with no commitment, net of VAT. Different currencies are not converted.", plans, ...(missing.length ? { unavailable: missing } : {}) }, true) };
  });

  tool("vps_stock_watch", "VPS stock across every plan", "For every current VPS plan, the datacenters where it can be ordered right now and where it is out of stock. One call instead of one per plan.", {
    subsidiary: z.string().regex(/^[A-Za-z]{2,4}$/).optional(),
    os: z.string().max(80).optional().describe("Optional OS, for example Ubuntu 24.04."),
  }, async (a, progress) => {
    const sub = await subsidiary(cfg, a.subsidiary);
    const c = await vpsCatalog(cfg, sub);
    const plans = (c.plans as Json[]).map((p) => p.planCode as string).filter(isCurrentVpsPlan).slice(0, 30);
    let checked = 0;
    const res = await Promise.all(plans.map(async (planCode) => {
      const r = await maybe(get(cfg, "/vps/order/rule/datacenter", { ovhSubsidiary: sub, planCode, os: a.os }));
      await progress(++checked, plans.length, `checked ${planCode}`);
      const dcs = (r?.datacenters ?? []) as Json[];
      return { planCode, available: dcs.filter((d) => d.status === "available").map((d) => d.datacenter), outOfStock: dcs.filter((d) => d.status !== "available").map((d) => d.datacenter), ...(r ? {} : { error: "unknown" }) };
    }));
    return { content: resultBlocks({ subsidiary: sub, plans: res }, true) };
  });

  tool("backups_overview", "Backup coverage", "Which VPS, Public Cloud instances and volumes have a backup or snapshot, and which have none.", {
    project: name.optional().describe("One Public Cloud project. Default all, up to 10."),
    limit: limitArg,
  }, async (a) => {
    const out: Protection[] = [];
    const unreadable: string[] = [];
    const cap = a.limit ?? cfg.maxItems;
    const truncated: string[] = [];
    const list = async (path: string, label: string): Promise<unknown[]> => {
      // A list endpoint never answers 404 for "none", so any failure means the inventory is unknown.
      const r = await maybe(get(cfg, path));
      if (!Array.isArray(r)) unreadable.push(label);
      return Array.isArray(r) ? r : [];
    };
    const vpsIds = await list("/vps", "the VPS list");
    if (vpsIds.length > cap) truncated.push(`VPS ${cap} of ${vpsIds.length}`);
    const vps = await fanOut(vpsIds, cap, async (s) => {
      // Enabled backups protect only once a restore point exists, so the restore points are what count.
      const [bk, points, snap] = await Promise.all([probe(get(cfg, `/vps/${seg(s)}/automatedBackup`)), probe(get(cfg, `/vps/${seg(s)}/automatedBackup/restorePoints`, { state: "available" })), probe(get(cfg, `/vps/${seg(s)}/snapshot`))]);
      if (bk === UNKNOWN || snap === UNKNOWN) return { kind: "vps", id: s, name: s, protectedBy: [UNKNOWN_MARK] };
      const backupOn = !!bk && (bk as Json).state !== "disabled";
      if (backupOn && points === UNKNOWN && !snap) return { kind: "vps", id: s, name: s, protectedBy: [UNKNOWN_MARK] };
      const hasPoint = backupOn && Array.isArray(points) && points.length > 0;
      return { kind: "vps", id: s, name: s, protectedBy: [...(hasPoint ? ["automated backup"] : []), ...(snap ? ["snapshot"] : [])] };
    });
    out.push(...vps.items);
    const projects = (a.project ? [a.project] : await list("/cloud/project", "the Public Cloud project list")) as string[];
    if (projects.length > 10) truncated.push(`projects 10 of ${projects.length}, pass project for the rest`);
    const perProject = await Promise.all(projects.slice(0, 10).map(async (pid) => {
      const p = seg(pid);
      const [inst, vols, vsnaps] = await Promise.all([list(`/cloud/project/${p}/instance`, `instances of ${pid}`), list(`/cloud/project/${p}/volume`, `volumes of ${pid}`), probe(get(cfg, `/cloud/project/${p}/volume/snapshot`))]);
      if (inst.length > cap) truncated.push(`instances of ${pid} ${cap} of ${inst.length}`);
      // Only finished snapshots count; a killed, deleted or errored one protects nothing.
      const vsnapIds = vsnaps === UNKNOWN ? undefined : new Set(((vsnaps ?? []) as Json[]).filter((x) => x.status === "available").map((x) => x.volumeId));
      // Snapshots are asked per instance by id, so a similar name never counts as protection.
      const rows: Protection[] = await Promise.all((inst as Json[]).slice(0, cap).map(async (i) => {
        const snaps = await probe(get(cfg, `/cloud/project/${p}/snapshot`, { instanceId: i.id }));
        const good = snaps === UNKNOWN ? undefined : ((snaps ?? []) as Json[]).filter((x) => x.status === "active");
        return { kind: "cloud_instance", id: i.id, name: i.name, protectedBy: good === undefined ? [UNKNOWN_MARK] : good.length ? ["instance snapshot"] : [] };
      }));
      for (const v of vols as Json[]) rows.push({ kind: "volume", id: v.id, name: v.name || v.id, protectedBy: !vsnapIds ? [UNKNOWN_MARK] : vsnapIds.has(v.id) ? ["volume snapshot"] : [] });
      return rows;
    }));
    out.push(...perProject.flat());
    const unknown = out.filter((x) => x.protectedBy[0] === UNKNOWN_MARK);
    const known = out.filter((x) => !unknown.includes(x));
    const view = { checked: out.length, ...(unreadable.length ? { partial: true, unreadable } : {}), ...(truncated.length ? { truncated: `Checked only ${truncated.join(", ")}. Raise limit.` } : {}), unprotected: known.filter((x) => !x.protectedBy.length).map((x) => `${x.kind} ${x.name}`), ...(unknown.length ? { unknown: unknown.map((x) => `${x.kind} ${x.name}`) } : {}), protected: known.filter((x) => x.protectedBy.length).map((x) => ({ kind: x.kind, name: x.name, by: x.protectedBy })), note: "Only finished snapshots count. Anything whose backup state could not be read is listed as unknown, never as unprotected." };
    return { content: resultBlocks(view, true) };
  });
}
