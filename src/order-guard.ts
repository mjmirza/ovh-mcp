// Duplicate-order and stock guard. Runs right before a cart checkout, reads OVHcloud only, and keeps
// each claimed cart in a local file. Refuses a repeat order, a reused cart, or an out-of-stock item.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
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
const HOUR = 3600e3;
const MAX_WINDOW_HOURS = 720;
// The most orders a check reads, newest first. More in the window refuses with a way to narrow it.
const MAX_ORDERS_READ = 100;
// A local lock is taken over only from our own pid, a dead pid or an earlier boot. Another host's after this long.
const FOREIGN_LOCK_STALE_MS = 10 * 60e3;
// An unsent claim this old, with /me/order read and showing no pending order, no longer blocks an override.
const UNSENT_RESOLVE_MS = 15 * 60e3;
const LOCK_WAIT_MS = 5000;
const VPS_PRODUCTS = new Set(["vps"]);
const DEDICATED_PRODUCTS = new Set(["eco", "baremetalservers", "dedicated"]);
// dedicated.AvailabilityEnum values that promise delivery, from the live OVHcloud schema. Anything else refuses.
const IN_STOCK = new Set(["1h-low", "1h-high", "24h", "72h", "120h", "240h", "480h", "720h", "1440h", "2160h"]);
// The hardware parts of dedicated.DatacenterAvailability, each matched to a cart option.
const HARDWARE_FIELDS = ["memory", "storage", "systemStorage", "gpu"];
const VPS_HINT = "Pick another datacenter with vps_datacenters, or retry later.";
const DEDICATED_HINT = "Check other datacenters and hardware with ovh_request GET /dedicated/server/datacenter/availabilities?planCode=<plan>, or retry later.";

