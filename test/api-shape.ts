// Hallucination check. Drives every write tool against a mocked API, captures the bodies it
// really sends, and compares their fields with the official OVH schema (extracted 2026-11-29).
import { assert, cfgWith, client, done, mockFetch, on, orderGuardReads, sent } from "./helpers.js";

/** Official request-body fields per path pattern, from eu.api.ovh.com/1.0/{order,cloud,vps}.json. */
const OFFICIAL: Array<{ path: RegExp; label: string; fields: string[]; required: string[] }> = [
  { path: /^\/order\/cart$/, label: "order.cart.Creation", fields: ["description", "expire", "ovhSubsidiary"], required: ["description", "expire", "ovhSubsidiary"] },
  { path: /^\/order\/cart\/[^/]+\/vps$/, label: "order.cart.GenericProductCreation", fields: ["duration", "planCode", "pricingMode", "quantity"], required: ["duration", "planCode", "pricingMode", "quantity"] },
  { path: /^\/order\/cart\/[^/]+\/item\/\d+\/configuration$/, label: "order.cart.ItemConfigurationCreation", fields: ["label", "value"], required: ["label", "value"] },
  { path: /^\/order\/cart\/[^/]+\/vps\/options$/, label: "order.cart.GenericOptionCreation", fields: ["duration", "itemId", "planCode", "pricingMode", "quantity"], required: ["duration", "itemId", "planCode", "pricingMode", "quantity"] },
  { path: /^\/order\/cart\/[^/]+\/checkout$/, label: "order.cart.Checkout", fields: ["autoPayWithPreferredPaymentMethod", "waiveRetractationPeriod"], required: ["autoPayWithPreferredPaymentMethod", "waiveRetractationPeriod"] },
  { path: /^\/order\/upgrade\/vps\/[^/]+\/[^/]+$/, label: "upgrade POST body params", fields: ["autoPayWithPreferredPaymentMethod", "quantity"], required: ["quantity"] },
  { path: /^\/cloud\/project\/[^/]+\/instance$/, label: "cloud.ProjectInstanceCreation", fields: ["autobackup", "availabilityZone", "flavorId", "groupId", "imageId", "monthlyBilling", "name", "networks", "region", "sshKeyId", "userData", "volumeId"], required: ["flavorId", "name", "region"] },
  { path: /^\/vps\/[^/]+\/rebuild$/, label: "vps.rebuild.post", fields: ["doNotSendPassword", "imageId", "installRTM", "postInstallScript", "publicSshKey", "sshKey"], required: ["imageId"] },
  { path: /^\/vps\/[^/]+\/createSnapshot$/, label: "vps.createSnapshot.post", fields: ["description"], required: ["description"] },
];

