// Public order catalogs: VPS plans with per-commitment prices, Public Cloud hourly prices.
// Read without credentials, cached briefly. Prices are net of VAT, in 1e-8 of the currency.
import type { OvhConfig } from "./config.js";
import { publicGet } from "./http.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const TTL_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; data: Promise<Json> }>();

function cached(cfg: OvhConfig, product: string, sub: string): Promise<Json> {
  const key = `${cfg.endpoint}:${product}:${sub}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
  const data = publicGet(cfg, `/order/catalog/public/${product}`, { ovhSubsidiary: sub }) as Promise<Json>;
  cache.set(key, { at: Date.now(), data });
  data.catch(() => cache.delete(key));
  return data;
}

/** Test hook. Drops every cached catalog. */
export function resetCatalogs(): void {
  cache.clear();
}

// Four decimals, so an hourly price such as 0.0512 is not rounded to 0.05.
const money = (p: unknown): number | undefined => (typeof p === "number" ? Math.round(p / 1e4) / 1e4 : undefined);

export interface VpsPlan {
  planCode: string;
  name: string;
  cores?: number;
  ramGb?: number;
  diskGb?: number;
  /** Monthly price per commitment: none, 6 months upfront, 12 months upfront (per month). */
  monthly: { noCommitment?: number; upfront6?: number; upfront12?: number };
  setupFee?: number;
  datacenters?: string[];
  os?: string[];
}

/** The current VPS line, for example vps-2027-model4. Promotions, LZ and legacy plans are hidden. */
export const isCurrentVpsPlan = (code: string): boolean => /^vps-\d{4}-model\d+$/.test(code);

export function parseVpsPlan(plan: Json, products: Json[]): VpsPlan {
  const product = products.find((p) => p.name === plan.product) ?? {};
  const tech = product.blobs?.technical ?? {};
  const renew = (mode: string) => (plan.pricings ?? []).find((p: Json) => p.mode === mode && (p.capacities ?? []).includes("renew"));
  const setup = (plan.pricings ?? []).find((p: Json) => p.mode === "default" && (p.capacities ?? []).includes("installation"));
  const cfgValues = (n: string): string[] | undefined => (plan.configurations ?? []).find((c: Json) => c.name === n)?.values;
  const disks = (tech.storage?.disks ?? []) as Json[];
  return {
    planCode: plan.planCode,
    name: plan.invoiceName ?? plan.planCode,
    ...(tech.cpu?.cores ? { cores: tech.cpu.cores } : {}),
    ...(tech.memory?.size ? { ramGb: tech.memory.size } : {}),
    ...(disks.length ? { diskGb: disks.reduce((s, d) => s + (Number(d.capacity) || 0), 0) } : {}),
    monthly: {
      noCommitment: money(renew("default")?.price),
      upfront6: money(renew("upfront6")?.price),
      upfront12: money(renew("upfront12")?.price),
    },
    ...(setup ? { setupFee: money(setup.price) } : {}),
    ...(cfgValues("vps_datacenter") ? { datacenters: cfgValues("vps_datacenter") } : {}),
    ...(cfgValues("vps_os") ? { os: cfgValues("vps_os") } : {}),
  };
}

export async function vpsCatalog(cfg: OvhConfig, sub: string): Promise<{ plans: Json[]; products: Json[]; currency: string; taxRate?: number; addons: Json[] }> {
  const c = await cached(cfg, "vps", sub);
  return { plans: c.plans ?? [], products: c.products ?? [], addons: c.addons ?? [], currency: c.locale?.currencyCode ?? "EUR", taxRate: c.locale?.taxRate };
}

export interface CloudPrice {
  flavor: string;
  hourly?: number;
  monthly?: number;
  cores?: number;
  ramGb?: number;
  diskGb?: number;
}

/** Hourly and monthly prices per Public Cloud instance flavor, from <flavor>.consumption addons. */
export async function cloudPrices(cfg: OvhConfig, sub: string): Promise<{ prices: Map<string, CloudPrice>; byPlanCode: Map<string, number>; currency: string }> {
  const c = await cached(cfg, "cloud", sub);
  const prices = new Map<string, CloudPrice>();
  const byPlanCode = new Map<string, number>();
  for (const a of (c.addons ?? []) as Json[]) {
    if (a.product !== "publiccloud-instance") continue;
    const p = (a.pricings ?? [])[0];
    if (p && typeof p.price === "number") byPlanCode.set(a.planCode, p.price);
    const hourly = /^([a-z0-9-]+)\.consumption$/.exec(a.planCode);
    const monthly = /^([a-z0-9-]+)\.monthly\.postpaid$/.exec(a.planCode);
    const flavor = hourly?.[1] ?? monthly?.[1];
    if (!flavor) continue;
    const row = prices.get(flavor) ?? { flavor };
    const tech = a.blobs?.technical ?? {};
    if (hourly) row.hourly = money(p?.price) ?? row.hourly;
    if (monthly) row.monthly = money(p?.price) ?? row.monthly;
    if (tech.cpu?.cores) row.cores = tech.cpu.cores;
    if (tech.memory?.size) row.ramGb = tech.memory.size;
    const disks = (tech.storage?.disks ?? []) as Json[];
    if (disks.length) row.diskGb = disks.reduce((s, d) => s + (Number(d.capacity) || 0), 0);
    prices.set(flavor, row);
  }
  return { prices, byPlanCode, currency: c.locale?.currencyCode ?? "EUR" };
}

/** Price in currency units for one catalog plan code, for example b3-8.consumption. */
export const planPrice = (byPlanCode: Map<string, number>, code: string | undefined): number | undefined => (code ? money(byPlanCode.get(code)) : undefined);

/** Every Public Cloud addon's first price, by plan code, for volumes and snapshots per GB-month. */
export async function cloudAddonPrices(cfg: OvhConfig, sub: string): Promise<Map<string, number>> {
  const c = await cached(cfg, "cloud", sub);
  const out = new Map<string, number>();
  for (const a of (c.addons ?? []) as Json[]) {
    const v = money((a.pricings ?? [])[0]?.price);
    if (v !== undefined) out.set(a.planCode, v);
  }
  return out;
}

/** One addon's unrounded price per unit, for tiny per-GB-hour rates that four decimals hide. */
export async function cloudAddonRate(cfg: OvhConfig, sub: string, code: string): Promise<{ rate: number; currency: string } | undefined> {
  const c = await cached(cfg, "cloud", sub);
  const p = ((c.addons ?? []) as Json[]).find((a) => a.planCode === code)?.pricings?.[0]?.price;
  return typeof p === "number" ? { rate: p / 1e8, currency: c.locale?.currencyCode ?? "EUR" } : undefined;
}
