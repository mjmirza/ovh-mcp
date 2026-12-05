// Duplicate-order and stock guard. No network: every refusal is proven by the checkout POST that never left.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostname, tmpdir, uptime } from "node:os";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { registerAllTools } from "../src/tools/register.js";
import { claimOrder, ownerToken, resetOrderGuard, sameOrder, startOf, steal, type OrderShape } from "../src/order-guard.js";

const ACCOUNT = "ovh-eu:ab12345-ovh";
import type { OvhConfig } from "../src/config.js";
import { assert, cfgWith, client, done, mockFetch, on, sent, type Route } from "./helpers.js";

// Properties of sameOrder over generated inputs. A failure prints the seed to replay it.
const SEED = Number(process.env.ORDER_GUARD_SEED ?? 20261205);
let state = SEED >>> 0;
// mulberry32. An LCG's low bits alternate, which hid half the input space.
const rnd = (n: number) => {
  let t = (state = (state + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) % n;
};
const pick = <T>(xs: T[]): T => xs[rnd(xs.length)]!;
const PLANS = ["vps-2025-model1", "VPS-2025-MODEL1", "24sk50-v1", "24ska01"];
const LABELS = ["vps_os", "dedicated_os", "region", "dedicated_datacenter"];
const VALUES = ["Ubuntu 24.04", "none_64.en", "europe", "GRA", "gra", "fra", ""];
const HW = ["ram-32g-ecc-2400", "ram-64g-ecc-2400", "softraid-2x4000sa"];
const gen = (): OrderShape => {
  const planCode = pick(PLANS);
  const config: Record<string, string> = {};
  for (const l of LABELS) if (rnd(2)) config[l] = pick(VALUES);
  const options = HW.filter(() => rnd(3) === 0).map((h) => `${h}-${planCode.toLowerCase()}`);
  if (rnd(2)) options.push("option-linux");
  if (rnd(3) === 0) options.push(`vrack-bandwidth-${pick(["1000", "2000"])}-${planCode.toLowerCase()}`);
  return { planCode, config, options };
};
// Hardware options are the plan-specific ones, for example ram-64g-ecc-2400-24sk50-v1.
const hw = (o: OrderShape) => new Set((o.options ?? []).map((x) => x.toLowerCase()).filter((x) => x.endsWith(`-${o.planCode.toLowerCase()}`) && !x.startsWith("vrack-")));
const sub = (x: Set<string>, y: Set<string>) => [...x].every((v) => y.has(v));
const hwOk = (a: OrderShape, b: OrderShape) => sub(hw(a), hw(b)) || sub(hw(b), hw(a));
// An empty value is unknown, like a missing label, so it never separates two orders.
const differs = (a: OrderShape, b: OrderShape) => Object.keys(a.config).some((k) => k in b.config && a.config[k] !== "" && b.config[k] !== "" && a.config[k]!.toLowerCase() !== b.config[k]!.toLowerCase());
const prop = (label: string, check: (a: OrderShape, b: OrderShape) => boolean) => {
  for (let i = 0; i < 500; i++) {
    const a = gen();
    const b = gen();
    if (!check(a, b)) return assert(`${label} (seed ${SEED}, run ${i}: ${JSON.stringify([a, b])})`, false);
  }
  assert(label, true);
};
prop("sameOrder is reflexive", (a) => sameOrder(a, a));
prop("sameOrder is symmetric", (a, b) => sameOrder(a, b) === sameOrder(b, a));
prop("a different plan code is never the same order", (a, b) => a.planCode.toLowerCase() === b.planCode.toLowerCase() || !sameOrder(a, b));
prop("a shared label with a different value is never the same order", (a, b) => !differs(a, b) || !sameOrder(a, b));
prop("hardware where neither side's options all appear on the other is never the same order", (a, b) => hwOk(a, b) || !sameOrder(a, b));
prop("plan, shared labels and hardware decide, a field missing on one side matches", (a, b) => sameOrder(a, b) === (a.planCode.toLowerCase() === b.planCode.toLowerCase() && !differs(a, b) && hwOk(a, b)));
assert(
  "a past order without its datacenter still matches the cart (gra + europe vs europe)",
  sameOrder({ planCode: "24sk50-v1", config: { dedicated_datacenter: "gra", region: "europe" } }, { planCode: "24sk50-v1", config: { region: "europe" } }),
);
assert(
  "a 32 GB and a 64 GB KS in the same place are different orders",
  !sameOrder({ planCode: "24sk50-v1", config: { dedicated_datacenter: "gra" }, options: ["ram-32g-ecc-2400-24sk50-v1"] }, { planCode: "24sk50-v1", config: { dedicated_datacenter: "gra" }, options: ["ram-64g-ecc-2400-24sk50-v1"] }),
);

const CART = "a19d3db3-0643-4dfa-b188-d079a558b07b";
const KS = "c29d3db3-0643-4dfa-b188-d079a558b07b";
const HOUR = 3600e3;
const fromOf = (url: string) => Date.parse(new URL(url).searchParams.get("date.from") ?? "");

interface Past {
  id: number;
  hoursAgo: number;
  plan: string;
  configs: Array<{ label: string; value: string }>;
}

/** /me/order honours date.from like OVHcloud does, and a detail without extension answers 404. */
function history(past: Past[], fail = false): Route[] {
  return [
    on("GET", "/me", { nichandle: "ab12345-ovh" }),
    on("GET", "/me/order", (r) => (fail ? { status: 500, body: { message: "boom" } } : past.filter((o) => Date.now() - o.hoursAgo * HOUR >= fromOf(r.url)).map((o) => o.id))),
    on("GET", /^\/me\/order\/\d+$/, (r) => {
      const o = past.find((x) => r.path === `/me/order/${x.id}`);
      return { orderId: Number(r.path.split("/")[3]), date: new Date(Date.now() - (o?.hoursAgo ?? 0) * HOUR).toISOString() };
    }),
    on("GET", /^\/me\/order\/\d+\/details$/, [1, 2]),
    on("GET", /^\/me\/order\/\d+\/details\/\d+$/, (r) => ({ domain: `srv-${r.path.split("/")[3]}` })),
    on("GET", /^\/me\/order\/\d+\/details\/2\/extension$/, { status: 404, body: { message: "not found" } }),
    on("GET", /^\/me\/order\/\d+\/details\/1\/extension$/, (r) => {
      const o = past.find((p) => r.path.startsWith(`/me/order/${p.id}/`))!;
      return { order: { type: "product", action: "installation", configurations: o.configs, plan: { code: o.plan, duration: "P1M", product: { name: "x" } } } };
    }),
  ];
}

const vpsCart = (status = "available"): Route[] => [
  on("GET", `/order/cart/${CART}`, { cartId: CART, description: "ovh-mcp quote", items: [7, 8] }),
  on("GET", `/order/cart/${CART}/item/7`, { itemId: 7, productId: "vps", settings: { planCode: "vps-2025-model1", pricingMode: "default", quantity: 1 }, configurations: [1, 2] }),
  on("GET", `/order/cart/${CART}/item/8`, { itemId: 8, productId: "vps", parentItemId: 7, settings: { planCode: "option-linux" }, configurations: [] }),
  on("GET", `/order/cart/${CART}/item/7/configuration/1`, { id: 1, label: "vps_datacenter", value: "DE" }),
  on("GET", `/order/cart/${CART}/item/7/configuration/2`, { id: 2, label: "vps_os", value: "Ubuntu 24.04" }),
  on("GET", "/vps/order/rule/datacenter", { datacenters: [{ datacenter: "DE", status, linuxStatus: status, windowsStatus: "available" }, { datacenter: "GRA", status: "available" }] }),
  on("GET", `/order/cart/${CART}/checkout`, { prices: { withTax: { value: 27.95, currencyCode: "EUR" }, withoutTax: { value: 23.49, currencyCode: "EUR" } } }),
  on("POST", `/order/cart/${CART}/checkout`, { orderId: 42, url: "https://www.ovh.com/x", prices: { withTax: { value: 27.95 } } }),
];

const ksCart = (gra: string | { status: number; body: unknown }): Route[] => [
  on("GET", `/order/cart/${KS}`, { cartId: KS, description: "mine", items: [1, 2, 3] }),
  on("GET", `/order/cart/${KS}/item/1`, { itemId: 1, productId: "eco", settings: { planCode: "24sk50-v1" }, configurations: [11, 12] }),
  on("GET", `/order/cart/${KS}/item/2`, { itemId: 2, productId: "eco", parentItemId: 1, settings: { planCode: "ram-64g-ecc-2400-24sk50-v1" }, configurations: [] }),
  on("GET", `/order/cart/${KS}/item/3`, { itemId: 3, productId: "eco", parentItemId: 1, settings: { planCode: "softraid-2x4000sa-24sk50-v1" }, configurations: [] }),
  on("GET", `/order/cart/${KS}/item/1/configuration/11`, { id: 11, label: "dedicated_datacenter", value: "gra" }),
  on("GET", `/order/cart/${KS}/item/1/configuration/12`, { id: 12, label: "region", value: "europe" }),
  on("GET", "/dedicated/server/datacenter/availabilities", () =>
    typeof gra === "string"
      ? [
          { fqn: "24sk50-v1.ram-32g-ecc-2400.softraid-2x4000sa", planCode: "24sk50-v1", memory: "ram-32g-ecc-2400", storage: "softraid-2x4000sa", datacenters: [{ datacenter: "gra", availability: "1H-low" }] },
          { fqn: "24sk50-v1.ram-64g-ecc-2400.softraid-2x4000sa", planCode: "24sk50-v1", memory: "ram-64g-ecc-2400", storage: "softraid-2x4000sa", datacenters: [{ datacenter: "gra", availability: gra }] },
        ]
      : gra,
  ),
  on("POST", `/order/cart/${KS}/checkout`, { orderId: 77 }),
];

const checkouts = () => sent.filter((s) => s.method === "POST" && /\/checkout$/.test(s.path)).length;
const billed = cfgWith({ OVH_MCP_ALLOW_BILLED: "1", OVH_MCP_SUBSIDIARY: "DE" });
const order = { cart_id: CART, expected_total: 27.95, confirm: true };
const vpsPast = (hoursAgo: number, dc = "DE"): Past => ({ id: 900, hoursAgo, plan: "vps-2025-model1", configs: [{ label: "vps_datacenter", value: dc }, { label: "vps_os", value: "Ubuntu 24.04" }] });

// Happy path: nothing recent, in stock, one checkout.
{
  mockFetch([...vpsCart(), ...history([])]);
  const c = await client(billed);
  const r = await c.call("vps_order", order);
  assert("happy path: no recent order and in stock places the order once", !r.isError && checkouts() === 1);
  const again = await c.call("vps_order", order);
  assert("the same cart twice is refused, nothing new ordered", again.isError && again.text.includes("claimed for checkout") && again.text.includes("may or may not") && again.text.includes("Nothing was ordered") && checkouts() === 1);
  await c.close();
}

// Two carts for the same order, while OVHcloud does not list the first order yet.
{
  const CART2 = "b19d3db3-0643-4dfa-b188-d079a558b07b";
  const twin = vpsCart().map((r) => (req: Parameters<Route>[0]) => r({ ...req, path: req.path.replace(CART2, CART) }));
  mockFetch([...twin, ...history([])]);
  const c = await client(billed);
  const both = await Promise.all([c.call("vps_order", order), c.call("vps_order", { ...order, cart_id: CART2 })]);
  assert("two carts for the same order at once, only one is checked out", both.filter((r) => !r.isError).length === 1 && checkouts() === 1);
  const later = await c.call("vps_order", { ...order, cart_id: CART2 });
  assert("a second cart for the same order is refused although /me/order lags", later.isError && later.text.includes("DUPLICATE GUARD") && later.text.includes("Nothing was ordered") && checkouts() === 1);
  await c.close();
}

// Duplicate within the window.
{
  mockFetch([...vpsCart(), ...history([vpsPast(2)])]);
  const c = await client(billed);
  const r = await c.call("vps_order", order);
  assert("a duplicate within 24h is refused and names the earlier order", r.isError && r.text.includes("DUPLICATE GUARD") && r.text.includes("900") && r.text.includes("Nothing was ordered") && checkouts() === 0);
  const short = await c.call("vps_order", { ...order, duplicate_override_reason: "dup" });
  assert("an override without a real reason is rejected", short.isError && checkouts() === 0);
  const ok = await c.call("vps_order", { ...order, duplicate_override_reason: "second web node for the cluster, on purpose" });
  assert("an override with a reason places the order", !ok.isError && checkouts() === 1);
  await c.close();
}

// Outside the window, another datacenter, and a configurable window.
{
  mockFetch([...vpsCart(), ...history([vpsPast(30)])]);
  const c = await client(billed);
  assert("the same order 30h ago is outside the default window and allowed", !(await c.call("vps_order", order)).isError && checkouts() === 1);
  await c.close();
  mockFetch([...vpsCart(), ...history([vpsPast(30)])]);
  const w = await client(cfgWith({ OVH_MCP_ALLOW_BILLED: "1", OVH_MCP_SUBSIDIARY: "DE", OVH_MCP_DUPLICATE_WINDOW_HOURS: "48" }));
  const r = await w.call("vps_order", order);
  assert("a 48h window catches the order from 30h ago", r.isError && r.text.includes("48h") && checkouts() === 0);
  await w.close();
  mockFetch([...vpsCart(), ...history([vpsPast(2, "GRA")])]);
  const g = await client(billed);
  assert("a recent order in another datacenter is not a duplicate", !(await g.call("vps_order", order)).isError && checkouts() === 1);
  await g.close();
}

// Stock.
{
  mockFetch([...vpsCart("out-of-stock"), ...history([])]);
  const c = await client(billed);
  const r = await c.call("vps_order", order);
  assert("out of stock is refused before checkout", r.isError && r.text.includes("STOCK GUARD") && r.text.includes("out-of-stock") && r.text.includes("Nothing was ordered") && checkouts() === 0);
  await c.close();
  mockFetch([...vpsCart().filter((_, i) => i !== 5), on("GET", "/vps/order/rule/datacenter", { status: 503, body: { message: "down" } }), ...history([])]);
  const e = await client(billed);
  const r2 = await e.call("vps_order", order);
  assert("an availability API error blocks the checkout", r2.isError && r2.text.includes("STOCK GUARD") && r2.text.includes("could not") && checkouts() === 0);
  await e.close();
}

// Order history unreadable: fail closed.
{
  mockFetch([...vpsCart(), ...history([], true)]);
  const c = await client(billed);
  const r = await c.call("vps_order", order);
  assert("an unreadable order history blocks the checkout", r.isError && r.text.includes("could not read your recent orders") && checkouts() === 0);
  await c.close();
  mockFetch([...vpsCart(), on("GET", /^\/me\/order\/\d+\/details\/2\/extension$/, { status: 500, body: { message: "boom" } }), ...history([vpsPast(30)])]);
  const x = await client(cfgWith({ OVH_MCP_ALLOW_BILLED: "1", OVH_MCP_SUBSIDIARY: "DE", OVH_MCP_DUPLICATE_WINDOW_HOURS: "48" }));
  const r2 = await x.call("vps_order", order);
  assert("an order detail failing with 500 blocks, only a 404 means no product", r2.isError && r2.text.includes("HTTP 500") && checkouts() === 0);
  await x.close();
}

// Raw checkout of a dedicated server cart through ovh_request (KS-5 shaped, from a real order).
{
  const raw = { method: "POST", path: `/order/cart/${KS}/checkout`, body: { autoPayWithPreferredPaymentMethod: false, waiveRetractationPeriod: false }, confirm: true };
  mockFetch([...ksCart("unavailable"), ...history([])]);
  let c = await client(billed);
  let r = await c.call("ovh_request", raw);
  assert("raw checkout: the chosen hardware unavailable in gra is refused", r.isError && r.text.includes("STOCK GUARD") && r.text.includes("unavailable") && checkouts() === 0);
  await c.close();
  for (const status of ["unknown", "comingSoon"]) {
    mockFetch([...ksCart(status), ...history([])]);
    c = await client(billed); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
    r = await c.call("ovh_request", raw); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
    assert(`raw checkout: availability ${status} is refused`, r.isError && r.text.includes("STOCK GUARD") && checkouts() === 0);
    await c.close(); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
  }
  mockFetch([...ksCart({ status: 500, body: { message: "boom" } }), ...history([])]);
  c = await client(billed);
  assert("raw checkout: a dedicated availability error blocks", (await c.call("ovh_request", raw)).isError && checkouts() === 0);
  await c.close();
  const ksPast: Past = { id: 265817743, hoursAgo: 3, plan: "24sk50-v1", configs: [{ label: "region", value: "europe" }, { label: "dedicated_os", value: "none_64.en" }, { label: "dedicated_datacenter", value: "gra" }] };
  mockFetch([...ksCart("72H"), ...history([ksPast])]);
  c = await client(billed);
  r = await c.call("ovh_request", raw);
  assert("raw checkout: the same KS plan in gra 3h ago is a duplicate", r.isError && r.text.includes("DUPLICATE GUARD") && r.text.includes("265817743") && checkouts() === 0);
  r = await c.call("ovh_request", { ...raw, duplicate_override_reason: "a second KS-5 for backups, on purpose" });
  const posted = sent.filter((s) => s.method === "POST" && /\/checkout$/.test(s.path));
  assert("raw checkout: in stock with an override goes through once, body untouched", !r.isError && posted.length === 1 && posted[0]!.body === JSON.stringify(raw.body));
  await c.close();
}

// The guard only reads: no write but the one checkout ever leaves.
{
  mockFetch([...vpsCart(), ...history([vpsPast(30)])]);
  const c = await client(billed);
  await c.call("vps_order", order);
  assert("the guard itself sends no write", sent.filter((s) => s.method !== "GET").length === 1);
  await c.close();
}

// A client that answers the billed-action question, and runs onAsk while the person decides.
async function asking(cfg: OvhConfig, onAsk: () => void) {
  const server = new McpServer({ name: "ovh-mcp", version: "test" });
  registerAllTools(server, cfg, {});
  const [x, y] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "t", version: "1" }, { capabilities: { elicitation: { form: {} } } });
  c.setRequestHandler(ElicitRequestSchema, async () => {
    onAsk();
    return { action: "accept", content: { proceed: true } };
  });
  await Promise.all([server.connect(x), c.connect(y)]);
  return async (name: string, args: Record<string, unknown>) => {
    const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!r.isError, text: r.content.map((t) => t.text).join("\n") };
  };
}

