// Duplicate-order and stock guard. Runs right before a cart checkout, reads only, and refuses
// a checkout that repeats a recent order, reuses a cart, or buys something out of stock.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OvhConfig } from "./config.js";
import { ovhRequest } from "./http.js";
import { OvhApiError } from "./errors.js";
import { homeDir } from "./map/accounts.js";
import { seg } from "./security.js";
import { oneLine } from "./text.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** What decides whether two orders are the same purchase. */
export interface OrderShape {
  planCode: string;
  config: Record<string, string>;
  options?: string[];
}

interface CartLine extends OrderShape {
  productId: string;
  options: string[];
}

const NOTHING = "Nothing was ordered.";
const MAX_RECENT_ORDERS = 25;
const VPS_PRODUCTS = new Set(["vps"]);
const DEDICATED_PRODUCTS = new Set(["eco", "baremetalservers", "dedicated"]);
// dedicated.AvailabilityEnum values that promise delivery, from the live OVHcloud schema. Anything else refuses.
const IN_STOCK = new Set(["1h-low", "1h-high", "24h", "72h", "120h", "240h", "480h", "720h", "1440h", "2160h"]);
const VPS_HINT = "Pick another datacenter with vps_datacenters, or retry later.";
const DEDICATED_HINT = "Check other datacenters and hardware with ovh_request GET /dedicated/server/datacenter/availabilities?planCode=<plan>, or retry later.";

