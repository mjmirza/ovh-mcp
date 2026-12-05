// Duplicate-order and stock guard. No network: every refusal is proven by the checkout POST that never left.
import { sameOrder, type OrderShape } from "../src/order-guard.js";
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
const DCS = ["DE", "de", "gra", "GRA", "fra", undefined];
const LABELS = ["vps_os", "dedicated_os", "region"];
const VALUES = ["Ubuntu 24.04", "none_64.en", "europe", "Debian 12"];
const gen = (): OrderShape => {
  const config: Record<string, string> = {};
  for (const l of LABELS) if (rnd(2)) config[l] = pick(VALUES);
  const location = pick(DCS);
  return { planCode: pick(PLANS), ...(location ? { location } : {}), config };
};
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
prop("two known, different locations are never the same order", (a, b) => !a.location || !b.location || a.location.toLowerCase() === b.location.toLowerCase() || !sameOrder(a, b));
prop("a shared label with a different value is never the same order", (a, b) => !Object.keys(a.config).some((k) => k in b.config && a.config[k] !== b.config[k]) || !sameOrder(a, b));
prop("plan and location alone decide when no label is shared", (a, b) => {
  const shared = Object.keys(a.config).some((k) => k in b.config);
  const loc = !a.location || !b.location || a.location.toLowerCase() === b.location.toLowerCase();
  return shared || sameOrder(a, b) === (a.planCode.toLowerCase() === b.planCode.toLowerCase() && loc);
});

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
    on("GET", "/me/order", (r) => (fail ? { status: 500, body: { message: "boom" } } : past.filter((o) => Date.now() - o.hoursAgo * HOUR >= fromOf(r.url)).map((o) => o.id))),
    on("GET", /^\/me\/order\/\d+\/details$/, [1, 2]),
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
  assert("the same cart twice is refused, nothing new ordered", again.isError && again.text.includes("already checked out") && again.text.includes("Nothing was ordered") && checkouts() === 1);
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

done("order-guard");