// Stock and history are read again after the person answers, right before checkout.
{
  let stock = "available";
  mockFetch([...vpsCart().filter((_, i) => i !== 5), on("GET", "/vps/order/rule/datacenter", () => ({ datacenters: [{ datacenter: "DE", status: stock, linuxStatus: stock }] })), ...history([])]);
  const call = await asking(billed, () => (stock = "out-of-stock"));
  const r = await call("vps_order", order);
  assert("stock gone while the person decides is refused", r.isError && r.text.includes("STOCK GUARD") && checkouts() === 0);
  const past: Past[] = [];
  mockFetch([...vpsCart(), ...history(past)]);
  const call2 = await asking(billed, () => past.push(vpsPast(0)));
  const r2 = await call2("vps_order", order);
  assert("a duplicate placed while the person decides is refused", r2.isError && r2.text.includes("DUPLICATE GUARD") && checkouts() === 0);
  const ksPast: Past[] = [];
  mockFetch([...ksCart("72H"), ...history(ksPast)]);
  const call3 = await asking(billed, () => ksPast.push({ id: 5, hoursAgo: 0, plan: "24sk50-v1", configs: [{ label: "dedicated_datacenter", value: "gra" }] }));
  const r3 = await call3("ovh_request", { method: "POST", path: `/order/cart/${KS}/checkout`, body: {}, confirm: true });
  assert("raw checkout: a duplicate placed while the person decides is refused", r3.isError && r3.text.includes("DUPLICATE GUARD") && checkouts() === 0);
}

