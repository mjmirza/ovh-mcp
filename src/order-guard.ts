// Duplicate-order and stock guard. Runs right before a cart checkout, reads only, and refuses
// a checkout that repeats a recent order, reuses a cart, or buys something out of stock.
import type { OvhConfig } from "./config.js";
import { ovhRequest } from "./http.js";
import { OvhApiError } from "./errors.js";
import { seg } from "./security.js";
import { oneLine } from "./text.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** What decides whether two orders are the same purchase. */
export interface OrderShape {
  planCode: string;
  location?: string;
  config: Record<string, string>;
}

interface CartLine extends OrderShape {
  productId: string;
  options: string[];
}

const NOTHING = "Nothing was ordered.";
const MAX_RECENT_ORDERS = 25;
const VPS_PRODUCTS = new Set(["vps"]);
const DEDICATED_PRODUCTS = new Set(["eco", "baremetalservers", "dedicated"]);
// Dedicated availability values that mean the hardware cannot be delivered now.
const NOT_ORDERABLE = new Set(["unavailable", "unknown", "comingsoon"]);

const get = (cfg: OvhConfig, path: string, query?: Record<string, string>) => ovhRequest(cfg, { method: "GET", path, query }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();

/** The datacenter label wins over region, because OVHcloud sends region=europe next to it. */
function locationOf(config: Record<string, string>): string | undefined {
  const keys = Object.keys(config);
  const dc = keys.find((k) => /(^|_)datacenter$/i.test(k)) ?? keys.find((k) => /(^|_)(region|zone)$/i.test(k));
  return dc ? config[dc] : undefined;
}

/**
 * Same plan, same location when both are known, and no shared configuration label that differs.
 * Unknown location counts as a match, so a missing detail never hides a duplicate.
 */
export function sameOrder(a: OrderShape, b: OrderShape): boolean {
  if (norm(a.planCode) !== norm(b.planCode)) return false;
  if (a.location && b.location && norm(a.location) !== norm(b.location)) return false;
  return Object.keys(a.config).every((k) => !(k in b.config) || norm(a.config[k]) === norm(b.config[k]));
}

// Carts checked out by this process, with their lines, so a second cart for the same order is caught
// even before OVHcloud lists the first one under /me/order.
const checkedOut = new Map<string, { at: number; lines: OrderShape[] }>();
const linesSeen = new Map<string, OrderShape[]>();

/**
 * Claims a cart for one checkout, synchronously, so two concurrent calls cannot both pass.
 * Returns a refusal when the cart, or the same order in another cart, was already claimed.
 */
export function reserveCart(cartId: string, windowHours: number, overrideReason?: string): string | undefined {
  const k = norm(cartId);
  if (checkedOut.has(k)) return `DUPLICATE GUARD. Cart ${cartId} was already checked out by this server. ${NOTHING}`;
  const lines = linesSeen.get(k) ?? [];
  const twin = overrideReason ? undefined : twinRefusal(lines, windowHours);
  if (twin) return twin;
  checkedOut.set(k, { at: Date.now(), lines });
  return undefined;
}

function twinRefusal(lines: OrderShape[], windowHours: number): string | undefined {
  const since = Date.now() - windowHours * 3600e3;
  const twin = [...checkedOut].find(([, v]) => v.at >= since && v.lines.some((a) => lines.some((b) => sameOrder(a, b))));
  return twin ? `DUPLICATE GUARD. This server checked out the same order in cart ${twin[0]} within the last ${windowHours}h. ${NOTHING} If a second one is intended, pass duplicate_override_reason saying why.` : undefined;
}

/** Frees a claim when OVHcloud refused the checkout, so a fixed retry is possible. */
export function releaseCart(cartId: string, err: unknown): void {
  if (err instanceof OvhApiError && err.status >= 400 && err.status < 500) checkedOut.delete(norm(cartId));
}

/** Test hook. Forgets every claimed cart. */
export function resetOrderGuard(): void {
  checkedOut.clear();
  linesSeen.clear();
}

async function readCart(cfg: OvhConfig, cartId: string): Promise<CartLine[]> {
  const c = seg(cartId);
  const cart = (await get(cfg, `/order/cart/${c}`)) as Json;
  const ids = (Array.isArray(cart?.items) ? cart.items : []) as number[];
  const items = (await Promise.all(ids.map((id) => get(cfg, `/order/cart/${c}/item/${seg(id)}`)))) as Json[];
  const tops = items.filter((i) => i && i.parentItemId == null);
  return Promise.all(
    tops.map(async (i) => {
      const confs = (await Promise.all(((i.configurations ?? []) as number[]).map((id) => get(cfg, `/order/cart/${c}/item/${seg(i.itemId)}/configuration/${seg(id)}`)))) as Json[];
      const config = Object.fromEntries(confs.filter((x) => x?.label).map((x) => [String(x.label), String(x.value ?? "")]));
      const options = items.filter((o) => o && o.parentItemId === i.itemId).map((o) => String(o.settings?.planCode ?? ""));
      return { productId: String(i.productId ?? ""), planCode: String(i.settings?.planCode ?? ""), location: locationOf(config), config, options };
    }),
  );
}

interface PastOrder extends OrderShape {
  orderId: number;
}

/** Product lines of the orders created since `since`. A detail without an extension is not a product. */
async function recentOrders(cfg: OvhConfig, since: Date): Promise<PastOrder[]> {
  const ids = ((await get(cfg, "/me/order", { "date.from": since.toISOString() })) as number[]) ?? [];
  if (ids.length > MAX_RECENT_ORDERS) throw new Error(`there are ${ids.length} orders in the window, more than the ${MAX_RECENT_ORDERS} this check reads`);
  const perOrder = await Promise.all(
    ids.map(async (orderId) => {
      const details = ((await get(cfg, `/me/order/${seg(orderId)}/details`)) as number[]) ?? [];
      const ext = await Promise.all(details.map((d) => get(cfg, `/me/order/${seg(orderId)}/details/${seg(d)}/extension`).catch((err) => (err instanceof OvhApiError && err.status === 404 ? undefined : Promise.reject(err)))));
      return (ext as Json[]).flatMap((e) => {
        const code = e?.order?.plan?.code;
        if (!code) return [];
        const config = Object.fromEntries(((e.order.configurations ?? []) as Json[]).filter((x) => x?.label).map((x) => [String(x.label), String(x.value ?? "")]));
        return [{ orderId, planCode: String(code), location: locationOf(config), config }];
      });
    }),
  );
  return perOrder.flat();
}

/** Why the line cannot be ordered now, or undefined when OVHcloud reports it orderable. */
async function stockProblem(cfg: OvhConfig, line: CartLine, subsidiary: () => Promise<string>): Promise<string | undefined> {
  const product = norm(line.productId);
  const where = line.location;
  if (!VPS_PRODUCTS.has(product) && !DEDICATED_PRODUCTS.has(product)) return undefined;
  if (!where) return `${line.planCode} has no datacenter in the cart, so its stock cannot be checked`;
  if (VPS_PRODUCTS.has(product)) {
    const os = line.config.vps_os ?? "";
    const rule = (await get(cfg, "/vps/order/rule/datacenter", { ovhSubsidiary: await subsidiary(), planCode: line.planCode, os })) as Json;
    const dc = ((rule?.datacenters ?? []) as Json[]).find((d) => norm(d.datacenter) === norm(where));
    const status = dc ? (/windows/i.test(os) ? dc.windowsStatus : dc.linuxStatus) ?? dc.status : undefined;
    if (!dc || dc.status !== "available" || status !== "available") return `${line.planCode} in ${where} is ${status ?? dc?.status ?? "not offered"}`;
    return undefined;
  }
  const rows = ((await get(cfg, "/dedicated/server/datacenter/availabilities", { planCode: line.planCode, datacenters: norm(where) })) as Json[]) ?? [];
  // The cart's memory and storage options carry the hardware, e.g. ram-64g-ecc-2400-24sk50-v1.
  const fits = rows.filter((r) => norm(r.planCode) === norm(line.planCode) && ["memory", "storage"].every((k) => !r[k] || line.options.some((o) => norm(o).startsWith(norm(r[k])))));
  if (!fits.length) return `no availability entry matches ${line.planCode} with ${line.options.join(", ") || "no options"} in ${where}`;
  const states = fits.map((r) => ((r.datacenters ?? []) as Json[]).find((d) => norm(d.datacenter) === norm(where))?.availability ?? "not offered");
  return states.some((s) => !NOT_ORDERABLE.has(norm(s)) && s !== "not offered") ? undefined : `${line.planCode} in ${where} is ${states.join(", ")}`;
}

export interface OrderCheck {
  cartId: string;
  windowHours: number;
  overrideReason?: string;
  subsidiary: () => Promise<string>;
}

/** A refusal text when the checkout must not run, or undefined when it may. Reads only. */
export async function checkOrder(cfg: OvhConfig, o: OrderCheck): Promise<string | undefined> {
  if (checkedOut.has(norm(o.cartId))) return `DUPLICATE GUARD. Cart ${o.cartId} was already checked out by this server. ${NOTHING} Build a new cart to order again.`;
  let lines: CartLine[];
  try {
    lines = await readCart(cfg, o.cartId);
  } catch {
    return `Refused. The cart contents could not be read, so stock and duplicates cannot be checked. ${NOTHING}`;
  }
  if (!lines.length) return `Refused. The cart has no items. ${NOTHING}`;
  linesSeen.set(norm(o.cartId), lines);

  for (const line of lines) {
    let problem: string | undefined;
    try {
      problem = await stockProblem(cfg, line, o.subsidiary); // BESTPRACTICE_OK carts hold one or two products, and the first refusal ends the check
    } catch (err) {
      problem = `availability could not be checked for ${line.planCode} (${err instanceof OvhApiError ? `HTTP ${err.status}` : "no answer"})`;
    }
    if (problem) return `STOCK GUARD. ${oneLine(problem, 300)}. ${NOTHING} Pick another datacenter or plan with vps_datacenters, or retry later.`;
  }

  if (o.overrideReason) return undefined;
  const twin = twinRefusal(lines, o.windowHours);
  if (twin) return twin;
  let past: PastOrder[];
  try {
    past = await recentOrders(cfg, new Date(Date.now() - o.windowHours * 3600e3));
  } catch (err) {
    const why = err instanceof OvhApiError ? `HTTP ${err.status}` : err instanceof Error && err.message.startsWith("there are") ? err.message : "no answer";
    return `DUPLICATE GUARD. The server could not read your recent orders (${oneLine(why, 160)}), so a repeat purchase cannot be ruled out. ${NOTHING} Check billing kind orders, then pass duplicate_override_reason if this order is intended.`;
  }
  const hit = lines.flatMap((l) => past.filter((p) => sameOrder(l, p)).map((p) => ({ l, p })))[0];
  if (hit) {
    return `DUPLICATE GUARD. Order ${hit.p.orderId} for ${hit.p.planCode}${hit.p.location ? ` in ${hit.p.location}` : ""} was placed within the last ${o.windowHours}h. ${NOTHING} If a second one is intended, pass duplicate_override_reason saying why.`;
  }
  return undefined;
}