const get = (cfg: OvhConfig, p: string, query?: Record<string, string>) => ovhRequest(cfg, { method: "GET", path: p, query }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** Malformed OVHcloud or store data. The guard refuses on it instead of reading it as clean. */
class BadData extends Error {}
class ValidatedCart extends Error {}
const need = (ok: boolean, what: string) => {
  if (!ok) throw new BadData(what);
};

// In the live eco catalog only vRack shares the -<plan> suffix with hardware. Unknown families stay hardware.
const NOT_HARDWARE = /^(vrack|bandwidth|traffic)-/;

/** The plan-specific options that carry the hardware, for example ram-64g-ecc-2400-24sk50-v1. */
const hardware = (o: OrderShape) => new Set((o.options ?? []).map(norm).filter((x) => x.endsWith(`-${norm(o.planCode)}`) && !NOT_HARDWARE.test(x)));
const within = (x: Set<string>, y: Set<string>) => [...x].every((v) => y.has(v));

/**
 * Same plan, no shared label whose two known values differ, and hardware where one side's options all appear
 * on the other. A missing or empty field counts as a match, so an unknown detail never hides a duplicate.
 */
export function sameOrder(a: OrderShape, b: OrderShape): boolean {
  if (norm(a.planCode) !== norm(b.planCode)) return false;
  if (Object.keys(a.config).some((k) => norm(a.config[k]) && norm(b.config[k]) && norm(a.config[k]) !== norm(b.config[k]))) return false;
  const ha = hardware(a);
  const hb = hardware(b);
  return within(ha, hb) || within(hb, ha);
}

/** Where an order goes, for the stock lookup and for messages. */
function placeOf(config: Record<string, string>): string | undefined {
  const keys = Object.keys(config).filter((k) => text(config[k]));
  const k = keys.find((x) => /(^|_)datacenter$/i.test(x)) ?? keys.find((x) => /(^|_)(region|zone)$/i.test(x));
  return k ? config[k] : undefined;
}

// The account is the OVHcloud nichandle, so two key pairs on one account share their reservations.
const accounts = new Map<string, string>();
async function accountOf(cfg: OvhConfig): Promise<string> {
  const key = `${cfg.endpoint}\n${cfg.appKey ?? ""}\n${cfg.consumerKey ?? ""}`;
  const hit = accounts.get(key);
  if (hit) return hit;
  const me = (await get(cfg, "/me")) as Json;
  need(text(me?.nichandle), "account id");
  const id = `${cfg.endpoint}:${norm(me.nichandle)}`;
  accounts.set(key, id);
  return id;
}

// Reservations live in a file shared by every ovh-mcp process of this user, so another process
// or a restart still sees a checkout that OVHcloud does not list under /me/order yet.
interface Entry {
  account: string;
  cartId: string;
  created: number;
  expires: number;
  lines: OrderShape[];
  /** OVHcloud accepted the checkout, so the order is real rather than possibly in flight. */
  sent?: boolean;
}

const storeFile = () => path.join(homeDir(), "order-reservations.json");
const lockFile = () => `${storeFile()}.lock`;

const isShape = (l: Json) => text(l?.planCode) && l.config && typeof l.config === "object" && Object.values(l.config).every((v) => typeof v === "string") && (l.options === undefined || (Array.isArray(l.options) && l.options.every((o: unknown) => typeof o === "string")));

/** Every entry is checked. One bad entry refuses rather than silently dropping or keeping a claim. */
function validEntry(e: Json): boolean {
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  return text(e?.account) && text(e.cartId) && ok(e.created) && ok(e.expires) && e.expires > e.created && e.expires - e.created <= MAX_WINDOW_HOURS * HOUR + 60e3 && (e.sent === undefined || typeof e.sent === "boolean") && Array.isArray(e.lines) && e.lines.length > 0 && e.lines.every(isShape);
}

/** Another live owner holds the reservation lock. */
class StoreLocked extends Error {}

/** A damaged reservation file. Retrying does not help until the named entry is repaired. */
class BadStore extends BadData {}

function readStore(): Entry[] {
  let raw: string;
  try {
    raw = fs.readFileSync(storeFile(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  let data: { version?: number; entries?: Json[] };
  try {
    data = JSON.parse(raw) as { version?: number; entries?: Json[] };
  } catch {
    throw new BadStore("the file is not valid JSON");
  }
  if (data?.version !== 1 || !Array.isArray(data.entries)) throw new BadStore("the file has no version 1 entry list");
  const bad = data.entries.findIndex((e) => !validEntry(e));
  if (bad >= 0) throw new BadStore(`entry ${bad + 1} (cart ${oneLine(String(data.entries[bad]?.cartId ?? "unknown"), 60)}) is malformed`);
  const now = Date.now();
  // A clock stepped back must not void the store. Times after now count as now.
  return (data.entries as Entry[]).map((e) => ({ ...e, created: Math.min(e.created, now), expires: Math.min(e.expires, now + MAX_WINDOW_HOURS * HOUR) })).filter((e) => e.expires > now);
}

function writeStore(entries: Entry[]): void {
  const file = storeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, file);
}

const lockToken = (): string | undefined => {
  try {
    return fs.readFileSync(lockFile(), "utf8");
  } catch {
    return undefined;
  }
};

/** Takes a stale lock only if it still holds the token seen as stale. A fresh lock moved by mistake goes back. */
export function steal(seen: string): void {
  const aside = `${lockFile()}.${process.pid}.${randomBytes(6).toString("hex")}.stale`;
  try {
    fs.renameSync(lockFile(), aside);
  } catch {
    return;
  }
  let moved = "";
  try {
    moved = fs.readFileSync(aside, "utf8");
  } catch {
    /* gone means nothing to restore */
  }
  if (moved !== seen) {
    try {
      fs.linkSync(aside, lockFile());
    } catch {
      /* a newer lock exists, so the displaced owner fails its ownership check */
    }
  }
  fs.rmSync(aside, { force: true });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

// Boot time in minutes, so a lock from before a reboot is never mistaken for a live owner with a reused pid.
const bootMinute = () => Math.round((Date.now() - os.uptime() * 1000) / 60e3);

/** When a process started, in ms. Linux reads /proc, macOS asks ps. Undefined when it cannot be read. */
export function startOf(pid: number): number | undefined {
  try {
    if (process.platform === "linux") {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
      const btime = Number(/^btime (\d+)$/m.exec(fs.readFileSync("/proc/stat", "utf8"))?.[1]);
      // /proc reports start in USER_HZ ticks, which the Linux ABI fixes at 100 per second.
      const at = btime * 1000 + ticks * 10;
      return Number.isFinite(at) ? at : undefined;
    }
    // lstart is locale-dependent and has no zone, so ps runs in the C locale and UTC.
    const out = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 2000, env: { ...process.env, LC_ALL: "C", LANG: "C", TZ: "UTC" } }).stdout.trim();
    const at = out ? Date.parse(`${out} GMT`) : Number.NaN;
    return Number.isFinite(at) ? at : undefined;
  } catch {
    return undefined;
  }
}

// A start time this far from the recorded one belongs to a different process that reused the pid.
const START_TOLERANCE_MS = 3000;

/**
 * A local lock is abandoned when its pid is ours, its pid is dead, it predates the last boot, or the pid now
 * belongs to a process that started at another time. Unknown start times wait 10 minutes, like another host.
 */
function stealable(raw: string, mtime: number, startCache: Map<string, number | undefined> = new Map()): boolean {
  let owner: Json | undefined;
  try {
    owner = JSON.parse(raw) as Json;
  } catch {
    owner = undefined;
  }
  const age = Date.now() - mtime;
  if (!owner || !isId(owner.pid) || !text(owner.host) || owner.host !== os.hostname()) return age > FOREIGN_LOCK_STALE_MS;
  if (owner.pid === process.pid || !alive(owner.pid)) return true;
  if (typeof owner.boot === "number" && Math.abs(owner.boot - bootMinute()) > 2) return true;
  if (typeof owner.started === "number" && !startCache.has(raw)) startCache.set(raw, startOf(owner.pid));
  const started = startCache.get(raw);
  if (started === undefined) return age > FOREIGN_LOCK_STALE_MS;
  return Math.abs(started - owner.started) > START_TOLERANCE_MS;
}

let ownStart: number | undefined | null = null;

/** The token this process writes into the lock. Its start time comes from startOf, the reader a takeover uses. */
export function ownerToken(): string {
  if (ownStart === null) ownStart = startOf(process.pid);
  return JSON.stringify({ pid: process.pid, host: os.hostname(), boot: bootMinute(), ...(ownStart === undefined ? {} : { started: ownStart }), id: randomBytes(8).toString("hex") });
}

/**
 * Runs fn while holding an exclusive lock file that names its owner. fn gets `owned`, which throws when the
 * lock is no longer ours. The lock is released by rename-aside and token check, so another's is never deleted.
 */
function locked<T>(fn: (owned: () => void) => T): T {
  fs.mkdirSync(path.dirname(lockFile()), { recursive: true, mode: 0o700 });
  const token = ownerToken();
  const deadline = Date.now() + LOCK_WAIT_MS;
  // One start-time read per lock token seen, not one per 20 ms wait.
  const startCache = new Map<string, number | undefined>();
  for (;;) {
    try {
      fs.writeFileSync(lockFile(), token, { flag: "wx", mode: 0o600 });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const seen = lockToken();
      const mtime = fs.statSync(lockFile(), { throwIfNoEntry: false })?.mtimeMs;
      if (seen !== undefined && mtime !== undefined && stealable(seen, mtime, startCache)) steal(seen);
      else if (Date.now() > deadline) throw new StoreLocked();
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  const owned = () => {
    if (lockToken() !== token) throw new Error("reservation lock was taken over");
  };
  try {
    return fn(owned);
  } finally {
    steal(token);
  }
}

const storeTrouble = (err: unknown) =>
  err instanceof StoreLocked
    ? `Refused. Another ovh-mcp process holds the order reservation lock ${lockFile()}, so this checkout cannot be recorded. ${NOTHING} If no ovh-mcp process is running, the lock is left over from a crash. Delete only that .lock file, then order again.`
    : err instanceof BadStore
    ? `Refused. The order reservations in ${storeFile()} are damaged, ${err.message}, so a repeat purchase cannot be ruled out. ${NOTHING} A checkout may still be pending, so check billing kind orders (GET /me/order). This refusal repeats until that entry is repaired.`
    : `Refused. The order reservations in ${storeFile()} could not be read or written, so a repeat purchase cannot be ruled out. ${NOTHING} A checkout may still be pending, so check billing kind orders (GET /me/order) before ordering again, then retry in a minute.`;
const reusedCart = (cartId: string) => `DUPLICATE GUARD. Cart ${cartId} was already claimed for checkout from this account. The checkout may or may not have been sent. ${NOTHING} Check billing kind orders (GET /me/order) before building a new cart.`;

/** Claims on the same order in other carts within the window. With an override, sent or cleared ones are left out. */
function twinsOf(entries: Entry[], account: string, cartId: string, lines: OrderShape[], windowHours: number, overridden: boolean, cleared: Set<string> = new Set()): Entry[] {
  const since = Date.now() - windowHours * HOUR;
  return entries.filter((e) => e.account === account && e.cartId !== norm(cartId) && !(overridden && (e.sent || cleared.has(e.cartId))) && e.created >= since && e.lines.some((a) => lines.some((b) => sameOrder(a, b))));
}

/** With an override, only an unsent claim not yet cleared against /me/order blocks. */
function twinIn(entries: Entry[], account: string, cartId: string, lines: OrderShape[], windowHours: number, overridden: boolean, cleared: Set<string> = new Set()): string | undefined {
  const now = Date.now();
  // The youngest blocking claim decides when an override can pass, so it is the one reported.
  const twin = twinsOf(entries, account, cartId, lines, windowHours, overridden, cleared).sort((a, b) => b.created - a.created)[0];
  if (!twin) return undefined;
  const age = Math.max(0, Math.round((now - twin.created) / HOUR));
  const from = new Date(twin.created + UNSENT_RESOLVE_MS).toISOString();
  const next = !overridden
    ? "If a second one is intended, pass duplicate_override_reason saying why."
    : now < twin.created + UNSENT_RESOLVE_MS
      ? `Its checkout was not confirmed. Check billing kind orders (GET /me/order) first. The override can pass this claim from ${from}, once /me/order can be read.`
      : "Its checkout was not confirmed. Check billing kind orders (GET /me/order). The override passes this claim once /me/order can be read.";
  return `DUPLICATE GUARD. The same order was claimed for checkout in cart ${twin.cartId} ${age}h ago, within the ${windowHours}h window. ${NOTHING} ${next}`;
}

/**
 * Claims a cart for one checkout, atomically across processes. Refuses a reused cart, and the same order in
 * another cart unless an override comes with that claim sent or cleared against /me/order by checkOrder.
 */
export function claimOrder(account: string, cartId: string, lines: OrderShape[], windowHours: number, overrideReason?: string, cleared: Set<string> = new Set()): string | undefined {
  if (!lines.length) return `Refused. The cart was not checked before checkout. ${NOTHING}`;
  try {
    return locked((owned) => {
      const entries = readStore();
      if (entries.some((e) => e.account === account && e.cartId === norm(cartId))) return reusedCart(cartId);
      const twin = twinIn(entries, account, cartId, lines, windowHours, !!overrideReason, cleared);
      if (twin) return twin;
      const now = Date.now();
      owned();
      writeStore([...entries, { account, cartId: norm(cartId), created: now, expires: now + MAX_WINDOW_HOURS * HOUR, lines: lines.map(({ planCode, config, options }) => ({ planCode, config, options })) }]);
      return undefined;
    });
  } catch (err) {
    return storeTrouble(err);
  }
}

/** Records that OVHcloud accepted the checkout. Failing to record it only keeps the safer in-flight state. */
export function markSent(cartId: string): void {
  const account = linesSeen.get(norm(cartId))?.account;
  if (!account) return;
  try {
    locked((owned) => {
      const entries = readStore().map((e) => (e.account === account && e.cartId === norm(cartId) ? { ...e, sent: true } : e));
      owned();
      writeStore(entries);
    });
  } catch {
    /* the claim stays as possibly in flight, which blocks more, never less */
  }
}

const linesSeen = new Map<string, { account: string; lines: CartLine[]; cleared?: Set<string> }>();

/** Claims the cart with the account and lines the last checkOrder read. */
export function reserveCart(cartId: string, windowHours: number, overrideReason?: string): string | undefined {
  const seen = linesSeen.get(norm(cartId));
  if (!seen) return `Refused. The cart was not checked before checkout. ${NOTHING}`;
  return claimOrder(seen.account, cartId, seen.lines, windowHours, overrideReason, seen.cleared);
}

/** Frees a claim when the checkout surely did not reach OVHcloud or was refused by it. */
export function releaseCart(cartId: string, err?: unknown): void {
  const maybeSent = err instanceof OvhApiError && (err.status >= 500 || (err.status === 0 && ["timeout", "network_error", "response_too_large"].includes(err.errorClass)));
  const account = linesSeen.get(norm(cartId))?.account;
  if (maybeSent || !account) return;
  try {
    locked((owned) => {
      const keep = readStore().filter((e) => !(e.account === account && e.cartId === norm(cartId)));
      owned();
      writeStore(keep);
    });
  } catch {
    /* a claim that cannot be freed only blocks a retry, which is the safe side */
  }
}

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** Test hook. Forgets every claimed cart, and refuses to touch a home outside the temp dir. */
export function resetOrderGuard(): void {
  const home = path.resolve(homeDir());
  const tmps = [os.tmpdir(), fs.realpathSync(os.tmpdir())];
  if (!tmps.some((t) => inside(home, t))) throw new Error(`resetOrderGuard only clears a temporary home, not ${home}`);
  linesSeen.clear();
  accounts.clear();
  fs.rmSync(storeFile(), { force: true });
  fs.rmSync(lockFile(), { force: true });
}

async function readCart(cfg: OvhConfig, cartId: string): Promise<CartLine[]> {
  const c = seg(cartId);
  const cart = (await get(cfg, `/order/cart/${c}`)) as Json;
  if (cart?.readOnly === true) throw new ValidatedCart();
  need(Array.isArray(cart?.items) && cart.items.length > 0 && cart.items.every(isId), "cart items");
  const items = (await Promise.all((cart.items as number[]).map((id) => get(cfg, `/order/cart/${c}/item/${seg(id)}`)))) as Json[];
  for (const i of items) {
    need(isId(i?.itemId) && text(i.productId) && text(i.settings?.planCode), "cart item");
    // configurations may be null in the order.cart.Item schema.
    need(i.configurations == null || (Array.isArray(i.configurations) && i.configurations.every(isId)), "cart item configurations");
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
  // Newest first, in batches, stopping at the first order older than the window.
  const newest = [...(ids as number[])].sort((a, b) => b - a);
  const list: number[] = [];
  let done = false;
  for (let i = 0; i < newest.length && !done; i += 10) {
    const batch = newest.slice(i, i + 10);
    const dates = await Promise.all(batch.map((id) => get(cfg, `/me/order/${seg(id)}`))); // BESTPRACTICE_OK each batch decides whether the next one is needed
    for (const [k, order] of (dates as Json[]).entries()) {
      const at = Date.parse(String(order?.date ?? ""));
      need(Number.isFinite(at), "order date");
      if (at < since.getTime()) {
        done = true;
        break;
      }
      if (list.length >= MAX_ORDERS_READ) throw new BadData(`there are more than ${MAX_ORDERS_READ} orders in the window, more than this check reads. Set OVH_MCP_DUPLICATE_WINDOW_HOURS lower`);
      list.push(batch[k]!);
    }
  }
  const perOrder = await Promise.all(
    list.map(async (orderId) => {
      const details = (await get(cfg, `/me/order/${seg(orderId)}/details`)) as unknown;
      need(Array.isArray(details) && details.every(isId), "order details");
      const read = await Promise.all(
        (details as number[]).map(async (d) => {
          const base = `/me/order/${seg(orderId)}/details/${seg(d)}`;
          const [detail, ext] = await Promise.all([get(cfg, base), get(cfg, `${base}/extension`).catch((err) => (err instanceof OvhApiError && err.status === 404 ? undefined : Promise.reject(err)))]);
          need(!!detail && typeof detail === "object", "order detail");
          return { server: text(detail.domain) ? norm(detail.domain) : undefined, ext: ext as Json | undefined };
        }),
      );
      const rows = read.filter((r) => r.ext !== undefined) as Array<{ server?: string; ext: Json }>;
      need(rows.every((r) => text(r.ext?.order?.plan?.code) && (r.ext.order.configurations == null || Array.isArray(r.ext.order.configurations))), "order detail extension");
      return rows.map((r) => {
        // A label without a value is unknown, so it is left out and cannot separate two orders.
        const config = Object.fromEntries(((r.ext.order.configurations ?? []) as Json[]).filter((x) => text(x?.label) && text(x.value)).map((x) => [String(x.label), String(x.value)]));
        // Options belong to the server they were ordered for. A line without a server has unknown options.
        const options = r.server ? rows.filter((o) => o.server === r.server).map((o) => String(o.ext.order.plan.code)) : [];
        return { orderId, planCode: String(r.ext.order.plan.code), config, options };
      });
    }),
  );
  return perOrder.flat();
}

/** A stock row fits when its hardware parts equal the cart's options with the plan suffix removed. */
function fitsHardware(row: Json, line: CartLine): boolean {
  const suffix = `-${norm(line.planCode)}`;
  const picked = new Set([...hardware(line)].map((o) => o.slice(0, -suffix.length)));
  const parts = new Set(HARDWARE_FIELDS.map((k) => row[k]).filter(text).map(norm));
  return within(picked, parts) && within(parts, picked);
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
  const fits = (rows as Json[]).filter((r) => norm(r?.planCode) === norm(line.planCode) && fitsHardware(r, line));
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
 * The override skips the recent-order check, never the reused-cart, validated-cart or stock check, and never an
 * unsent claim on the same order unless it is 15 minutes old and /me/order was read in this call.
 */
export async function checkOrder(cfg: OvhConfig, o: OrderCheck): Promise<string | undefined> {
  let account: string;
  try {
    account = await accountOf(cfg);
  } catch {
    return `Refused. The OVHcloud account id (GET /me) could not be read, so earlier checkouts cannot be matched to this account. ${NOTHING}`;
  }
  let entries: Entry[];
  try {
    entries = readStore();
  } catch (err) {
    return storeTrouble(err);
  }
  if (entries.some((e) => e.account === account && e.cartId === norm(o.cartId))) return reusedCart(o.cartId);
  let lines: CartLine[];
  try {
    lines = await readCart(cfg, o.cartId);
  } catch (err) {
    if (err instanceof ValidatedCart) return `Refused. Cart ${o.cartId} was already validated by OVHcloud (readOnly), so it may already be ordered. ${NOTHING} Check billing kind orders (GET /me/order).`;
    return `Refused. The cart contents could not be read or were incomplete, so stock and duplicates cannot be checked. ${NOTHING}`;
  }
  linesSeen.set(norm(o.cartId), { account, lines });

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

  const overridden = !!o.overrideReason;
  const oldEnough = overridden ? twinsOf(entries, account, o.cartId, lines, o.windowHours, true).filter((e) => Date.now() - e.created >= UNSENT_RESOLVE_MS) : [];
  let cleared = new Set<string>();
  if (oldEnough.length) {
    // A readable /me/order settles an old unsent claim. A matching order means it went through, which the override accepts.
    try {
      await recentOrders(cfg, new Date(Date.now() - o.windowHours * HOUR));
      cleared = new Set(oldEnough.map((e) => e.cartId));
    } catch {
      /* unreadable history leaves the claim blocking */
    }
  }
  linesSeen.set(norm(o.cartId), { account, lines, cleared });
  const twin = twinIn(entries, account, o.cartId, lines, o.windowHours, overridden, cleared);
  if (twin) return twin;
  if (overridden) return undefined;
  let past: PastOrder[];
  try {
    past = await recentOrders(cfg, new Date(Date.now() - o.windowHours * HOUR));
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