// The price is read again as the last step, after the stock and history reads.
{
  let stockRead = false;
  mockFetch([
    ...vpsCart().filter((_, i) => i !== 5 && i !== 6),
    on("GET", "/vps/order/rule/datacenter", () => ((stockRead = true), { datacenters: [{ datacenter: "DE", status: "available" }] })),
    on("GET", `/order/cart/${CART}/checkout`, () => ({ prices: { withTax: { value: stockRead ? 999 : 27.95, currencyCode: "EUR" }, withoutTax: { value: 1 } } })),
    ...history([]),
  ]);
  const c = await client(billed);
  const r = await c.call("vps_order", order);
  assert("a price that moves during the guard's reads is refused", r.isError && r.text.includes("999") && checkouts() === 0);
  await c.close();
}

// Missing datacenter in the past order, and different hardware, through a raw checkout.
{
  const raw = { method: "POST", path: `/order/cart/${KS}/checkout`, body: {}, confirm: true };
  mockFetch([...ksCart("72H"), ...history([{ id: 6, hoursAgo: 2, plan: "24sk50-v1", configs: [{ label: "region", value: "europe" }] }])]);
  let c = await client(billed);
  let r = await c.call("ovh_request", raw);
  assert("raw checkout: a past order without its datacenter is still a duplicate", r.isError && r.text.includes("DUPLICATE GUARD") && checkouts() === 0);
  await c.close();
  const extra: Route = on("GET", /^\/me\/order\/7\/details$/, [1, 3]);
  const ram64: Route = on("GET", /^\/me\/order\/7\/details\/3\/extension$/, { order: { configurations: [], plan: { code: "ram-64g-ecc-2400-24sk50-v1" } } });
  mockFetch([...ksCart("72H").map((rt) => (q: Parameters<Route>[0]) => rt({ ...q })), extra, ram64, ...history([{ id: 7, hoursAgo: 2, plan: "24sk50-v1", configs: [{ label: "dedicated_datacenter", value: "gra" }] }])]);
  c = await client(billed);
  r = await c.call("ovh_request", raw);
  assert("raw checkout: the same 64 GB KS bought 2h ago is a duplicate", r.isError && r.text.includes("DUPLICATE GUARD") && checkouts() === 0);
  await c.close();
  const ram32: Route = on("GET", /^\/me\/order\/7\/details\/3\/extension$/, { order: { configurations: [], plan: { code: "ram-32g-ecc-2400-24sk50-v1" } } });
  mockFetch([...ksCart("72H"), extra, ram32, ...history([{ id: 7, hoursAgo: 2, plan: "24sk50-v1", configs: [{ label: "dedicated_datacenter", value: "gra" }] }])]);
  c = await client(billed);
  r = await c.call("ovh_request", raw);
  assert("raw checkout: a 32 GB KS bought 2h ago does not block a 64 GB one", !r.isError && checkouts() === 1);
  await c.close();
}