const CART = "a19d3db3-0643-4dfa-b188-d079a558b07b";
mockFetch([
  on("GET", "/vps/order/rule/datacenter", { datacenters: [{ datacenter: "DE", status: "available" }] }),
  on("POST", "/order/cart", { cartId: CART }),
  on("POST", `/order/cart/${CART}/assign`, null),
  on("POST", `/order/cart/${CART}/vps`, { itemId: 7 }),
  on("GET", `/order/cart/${CART}/item/7/requiredConfiguration`, [{ label: "vps_datacenter", allowedValues: ["DE", "GRA"] }, { label: "vps_os", allowedValues: ["Ubuntu 24.04"] }]),
  on("POST", `/order/cart/${CART}/item/7/configuration`, { id: 1 }),
  on("GET", `/order/cart/${CART}/vps/options`, [
    { family: "automatedBackup", planCode: "bk-7", mandatory: true, prices: [{ duration: "P1M", pricingMode: "default", price: { value: 4.9 } }] },
    { family: "automatedBackup", planCode: "bk-1", mandatory: true, prices: [{ duration: "P1M", pricingMode: "default", price: { value: 1 } }] },
    { family: "os", planCode: "option-windows", mandatory: true, prices: [{ duration: "P1M", pricingMode: "default", price: { value: 28 } }] },
    { family: "os", planCode: "option-linux", mandatory: true, prices: [{ duration: "P1M", pricingMode: "default", price: { value: 0 } }] },
    { family: "storage", planCode: "storage-local", mandatory: true, prices: [{ duration: "P1M", pricingMode: "default", price: { value: 0 } }] },
    { family: "storage", planCode: "storage-remote", mandatory: true, prices: [{ duration: "P1M", pricingMode: "default", price: { value: 0 } }] },
    { family: "snapshot", planCode: "snap", mandatory: false, prices: [{ duration: "P1M", pricingMode: "default", price: { value: 1.4 } }] },
  ]),
  on("POST", `/order/cart/${CART}/vps/options`, { itemId: 8 }),
  on("GET", `/order/cart/${CART}/checkout`, { prices: { withTax: { value: 27.95, currencyCode: "EUR" }, withoutTax: { value: 23.49 } }, details: [{ description: "VPS", detailType: "DURATION", totalPrice: { value: 23.49 } }, { description: "Backup", detailType: "DURATION", totalPrice: { value: 1 } }, { description: "Gift", detailType: "GIFT", totalPrice: { value: -1 } }] }),
  on("GET", `/order/cart/${CART}`, { cartId: CART, description: "ovh-mcp quote", items: [7] }),
  ...orderGuardReads(CART),
  on("POST", `/order/cart/${CART}/checkout`, { orderId: 1 }),
  on("POST", /^\/order\/upgrade\/vps\//, { order: { orderId: 2 } }),
  on("POST", "/cloud/project/p/instance", { id: "i" }),
  on("POST", /^\/vps\/[^/]+\/(rebuild|createSnapshot)$/, { id: 3 }),
]);
const c = await client(cfgWith({ OVH_MCP_ALLOW_BILLED: "1", OVH_MCP_SUBSIDIARY: "DE" }));
const quote = await c.call("vps_quote", { plan_code: "vps-2027-model4", datacenter: "DE", os: "Ubuntu 24.04", extra_options: ["snap"] });
await c.call("vps_order", { cart_id: CART, expected_total: 27.95, confirm: true });
await c.call("vps_upgrade", { service_name: "vps-1.vps.ovh.net", plan_code: "vps-2027-model4", confirm: true });
await c.call("cloud_create_instance", { project: "p", name: "web", flavor_id: "f", image_id: "i", region: "GRA11", ssh_key_id: "k", user_data: "#cloud-config", monthly_billing: true, confirm: true });
await c.call("vps_rebuild", { service_name: "vps-1.vps.ovh.net", image_id: "img", public_ssh_key: "ssh-ed25519 AAAA", do_not_send_password: true, confirm: true });
await c.call("vps_snapshot", { service_name: "vps-1.vps.ovh.net", action: "create", description: "before" });
await c.close();

const posts = sent.filter((s) => s.method === "POST" && s.body);
for (const spec of OFFICIAL) {
  const hits = posts.filter((s) => spec.path.test(s.path));
  assert(`${spec.label}: the tools sent at least one body`, hits.length > 0);
  for (const h of hits) {
    const keys = Object.keys(JSON.parse(h.body) as object);
    const extra = keys.filter((k) => !spec.fields.includes(k));
    const missing = spec.required.filter((k) => !keys.includes(k));
    assert(`${spec.label}: every field sent exists in the schema${extra.length ? ` (extra: ${extra})` : ""}`, extra.length === 0);
    assert(`${spec.label}: every required field is sent${missing.length ? ` (missing: ${missing})` : ""}`, missing.length === 0);
  }
}

// The quote picks one addon per mandatory family: the OS family follows the OS, else the cheapest.
const q = JSON.parse(quote.text) as { addons: Array<{ family: string; planCode: string }>; recurringWithoutTax: number; price: { withTax: number } };
const chosen = Object.fromEntries(q.addons.map((a) => [a.family, a.planCode]));
assert("quote: the cheapest backup is chosen", chosen.automatedBackup === "bk-1");
assert("quote: Linux OS picks the linux addon", chosen.os === "option-linux");
assert("quote: a price tie keeps the catalog order", chosen.storage === "storage-local");
assert("quote: the requested extra is added", chosen.snapshot === "snap");
assert("quote: one option POST per chosen addon", posts.filter((s) => /\/vps\/options$/.test(s.path)).length === 4);
assert("quote: recurring excludes the first-period gift", q.recurringWithoutTax === 24.49 && q.price.withTax === 27.95);
assert("quote: the cart is tagged so vps_order can trust it", JSON.parse(posts.find((s) => s.path === "/order/cart")!.body).description === "ovh-mcp quote");

// A datacenter or OS outside the allowed values is refused before configuring the cart.
{
  mockFetch([on("POST", "/order/cart", { cartId: CART }), on("POST", /assign$/, null), on("POST", /\/vps$/, { itemId: 7 }), on("GET", /requiredConfiguration$/, [{ label: "vps_datacenter", allowedValues: ["DE"] }])]);
  const d = await client(cfgWith({ OVH_MCP_SUBSIDIARY: "DE" }));
  const r = await d.call("vps_quote", { plan_code: "vps-2027-model4", datacenter: "MARS", os: "Ubuntu 24.04" });
  assert("quote: an unknown datacenter is refused with the allowed list", r.isError && r.text.includes("MARS is not one of DE") && !sent.some((s) => /configuration$/.test(s.path) && s.method === "POST"));
  await d.close();
}

done("api-shape");