const get = (cfg: OvhConfig, p: string, query?: Record<string, string>) => ovhRequest(cfg, { method: "GET", path: p, query }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** Malformed OVHcloud data. The guard refuses on it instead of reading it as clean. */
class BadData extends Error {}
const need = (ok: boolean, what: string) => {
  if (!ok) throw new BadData(what);
};

/** The plan-specific options that carry the hardware, for example ram-64g-ecc-2400-24sk50-v1. */
const hardware = (o: OrderShape) => new Set((o.options ?? []).map(norm).filter((x) => x.endsWith(`-${norm(o.planCode)}`)));
const within = (x: Set<string>, y: Set<string>) => [...x].every((v) => y.has(v));

/**
 * Same plan, no shared configuration label with a different value, and hardware where one side's options all
 * appear on the other. A field missing on one side counts as a match, so a missing detail never hides a duplicate.
 */
export function sameOrder(a: OrderShape, b: OrderShape): boolean {
  if (norm(a.planCode) !== norm(b.planCode)) return false;
  if (Object.keys(a.config).some((k) => k in b.config && norm(a.config[k]) !== norm(b.config[k]))) return false;
  const ha = hardware(a);
  const hb = hardware(b);
  return within(ha, hb) || within(hb, ha);
}

/** Where an order goes, for messages only. */
function placeOf(config: Record<string, string>): string | undefined {
  const keys = Object.keys(config);
  const k = keys.find((x) => /(^|_)datacenter$/i.test(x)) ?? keys.find((x) => /(^|_)(region|zone)$/i.test(x));
  return k ? config[k] : undefined;
}

// Reservations live in a file shared by every ovh-mcp process of this user, so another process
// or a restart still sees a checkout that OVHcloud does not list under /me/order yet.
interface Entry {
  account: string;
  cartId: string;
  expires: number;
  lines: OrderShape[];
}

const storeFile = () => path.join(homeDir(), "order-reservations.json");
const accountOf = (cfg: OvhConfig) => createHash("sha256").update(`${cfg.endpoint}\n${cfg.appKey ?? ""}\n${cfg.consumerKey ?? ""}`).digest("hex").slice(0, 24);

function readStore(): Entry[] {
  let raw: string;
  try {
    raw = fs.readFileSync(storeFile(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const data = JSON.parse(raw) as { version?: number; entries?: Entry[] };
  if (data?.version !== 1 || !Array.isArray(data.entries)) throw new BadData("reservation store");
  return data.entries.filter((e) => e && e.expires > Date.now());
}

function writeStore(entries: Entry[]): void {
  const file = storeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, file);
}

/** Runs fn while holding an exclusive lock directory. A lock older than 30s is a crashed holder. */
function locked<T>(fn: () => T): T {
  const lock = `${storeFile()}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 30000) fs.rmSync(lock, { recursive: true, force: true });
      else if (Date.now() > deadline) throw new Error("reservation store is locked");
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

const storeTrouble = () => `Refused. The order reservations in ${storeFile()} could not be read or written, so a repeat purchase cannot be ruled out. ${NOTHING} Delete that file if it is damaged and no other ovh-mcp is ordering.`;
const reusedCart = (cartId: string) => `DUPLICATE GUARD. Cart ${cartId} was already checked out from this account. ${NOTHING} Build a new cart to order again.`;

function twinIn(entries: Entry[], account: string, cartId: string, lines: OrderShape[], windowHours: number): string | undefined {
  const twin = entries.find((e) => e.account === account && e.cartId !== norm(cartId) && e.lines.some((a) => lines.some((b) => sameOrder(a, b))));
  return twin ? `DUPLICATE GUARD. The same order was checked out in cart ${twin.cartId} within the last ${windowHours}h. ${NOTHING} If a second one is intended, pass duplicate_override_reason saying why.` : undefined;
}

/**
 * Claims a cart for one checkout, atomically across processes. Returns a refusal when the cart,
 * or the same order in another cart, is already claimed. The override skips only the second check.
 */
export function claimOrder(cfg: OvhConfig, cartId: string, lines: OrderShape[], windowHours: number, overrideReason?: string): string | undefined {
  if (!lines.length) return `Refused. The cart was not checked before checkout. ${NOTHING}`;
  const account = accountOf(cfg);
  try {
    return locked(() => {
      const entries = readStore();
      if (entries.some((e) => e.account === account && e.cartId === norm(cartId))) return reusedCart(cartId);
      const twin = overrideReason ? undefined : twinIn(entries, account, cartId, lines, windowHours);
      if (twin) return twin;
      writeStore([...entries, { account, cartId: norm(cartId), expires: Date.now() + windowHours * 3600e3, lines: lines.map(({ planCode, config, options }) => ({ planCode, config, options })) }]);
      return undefined;
    });
  } catch {
    return storeTrouble();
  }
}

const linesSeen = new Map<string, CartLine[]>();

/** Claims the cart with the lines the last checkOrder read. */
export function reserveCart(cfg: OvhConfig, cartId: string, windowHours: number, overrideReason?: string): string | undefined {
  return claimOrder(cfg, cartId, linesSeen.get(norm(cartId)) ?? [], windowHours, overrideReason);
}

/** Frees a claim when the checkout surely did not reach OVHcloud or was refused by it. */
export function releaseCart(cfg: OvhConfig, cartId: string, err: unknown): void {
  const maybeSent = err instanceof OvhApiError && (err.status >= 500 || (err.status === 0 && ["timeout", "network_error", "response_too_large"].includes(err.errorClass)));
  if (maybeSent) return;
  const account = accountOf(cfg);
  try {
    locked(() => writeStore(readStore().filter((e) => !(e.account === account && e.cartId === norm(cartId)))));
  } catch {
    /* a claim that cannot be freed only blocks a retry, which is the safe side */
  }
}

/** Test hook. Forgets every claimed cart. */
export function resetOrderGuard(): void {
  linesSeen.clear();
  fs.rmSync(storeFile(), { force: true });
  fs.rmSync(`${storeFile()}.lock`, { recursive: true, force: true });
}

async function readCart(cfg: OvhConfig, cartId: string): Promise<CartLine[]> {
  const c = seg(cartId);
  const cart = (await get(cfg, `/order/cart/${c}`)) as Json;
  need(Array.isArray(cart?.items) && cart.items.length > 0 && cart.items.every(isId), "cart items");
  const items = (await Promise.all((cart.items as number[]).map((id) => get(cfg, `/order/cart/${c}/item/${seg(id)}`)))) as Json[];
  for (const i of items) {
    need(isId(i?.itemId) && text(i.productId) && text(i.settings?.planCode), "cart item");
    need(i.configurations === undefined || (Array.isArray(i.configurations) && i.configurations.every(isId)), "cart item configurations");
    need(i.parentItemId == null || isId(i.parentItemId), "cart item parent");
  }
  const tops = items.filter((i) => i.parentItemId == null);
  need(tops.length > 0, "cart products");
  return Promise.all(
    tops.map(async (i) => {
      const confs = (await Promise.all(((i.configurations ?? []) as number[]).map((id) => get(cfg, `/order/cart/${c}/item/${seg(i.itemId)}/configuration/${seg(id)}`)))) as Json[];
      need(confs.every((x) => text(x?.label) && typeof x.value === "string"), "cart configuration");
      const config = Object.fromEntries(confs.map((x) => [String(x.label), String(x.value)]));
      const options = items.filter((o) => o.parentItemId === i.itemId).map((o) => String(o.settings.planCode));
      return { productId: String(i.productId), planCode: String(i.settings.planCode), config, options };
    }),
  );
}

interface PastOrder extends OrderShape {
  orderId: number;
}

/** Product lines of the orders created since `since`. Only a detail whose extension answers 404 is skipped. */
async function recentOrders(cfg: OvhConfig, since: Date): Promise<PastOrder[]> {
  const ids = (await get(cfg, "/me/order", { "date.from": since.toISOString() })) as unknown;
  need(Array.isArray(ids) && ids.every(isId), "order list");
  const list = ids as number[];
  if (list.length > MAX_RECENT_ORDERS) throw new BadData(`there are ${list.length} orders in the window, more than the ${MAX_RECENT_ORDERS} this check reads`);
  const perOrder = await Promise.all(
    list.map(async (orderId) => {
      const details = (await get(cfg, `/me/order/${seg(orderId)}/details`)) as unknown;
      need(Array.isArray(details) && details.every(isId), "order details");
      const ext = (await Promise.all((details as number[]).map((d) => get(cfg, `/me/order/${seg(orderId)}/details/${seg(d)}/extension`).catch((err) => (err instanceof OvhApiError && err.status === 404 ? undefined : Promise.reject(err)))))) as Array<Json | undefined>;
      const rows = ext.filter((e) => e !== undefined) as Json[];
      need(rows.every((e) => text(e?.order?.plan?.code) && (e.order.configurations == null || Array.isArray(e.order.configurations))), "order detail extension");
      const codes = rows.map((e) => String(e.order.plan.code));
      return rows.map((e) => {
        const config = Object.fromEntries(((e.order.configurations ?? []) as Json[]).filter((x) => text(x?.label)).map((x) => [String(x.label), String(x.value ?? "")]));
        return { orderId, planCode: String(e.order.plan.code), config, options: codes };
      });
    }),
  );
  return perOrder.flat();
}

/** Why the line cannot be ordered now, or undefined when OVHcloud reports it in stock. */
async function stockProblem(cfg: OvhConfig, line: CartLine, subsidiary: () => Promise<string>): Promise<string | undefined> {
  const product = norm(line.productId);
  const where = placeOf(line.config);
  if (!VPS_PRODUCTS.has(product) && !DEDICATED_PRODUCTS.has(product)) return undefined;
  if (!where) return `${line.planCode} has no datacenter in the cart, so its stock cannot be checked`;
  if (VPS_PRODUCTS.has(product)) {
    const os = line.config.vps_os ?? "";
    const rule = (await get(cfg, "/vps/order/rule/datacenter", { ovhSubsidiary: await subsidiary(), planCode: line.planCode, os })) as Json;
    need(Array.isArray(rule?.datacenters), "VPS stock");
    const dc = (rule.datacenters as Json[]).find((d) => norm(d?.datacenter) === norm(where));
    const status = dc ? ((/windows/i.test(os) ? dc.windowsStatus : dc.linuxStatus) ?? dc.status) : undefined;
    if (!dc || dc.status !== "available" || status !== "available") return `${line.planCode} in ${where} is ${status || dc?.status || "not offered"}`;
    return undefined;
  }
  const rows = (await get(cfg, "/dedicated/server/datacenter/availabilities", { planCode: line.planCode, datacenters: norm(where) })) as unknown;
  need(Array.isArray(rows), "dedicated stock");
  // The cart's memory and storage options carry the hardware, e.g. ram-64g-ecc-2400-24sk50-v1.
  const fits = (rows as Json[]).filter((r) => norm(r?.planCode) === norm(line.planCode) && ["memory", "storage"].every((k) => !r[k] || line.options.some((o) => norm(o).startsWith(norm(r[k])))));
  if (!fits.length) return `no availability entry matches ${line.planCode} with ${line.options.join(", ") || "no options"} in ${where}`;
  const states = fits.map((r) => String(((r.datacenters ?? []) as Json[]).find((d) => norm(d?.datacenter) === norm(where))?.availability ?? "not offered"));
  return states.some((s) => IN_STOCK.has(norm(s))) ? undefined : `${line.planCode} in ${where} is ${states.map((s) => s || "empty").join(", ")}`;
}

export interface OrderCheck {
  cartId: string;
  windowHours: number;
  overrideReason?: string;
  subsidiary: () => Promise<string>;
}

/**
 * A refusal text when the checkout must not run, or undefined when it may. Reads only.
 * The override skips the repeat-order checks, never the reused-cart or the stock check.
 */
export async function checkOrder(cfg: OvhConfig, o: OrderCheck): Promise<string | undefined> {
  const account = accountOf(cfg);
  let entries: Entry[];
  try {
    entries = readStore();
  } catch {
    return storeTrouble();
  }
  if (entries.some((e) => e.account === account && e.cartId === norm(o.cartId))) return reusedCart(o.cartId);
  let lines: CartLine[];
  try {
    lines = await readCart(cfg, o.cartId);
  } catch {
    return `Refused. The cart contents could not be read or were incomplete, so stock and duplicates cannot be checked. ${NOTHING}`;
  }
  linesSeen.set(norm(o.cartId), lines);

  for (const line of lines) {
    const hint = VPS_PRODUCTS.has(norm(line.productId)) ? VPS_HINT : DEDICATED_HINT;
    let problem: string | undefined;
    try {
      problem = await stockProblem(cfg, line, o.subsidiary); // BESTPRACTICE_OK carts hold one or two products, and the first refusal ends the check
    } catch (err) {
      problem = `availability could not be checked for ${line.planCode} (${err instanceof OvhApiError ? `HTTP ${err.status}` : "missing or malformed answer"})`;
    }
    if (problem) return `STOCK GUARD. ${oneLine(problem, 300)}. ${NOTHING} ${hint}`;
  }

  if (o.overrideReason) return undefined;
  const twin = twinIn(entries, account, o.cartId, lines, o.windowHours);
  if (twin) return twin;
  let past: PastOrder[];
  try {
    past = await recentOrders(cfg, new Date(Date.now() - o.windowHours * 3600e3));
  } catch (err) {
    const why = err instanceof OvhApiError ? `HTTP ${err.status}` : err instanceof BadData && err.message.startsWith("there are") ? err.message : "missing or malformed answer";
    return `DUPLICATE GUARD. The server could not read your recent orders (${oneLine(why, 160)}), so a repeat purchase cannot be ruled out. ${NOTHING} Check billing kind orders, then pass duplicate_override_reason if this order is intended.`;
  }
  const hit = lines.flatMap((l) => past.filter((p) => sameOrder(l, p)).map((p) => ({ l, p })))[0];
  if (hit) {
    const where = placeOf(hit.p.config);
    return `DUPLICATE GUARD. Order ${hit.p.orderId} for ${hit.p.planCode}${where ? ` in ${where}` : ""} was placed within the last ${o.windowHours}h. ${NOTHING} If a second one is intended, pass duplicate_override_reason saying why.`;
  }
  return undefined;
}