// Dedicated stock is an allowlist: only a delivery time in hours is in stock.
for (const status of ["out-of-stock", "", "somethingNew"]) {
  mockFetch([...ksCart(status), ...history([])]);
  const c = await client(billed); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
  const r = await c.call("ovh_request", { method: "POST", path: `/order/cart/${KS}/checkout`, body: {}, confirm: true }); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
  assert(`dedicated availability ${JSON.stringify(status)} is refused`, r.isError && r.text.includes("STOCK GUARD") && checkouts() === 0);
  if (status === "out-of-stock") assert("a dedicated refusal points to dedicated availability, not vps_datacenters", r.text.includes("/dedicated/server/datacenter/availabilities") && !r.text.includes("vps_datacenters"));
  await c.close(); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
}

// The window never rounds down to zero.
{
  const w = (v: string) => cfgWith({ OVH_MCP_DUPLICATE_WINDOW_HOURS: v }).duplicateWindowHours;
  assert("a 0.5h window rounds up to 1h", w("0.5") === 1);
  assert("a 1.2h window rounds up to 2h", w("1.2") === 2);
  assert("0, negative or text keep the 24h default", w("0") === 24 && w("-3") === 24 && w("abc") === 24);
  assert("the window is capped at 720h", w("9999") === 720);
}

// Missing or malformed data refuses, except a 404 detail extension.
{
  const cases: Array<[string, Route[]]> = [
    ["an empty cart item", [on("GET", `/order/cart/${CART}/item/7`, {}), ...vpsCart(), ...history([])]],
    ["a cart item with a blank plan and product", [on("GET", `/order/cart/${CART}/item/7`, { itemId: 7, productId: "", settings: { planCode: "" }, configurations: [] }), ...vpsCart(), ...history([])]],
    ["a null order history", [...vpsCart(), on("GET", "/me/order", null), ...history([])]],
    ["a history detail without a plan", [...vpsCart(), on("GET", /^\/me\/order\/\d+\/details\/1\/extension$/, { order: {} }), ...history([vpsPast(1, "GRA")])]],
    ["a null stock answer", [...vpsCart().filter((_, i) => i !== 5), on("GET", "/vps/order/rule/datacenter", null), ...history([])]],
  ];
  for (const [label, routes] of cases) {
    mockFetch(routes);
    const c = await client(billed); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
    const r = await c.call("vps_order", order); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
    assert(`${label} refuses the checkout`, r.isError && r.text.includes("Nothing was ordered") && checkouts() === 0);
    await c.close(); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
  }
}

// A path the request layer rejects never claims the cart.
{
  mockFetch([...ksCart("72H"), ...history([])]);
  const c = await client(billed);
  const bad = await c.call("ovh_request", { method: "POST", path: `/1.0/order/cart/${KS}/checkout`, body: {}, confirm: true });
  const good = await c.call("ovh_request", { method: "POST", path: `/order/cart/${KS}/checkout`, body: {}, confirm: true });
  assert("a rejected path leaves the cart usable", bad.isError && !good.isError && checkouts() === 1);
  await c.close();
}

// Another process, or a restart, sees the reservation through the shared store.
{
  const shape = JSON.stringify([{ planCode: "vps-2025-model1", config: { vps_datacenter: "DE", vps_os: "Ubuntu 24.04" }, options: [] }]);
  mockFetch([...vpsCart(), ...history([])]);
  const other = spawnSync(process.execPath, ["--import", "tsx", "test/order-guard-other-process.ts", ACCOUNT, "d19d3db3-0643-4dfa-b188-d079a558b07b", shape], { encoding: "utf8", env: process.env });
  const c = await client(billed);
  const r = await c.call("vps_order", order);
  assert("another process's checkout of the same order blocks this one", other.stdout === "claimed" && r.isError && r.text.includes("DUPLICATE GUARD") && checkouts() === 0);
  await c.close();
}

// Round 2. The account, the lock, the store and the hardware.
const ACCOUNT_STORE = () => join(process.env.OVH_MCP_HOME!, "order-reservations.json");
const storeHas = (cart: string) => existsSync(ACCOUNT_STORE()) && readFileSync(ACCOUNT_STORE(), "utf8").includes(cart);
const writeEntries = (entries: unknown[]) => writeFileSync(ACCOUNT_STORE(), JSON.stringify({ version: 1, entries }));
const vpsLine = { planCode: "vps-2025-model1", config: { vps_datacenter: "DE", vps_os: "Ubuntu 24.04" }, options: ["option-linux"] };

// The cart is claimed before the last price read, so a lock wait cannot hide a price change.
{
  let claimedAtLastRead = false;
  let reads = 0;
  mockFetch([
    ...vpsCart().filter((_, i) => i !== 6),
    on("GET", `/order/cart/${CART}/checkout`, () => ((claimedAtLastRead = storeHas(CART)), reads++, { prices: { withTax: { value: reads > 1 ? 999 : 27.95, currencyCode: "EUR" }, withoutTax: { value: 1 } } })),
    ...history([]),
  ]);
  const c = await client(billed);
  const r = await c.call("vps_order", order);
  assert("the cart is claimed before the final price read", claimedAtLastRead);
  assert("a price change at the final read is refused and frees the cart", r.isError && r.text.includes("999") && checkouts() === 0 && !storeHas(CART));
  await c.close();
}

// Dedicated stock must match every hardware part the cart selected.
{
  const sys = (a: string, b: string): Route[] => [
    on("GET", `/order/cart/${KS}`, { cartId: KS, items: [1, 2, 3, 4] }),
    on("GET", `/order/cart/${KS}/item/4`, { itemId: 4, productId: "eco", parentItemId: 1, settings: { planCode: "sys-ssd-500-24sk50-v1" }, configurations: [] }),
    on("GET", "/dedicated/server/datacenter/availabilities", [
      { planCode: "24sk50-v1", memory: "ram-64g-ecc-2400", storage: "softraid-2x4000sa", systemStorage: "sys-ssd-500", gpu: null, datacenters: [{ datacenter: "gra", availability: a }] },
      { planCode: "24sk50-v1", memory: "ram-64g-ecc-2400", storage: "softraid-2x4000sa", systemStorage: "sys-nvme-1000", datacenters: [{ datacenter: "gra", availability: b }] },
    ]),
  ];
  const raw = { method: "POST", path: `/order/cart/${KS}/checkout`, body: {}, confirm: true };
  mockFetch([...sys("unavailable", "72H"), ...ksCart("72H"), ...history([])]);
  let c = await client(billed);
  assert("the selected system disk unavailable is refused although another disk is in stock", (await c.call("ovh_request", raw)).isError && checkouts() === 0);
  await c.close();
  mockFetch([...sys("72H", "unavailable"), ...ksCart("72H"), ...history([])]);
  c = await client(billed);
  assert("the selected system disk in stock is allowed", !(await c.call("ovh_request", raw)).isError && checkouts() === 1);
  await c.close();
  mockFetch([on("GET", "/dedicated/server/datacenter/availabilities", [{ planCode: "24sk50-v1", memory: "ram-64g-ecc-2400", datacenters: [{ datacenter: "gra", availability: "1H-low" }] }]), ...ksCart("72H"), ...history([])]);
  c = await client(billed);
  assert("a stock row missing the selected storage does not count as in stock", (await c.call("ovh_request", raw)).isError && checkouts() === 0);
  await c.close();
  mockFetch([on("GET", "/dedicated/server/datacenter/availabilities", [{ planCode: "24sk50-v1", memory: "ram-64g-ecc-2400", storage: "softraid-2x4000sa", gpu: "gpu-a100", datacenters: [{ datacenter: "gra", availability: "1H-low" }] }]), ...ksCart("72H"), ...history([])]);
  c = await client(billed);
  assert("a stock row for a GPU the cart did not select does not count", (await c.call("ovh_request", raw)).isError && checkouts() === 0);
  await c.close();
}

// A history value that is missing is unknown, so it cannot hide a duplicate.
{
  mockFetch([...ksCart("72H"), ...history([{ id: 8, hoursAgo: 1, plan: "24sk50-v1", configs: [{ label: "dedicated_datacenter" } as { label: string; value: string }] }])]);
  const c = await client(billed);
  const r = await c.call("ovh_request", { method: "POST", path: `/order/cart/${KS}/checkout`, body: {}, confirm: true });
  assert("a past order whose datacenter has no value is still a duplicate", r.isError && r.text.includes("DUPLICATE GUARD") && checkouts() === 0);
  await c.close();
}

// Reservations follow the OVHcloud account, not the key pair.
{
  const CART2 = "b19d3db3-0643-4dfa-b188-d079a558b07b";
  const twin = vpsCart().map((r) => (req: Parameters<Route>[0]) => r({ ...req, path: req.path.replace(CART2, CART) }));
  mockFetch([...twin, ...history([])]);
  const first = await client(billed);
  assert("first key pair orders", !(await first.call("vps_order", order)).isError && checkouts() === 1);
  const second = await client(cfgWith({ OVH_MCP_ALLOW_BILLED: "1", OVH_MCP_SUBSIDIARY: "DE", OVH_CONSUMER_KEY: "ConsumerDDDDDDDDDDDDDDDDDDDDDDDDD" }));
  const r = await second.call("vps_order", { ...order, cart_id: CART2 });
  assert("a second key pair on the same account is refused for the same order", r.isError && r.text.includes("DUPLICATE GUARD") && checkouts() === 1);
  await first.close();
  await second.close();
  mockFetch([on("GET", "/me", { status: 500, body: { message: "boom" } }), ...vpsCart(), ...history([])]);
  const c = await client(billed);
  const r2 = await c.call("vps_order", order);
  assert("an unreadable account id refuses the checkout", r2.isError && r2.text.includes("Nothing was ordered") && checkouts() === 0);
  await c.close();
}

// The lock. Parallel writers lose nothing, a crashed holder is recovered, a live one is waited on.
{
  mockFetch([]);
  const runs = Array.from({ length: 8 }, (_, i) => new Promise<string>((done) => {
    const p = spawn(process.execPath, ["--import", "tsx", "test/order-guard-other-process.ts", ACCOUNT, `e${i}9d3db3-0643-4dfa-b188-d079a558b07b`, JSON.stringify([{ planCode: `plan-${i}`, config: {} }])], { env: process.env });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", () => done(out));
  }));
  const outs = await Promise.all(runs);
  const kept = JSON.parse(readFileSync(ACCOUNT_STORE(), "utf8")).entries.length;
  assert(`8 parallel writers all claim and all 8 reservations are kept (${outs.filter((o) => o === "claimed").length} claimed, ${kept} kept)`, outs.every((o) => o === "claimed") && kept === 8);
  const LOCK = `${ACCOUNT_STORE()}.lock`;
  const BOOT = Math.round((Date.now() - uptime() * 1000) / 60e3);
  const lockOf = (pid: number, host = hostname(), boot = BOOT) => JSON.stringify({ pid, host, boot, id: `t${pid}` });
  const aged = (ms: number) => utimesSync(LOCK, new Date(Date.now() - ms), new Date(Date.now() - ms));
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  mockFetch([]);
  writeFileSync(LOCK, lockOf(Number(dead.stdout)));
  assert("a lock whose owner process is dead is recovered at once", claimOrder(ACCOUNT, CART, [vpsLine], 24) === undefined);
  mockFetch([]);
  writeFileSync(LOCK, lockOf(1));
  aged(60e3);
  let t = Date.now();
  let r = claimOrder(ACCOUNT, CART, [vpsLine], 24);
  const live = existsSync(LOCK) ? readFileSync(LOCK, "utf8") : "";
  assert("a live owner past the stale age is never stolen, the claim waits and refuses", typeof r === "string" && r.includes("Nothing was ordered") && Date.now() - t >= 4000 && live === lockOf(1));
  mockFetch([]);
  writeFileSync(LOCK, lockOf(process.pid, "other-host"));
  aged(60e3);
  t = Date.now();
  r = claimOrder(ACCOUNT, CART, [vpsLine], 24);
  assert("another host's lock 1 min old is kept", typeof r === "string" && existsSync(LOCK) && readFileSync(LOCK, "utf8") === lockOf(process.pid, "other-host"));
  mockFetch([]);
  writeFileSync(LOCK, lockOf(process.pid, "other-host"));
  aged(11 * 60e3);
  assert("another host's lock 11 min old is recovered", claimOrder(ACCOUNT, CART, [vpsLine], 24) === undefined);
  mockFetch([]);
  writeFileSync(LOCK, "222 fresh");
  steal("111 stale");
  assert("a steal that finds a newer token puts that lock back", existsSync(LOCK) && readFileSync(LOCK, "utf8") === "222 fresh");
  if (!existsSync(LOCK)) writeFileSync(LOCK, "222 fresh");
  steal("222 fresh");
  assert("a steal that finds the stale token removes it", !existsSync(LOCK));
}

// The store. Every entry is checked, the current window decides, and the advice never drops a pending order.
{
  mockFetch([]);
  const now = Date.now();
  writeEntries([{ account: ACCOUNT, cartId: "x", created: now, lines: [vpsLine] }]);
  const r = claimOrder(ACCOUNT, CART, [vpsLine], 24) ?? "";
  assert("an entry without expiry refuses, it is not silently dropped", r.includes("Nothing was ordered"));
  assert("store trouble advice says to check orders first and never to delete", r.includes("/me/order") && !/delete/i.test(r));
  writeEntries([{ account: ACCOUNT, cartId: "x", created: now, expires: 1e100, lines: [vpsLine] }]);
  assert("an entry that never expires refuses", (claimOrder(ACCOUNT, CART, [vpsLine], 24) ?? "").includes("Nothing was ordered"));
  writeEntries([{ account: ACCOUNT, cartId: "old", created: now - 30 * HOUR, expires: now + 690 * HOUR, lines: [vpsLine] }]);
  assert("a claim 30h old does not block a 24h window", claimOrder(ACCOUNT, CART, [vpsLine], 24) === undefined);
  mockFetch([]);
  writeEntries([{ account: ACCOUNT, cartId: "old", created: now - 30 * HOUR, expires: now + 690 * HOUR, lines: [vpsLine] }]);
  const w = claimOrder(ACCOUNT, CART, [vpsLine], 48) ?? "";
  assert("the same claim blocks a 48h window and states its real age", w.includes("DUPLICATE GUARD") && w.includes("30h ago"));
}

// Tests always run in a fresh temporary home, and the reset refuses any other.
{
  const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `await import("./test/helpers.ts"); process.stdout.write(process.env.OVH_MCP_HOME ?? "")`], { encoding: "utf8", env: { ...process.env, OVH_MCP_HOME: "/var/inherited-home" } });
  assert("an inherited OVH_MCP_HOME is replaced by a fresh temp dir", r.stdout.includes("ovh-mcp-test-") && !r.stdout.includes("inherited"));
  const keep = process.env.OVH_MCP_HOME;
  process.env.OVH_MCP_HOME = join(process.cwd(), "not-a-temp-home");
  let threw = false;
  try {
    resetOrderGuard();
  } catch {
    threw = true;
  }
  process.env.OVH_MCP_HOME = keep;
  assert("the reset refuses a home outside the temp dir", threw && !existsSync(join(process.cwd(), "not-a-temp-home")));
}

// Nullable configurations are valid, and a validated cart is never checked out.
{
  mockFetch([
    on("GET", `/order/cart/${CART}/item/8`, { itemId: 8, productId: "vps", parentItemId: 7, settings: { planCode: "option-linux" }, configurations: null }),
    ...vpsCart(),
    ...history([]),
  ]);
  let c = await client(billed);
  assert("configurations null on an option is accepted", !(await c.call("vps_order", order)).isError && checkouts() === 1);
  await c.close();
  mockFetch([on("GET", `/order/cart/${CART}`, { cartId: CART, description: "ovh-mcp quote", items: [7, 8], readOnly: true }), ...vpsCart(), ...history([])]);
  c = await client(billed);
  const r = await c.call("vps_order", { ...order, duplicate_override_reason: "intended second order for a test" });
  assert("a read-only, already validated cart is refused even with an override", r.isError && r.text.includes("already validated") && checkouts() === 0);
  await c.close();
}

// Round 3. Exact hardware codes, a failed final price read, and history kept per server.
{
  const raw = { method: "POST", path: `/order/cart/${KS}/checkout`, body: {}, confirm: true };
  mockFetch([
    on("GET", `/order/cart/${KS}`, { cartId: KS, items: [1, 2, 3, 4] }),
    on("GET", `/order/cart/${KS}/item/4`, { itemId: 4, productId: "eco", parentItemId: 1, settings: { planCode: "sys-ssd-5000-24sk50-v1" }, configurations: [] }),
    on("GET", "/dedicated/server/datacenter/availabilities", [{ planCode: "24sk50-v1", memory: "ram-64g-ecc-2400", storage: "softraid-2x4000sa", systemStorage: "sys-ssd-500", datacenters: [{ datacenter: "gra", availability: "72H" }] }]),
    ...ksCart("72H"),
    ...history([]),
  ]);
  const c = await client(billed);
  assert("stock for sys-ssd-500 never stands in for a sys-ssd-5000 disk", (await c.call("ovh_request", raw)).isError && checkouts() === 0);
  await c.close();
}
for (const [label, fail] of [["a 503", { status: 503, body: { message: "down" } }], ["a null body", null]] as const) {
  let reads = 0;
  mockFetch([
    ...vpsCart().filter((_, i) => i !== 6),
    on("GET", `/order/cart/${CART}/checkout`, () => (++reads === 2 ? fail : { prices: { withTax: { value: 27.95, currencyCode: "EUR" }, withoutTax: { value: 1 } } })),
    ...history([]),
  ]);
  const c = await client(billed); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
  const r = await c.call("vps_order", order); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
  assert(`${label} on the final price read refuses and frees the cart`, r.isError && checkouts() === 0 && !storeHas(CART));
  await c.close(); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
}
{
  // One past order, two servers. gra had 32 GB, fra had 64 GB and the same 4 TB disks as the new cart.
  const lines: Record<number, [string, string, Array<{ label: string; value: string }>]> = {
    1: ["srv-a", "24sk50-v1", [{ label: "dedicated_datacenter", value: "gra" }]],
    2: ["srv-a", "ram-32g-ecc-2400-24sk50-v1", []],
    3: ["srv-b", "24sk50-v1", [{ label: "dedicated_datacenter", value: "fra" }]],
    4: ["srv-b", "ram-64g-ecc-2400-24sk50-v1", []],
    5: ["srv-b", "softraid-2x4000sa-24sk50-v1", []],
  };
  mockFetch([
    on("GET", "/me", { nichandle: "ab12345-ovh" }),
    on("GET", "/me/order", [9]),
    on("GET", "/me/order/9", () => ({ orderId: 9, date: new Date(Date.now() - HOUR).toISOString() })),
    on("GET", "/me/order/9/details", [1, 2, 3, 4, 5]),
    on("GET", /^\/me\/order\/9\/details\/\d$/, (q) => ({ domain: lines[Number(q.path.split("/").pop())]![0] })),
    on("GET", /^\/me\/order\/9\/details\/\d\/extension$/, (q) => {
      const [, code, configurations] = lines[Number(q.path.split("/")[5])]!;
      return { order: { configurations, plan: { code } } };
    }),
    ...ksCart("72H"),
  ]);
  const c = await client(billed);
  const r = await c.call("ovh_request", { method: "POST", path: `/order/cart/${KS}/checkout`, body: {}, confirm: true });
  assert("a past 32 GB gra server does not borrow the fra server's 64 GB to block a new 64 GB gra", !r.isError && checkouts() === 1);
  await c.close();
}

// Final round. Busy accounts, the override and in-flight claims, reused pids, clock steps, POST outcomes.
{
  const many = (n: number, hoursAgo = 1): Past[] => Array.from({ length: n }, (_, i) => ({ id: 1000 + i, hoursAgo, plan: "other-plan", configs: [] }));
  mockFetch([...vpsCart(), ...history(many(30))]);
  let c = await client(billed);
  assert("30 unrelated orders in the window no longer block a checkout", !(await c.call("vps_order", order)).isError && checkouts() === 1);
  await c.close();
  mockFetch([...vpsCart(), ...history(many(120))]);
  c = await client(billed);
  const r = await c.call("vps_order", order);
  assert("past the read limit the refusal says how to narrow the window", r.isError && r.text.includes("OVH_MCP_DUPLICATE_WINDOW_HOURS") && checkouts() === 0);
  await c.close();
  // A list that ignores date.from: reading newest first stops at the first order older than the window.
  mockFetch([...vpsCart(), on("GET", "/me/order", [5, 6]), ...history([{ ...vpsPast(100), id: 5 }, { id: 6, hoursAgo: 1, plan: "other-plan", configs: [] }])]);
  c = await client(billed);
  assert("an order older than the window is not read even if the list returns it", !(await c.call("vps_order", order)).isError && checkouts() === 1);
  await c.close();
}
{
  const reason = { duplicate_override_reason: "a second node on purpose, for the test" };
  mockFetch([...vpsCart(), ...history([])]);
  writeEntries([{ account: ACCOUNT, cartId: "inflight", created: Date.now(), expires: Date.now() + 700 * HOUR, lines: [vpsLine] }]);
  let c = await client(billed);
  const r = await c.call("vps_order", { ...order, ...reason });
  assert("the override never passes a claim whose checkout may still be in flight", r.isError && r.text.includes("DUPLICATE GUARD") && checkouts() === 0);
  await c.close();
  mockFetch([...vpsCart(), ...history([])]);
  writeEntries([{ account: ACCOUNT, cartId: "inflight", created: Date.now(), expires: Date.now() + 700 * HOUR, lines: [vpsLine] }]);
  let asked = 0;
  const call = await asking(billed, () => asked++);
  const early = await call("vps_order", { ...order, ...reason });
  assert("the in-flight refusal comes before the person is asked", early.isError && asked === 0 && checkouts() === 0);
  mockFetch([...vpsCart(), ...history([])]);
  writeEntries([{ account: ACCOUNT, cartId: "done", created: Date.now(), expires: Date.now() + 700 * HOUR, lines: [vpsLine], sent: true }]);
  c = await client(billed);
  assert("the override passes a claim whose checkout OVHcloud accepted", !(await c.call("vps_order", { ...order, ...reason })).isError && checkouts() === 1);
  assert("a successful checkout marks its claim as sent", JSON.parse(readFileSync(ACCOUNT_STORE(), "utf8")).entries.some((e: { cartId: string; sent?: boolean }) => e.cartId === CART && e.sent === true));
  await c.close();
}
{
  const LOCK = `${ACCOUNT_STORE()}.lock`;
  const BOOT = Math.round((Date.now() - uptime() * 1000) / 60e3);
  mockFetch([]);
  writeFileSync(LOCK, JSON.stringify({ pid: process.pid, host: hostname(), boot: BOOT, id: "an-earlier-life" }));
  assert("a lock with this process's pid but another token is stale (pid reused after a restart)", claimOrder(ACCOUNT, CART, [vpsLine], 24) === undefined);
  mockFetch([]);
  writeFileSync(LOCK, JSON.stringify({ pid: 1, host: hostname(), boot: BOOT - 600, id: "before-reboot" }));
  assert("a lock from before the last boot is stale even if its pid is alive now", claimOrder(ACCOUNT, CART, [vpsLine], 24) === undefined);
  mockFetch([]);
  writeFileSync(LOCK, JSON.stringify({ pid: 1, host: hostname(), boot: BOOT, id: "stuck" }));
  utimesSync(LOCK, new Date(Date.now() - 3 * 60e3), new Date(Date.now() - 3 * 60e3));
  const held = claimOrder(ACCOUNT, CART, [vpsLine], 24);
  assert("a live local owner is kept however long it holds the lock", typeof held === "string" && existsSync(LOCK) && readFileSync(LOCK, "utf8").includes('"stuck"'));
  mockFetch([]);
  writeFileSync(LOCK, JSON.stringify({ pid: 1, host: hostname(), boot: BOOT - 3, id: "container-pid-1-before-restart" }));
  assert("a PID 1 lock from before a host reboot is taken over by the boot minute", claimOrder(ACCOUNT, CART, [vpsLine], 24) === undefined);
}
{
  mockFetch([]);
  const later = Date.now() + 2 * HOUR;
  writeEntries([{ account: ACCOUNT, cartId: "future", created: later, expires: later + 700 * HOUR, lines: [vpsLine] }]);
  const r = claimOrder(ACCOUNT, CART, [vpsLine], 24) ?? "";
  assert("an entry dated after now (the clock stepped back) still counts, aged 0h", r.includes("DUPLICATE GUARD") && r.includes("future") && r.includes("0h ago"));
  mockFetch([]);
  writeEntries([{ account: ACCOUNT, cartId: "future", created: later, expires: later + 700 * HOUR, lines: [vpsLine] }]);
  claimOrder(ACCOUNT, CART, [{ ...vpsLine, planCode: "other-plan" }], 24);
  const kept = JSON.parse(readFileSync(ACCOUNT_STORE(), "utf8")).entries.find((e: { cartId: string }) => e.cartId === "future");
  assert("a future-dated entry is rewritten with its times capped at now", !!kept && kept.created <= Date.now() && kept.expires <= Date.now() + 720 * HOUR);
  mockFetch([]);
  writeEntries([{ account: ACCOUNT, cartId: "x", created: Date.now(), expires: Date.now() + HOUR, lines: [vpsLine] }, { account: ACCOUNT, cartId: "broken", created: Date.now(), lines: [vpsLine] }]);
  const b = claimOrder(ACCOUNT, CART, [vpsLine], 24) ?? "";
  assert("a malformed entry is named, and the advice does not promise a retry", b.includes("Nothing was ordered") && b.includes("broken") && !/retry in a minute/i.test(b) && !/delete/i.test(b));
}
for (const [tool, args] of [["vps_order", order], ["ovh_request", { method: "POST", path: `/order/cart/${CART}/checkout`, body: {}, confirm: true }]] as const) {
  for (const [label, reply, kept] of [["a 400", { status: 400, body: { message: "bad" } }, false], ["a 503", { status: 503, body: { message: "down" } }, true], ["a network error", "throw", true]] as const) {
    mockFetch([on("POST", `/order/cart/${CART}/checkout`, () => { if (reply === "throw") throw new TypeError("fetch failed"); return reply; }), ...vpsCart(), ...history([])]);
    const c = await client(billed); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
    const r = await c.call(tool, args as Record<string, unknown>); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
    assert(`${tool}: ${label} on the checkout POST ${kept ? "keeps" : "frees"} the claim, after exactly one POST`, r.isError && storeHas(CART) === kept && checkouts() === 1);
    await c.close(); // BESTPRACTICE_OK each case swaps the shared mock, so they run in order
  }
}

// Live catalog check (eco, DE): vRack addons also end in -<plan>, so they are not hardware.
{
  const raw = { method: "POST", path: `/order/cart/${KS}/checkout`, body: {}, confirm: true };
  mockFetch([
    on("GET", `/order/cart/${KS}`, { cartId: KS, items: [1, 2, 3, 4] }),
    on("GET", `/order/cart/${KS}/item/4`, { itemId: 4, productId: "eco", parentItemId: 1, settings: { planCode: "vrack-bandwidth-1000-upto-2000-24sk50-v1" }, configurations: [] }),
    ...ksCart("72H"),
    ...history([]),
  ]);
  const c = await client(billed);
  assert("a vRack addon ending in the plan code does not break the hardware match", !(await c.call("ovh_request", raw)).isError && checkouts() === 1);
  await c.close();
  assert(
    "a different vRack option alone does not make two servers different orders",
    sameOrder({ planCode: "24sk50-v1", config: {}, options: ["ram-64g-ecc-2400-24sk50-v1", "vrack-bandwidth-1000-upto-2000-24sk50-v1"] }, { planCode: "24sk50-v1", config: {}, options: ["ram-64g-ecc-2400-24sk50-v1", "vrack-bandwidth-2000-upto-4000-24sk50-v1"] }),
  );
}

// An unsent claim stops blocking the override after 15 minutes, once /me/order shows no such order.
{
  const reason = { duplicate_override_reason: "a second node on purpose, for the test" };
  const unsent = (minutes: number) => writeEntries([{ account: ACCOUNT, cartId: "stuck", created: Date.now() - minutes * 60e3, expires: Date.now() + 700 * HOUR, lines: [vpsLine] }]);
  mockFetch([...vpsCart(), ...history([])]);
  unsent(5);
  let c = await client(billed);
  let r = await c.call("vps_order", { ...order, ...reason });
  const at = new Date(Date.now() + 10 * 60e3).toISOString().slice(0, 15);
  assert("an unsent claim 5 min old refuses, naming when the override will work and /me/order", r.isError && r.text.includes(at) && r.text.includes("/me/order") && !/wait for it to finish/.test(r.text) && checkouts() === 0);
  await c.close();
  mockFetch([...vpsCart(), ...history([])]);
  unsent(20);
  c = await client(billed);
  r = await c.call("vps_order", { ...order, ...reason });
  assert("an unsent claim 20 min old passes the override once /me/order shows no such order", !r.isError && checkouts() === 1 && sent.some((q) => q.path === "/me/order"));
  await c.close();
  mockFetch([...vpsCart(), ...history([], true)]);
  unsent(20);
  c = await client(billed);
  r = await c.call("vps_order", { ...order, ...reason });
  assert("an unsent claim 20 min old still refuses when /me/order cannot be read", r.isError && r.text.includes("DUPLICATE GUARD") && r.text.includes("once /me/order can be read") && checkouts() === 0);
  await c.close();
  mockFetch([]);
  unsent(20);
  assert("the claim layer alone never passes an unsent twin, even with an override", (claimOrder(ACCOUNT, CART, [vpsLine], 24, "a second node on purpose") ?? "").includes("DUPLICATE GUARD"));
}

// Container restarts, a stuck lock's advice, several unsent twins, and a matching order with an override.
{
  const LOCK = `${ACCOUNT_STORE()}.lock`;
  const BOOT = Math.round((Date.now() - uptime() * 1000) / 60e3);
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
  let realStart: number | undefined;
  for (let i = 0; i < 30 && realStart === undefined; i++) {
    await new Promise((done) => setTimeout(done, 100)); // BESTPRACTICE_OK polls until the new process's start time is readable
    realStart = startOf(sleeper.pid!);
  }
  assert("the restart test's owner process has a readable start time", realStart !== undefined);
  mockFetch([]);
  writeFileSync(LOCK, JSON.stringify({ pid: sleeper.pid, host: hostname(), boot: BOOT, started: realStart! - HOUR, id: "killed-owner" }));
  assert("a container restart that reused the owner's pid (same boot, other start time) is taken over", claimOrder(ACCOUNT, CART, [vpsLine], 24) === undefined);
  mockFetch([]);
  writeFileSync(LOCK, JSON.stringify({ pid: sleeper.pid, host: hostname(), boot: BOOT, started: realStart, id: "live-owner" }));
  // Older than 10 minutes, so only the matching start time can keep it.
  utimesSync(LOCK, new Date(Date.now() - 11 * 60e3), new Date(Date.now() - 11 * 60e3));
  const held = claimOrder(ACCOUNT, CART, [vpsLine], 24) ?? "";
  assert("a live owner whose start time matches is kept", existsSync(LOCK) && readFileSync(LOCK, "utf8").includes("live-owner"));
  assert("a held lock's refusal names the lock file and how to clear it, not a retry", held.includes(LOCK) && /no ovh-mcp process is running/i.test(held) && !/retry in a minute/i.test(held));
  sleeper.kill();
}
{
  const reason = { duplicate_override_reason: "a second node on purpose, for the test" };
  const at = (minutesAgo: number) => Date.now() - minutesAgo * 60e3;
  mockFetch([...vpsCart(), ...history([])]);
  writeEntries([
    { account: ACCOUNT, cartId: "older", created: at(20), expires: Date.now() + 700 * HOUR, lines: [vpsLine] },
    { account: ACCOUNT, cartId: "younger", created: at(5), expires: Date.now() + 700 * HOUR, lines: [vpsLine] },
  ]);
  let c = await client(billed);
  let r = await c.call("vps_order", { ...order, ...reason });
  const when = new Date(at(5) + 15 * 60e3).toISOString().slice(0, 15);
  assert("with two unsent twins the old one is cleared and the young one is reported with its time", r.isError && r.text.includes("younger") && !r.text.includes("older") && r.text.includes(when) && checkouts() === 0);
  assert("the old twin was settled against /me/order in that call", sent.some((q) => q.path === "/me/order"));
  await c.close();
  mockFetch([...vpsCart(), ...history([])]);
  writeEntries([
    { account: ACCOUNT, cartId: "ten", created: at(10), expires: Date.now() + 700 * HOUR, lines: [vpsLine] },
    { account: ACCOUNT, cartId: "five", created: at(5), expires: Date.now() + 700 * HOUR, lines: [vpsLine] },
  ]);
  c = await client(billed);
  r = await c.call("vps_order", { ...order, ...reason });
  assert("of two young unsent twins the youngest is reported, since it decides when the override works", r.isError && r.text.includes("cart five") && r.text.includes(new Date(at(5) + 15 * 60e3).toISOString().slice(0, 15)));
  await c.close();
  mockFetch([...vpsCart(), ...history([vpsPast(0.3)])]);
  writeEntries([{ account: ACCOUNT, cartId: "earlier", created: at(20), expires: Date.now() + 700 * HOUR, lines: [vpsLine] }]);
  c = await client(billed);
  r = await c.call("vps_order", { ...order, ...reason });
  assert("an override passes an old unsent claim when /me/order shows the matching order went through", !r.isError && checkouts() === 1);
  await c.close();
}

// The start time. One source on both sides, any locale, and read once per lock seen.
{
  const own = JSON.parse(ownerToken()) as { started?: number };
  assert("the lock token's start time comes from the same reader the takeover uses", own.started === startOf(process.pid));
  const de = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `const { startOf } = await import("./src/order-guard.ts"); process.stdout.write(String(startOf(process.pid)));`], { encoding: "utf8", env: { ...process.env, LC_ALL: "de_DE.UTF-8", LANG: "de_DE.UTF-8" } });
  assert(`the start time reads under a German locale (${de.stdout.trim()})`, Number.isFinite(Number(de.stdout.trim())) && Number(de.stdout.trim()) > 0);
  if (process.platform !== "linux") {
    // A fake ps on PATH counts its calls and records the locale and zone it is run with.
    const bin = mkdtempSync(join(tmpdir(), "fake-ps-"));
    const log = join(bin, "calls");
    const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
    let began: number | undefined;
    for (let i = 0; i < 30 && began === undefined; i++) {
      await new Promise((done) => setTimeout(done, 100)); // BESTPRACTICE_OK polls until ps can see the new process
      began = startOf(sleeper.pid!);
    }
    assert("the waiting test's owner process has a readable start time", began !== undefined);
    const out = new Date(began!).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, "$1 $3 $2 $5 $4");
    writeFileSync(join(bin, "ps"), `#!/bin/sh\necho "$LC_ALL $TZ" >> "${log}"\necho "${out}"\n`, { mode: 0o755 });
    const keepPath = process.env.PATH;
    process.env.PATH = `${bin}:${keepPath}`;
    mockFetch([]);
    writeFileSync(`${ACCOUNT_STORE()}.lock`, JSON.stringify({ pid: sleeper.pid, host: hostname(), boot: Math.round((Date.now() - uptime() * 1000) / 60e3), started: began, id: "waited-on" }));
    writeFileSync(log, "");
    const r = claimOrder(ACCOUNT, CART, [vpsLine], 24);
    const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    process.env.PATH = keepPath;
    sleeper.kill();
    assert(`a 5 s wait on one live lock runs ps once, not every 20 ms (${calls.length} calls)`, typeof r === "string" && calls.length === 1);
    assert("ps runs with LC_ALL=C and TZ=UTC", calls.every((l) => l === "C UTC"));
  }
}

done("order-guard");
