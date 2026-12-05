// Calls every registered tool with every value of each enum argument against a mocked OVHcloud, with
// billed writes allowed and confirmed, so validate:schema sees every request shape the tools can build.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, cfgWith, client, done, mockFetch, on, sent } from "./helpers.js";

type Schema = { type?: string; enum?: unknown[]; items?: Schema; properties?: Record<string, Schema>; required?: string[]; minimum?: number };
type ToolInfo = { name: string; inputSchema?: Schema };

const UUID = "0000000a-0000-4000-8000-000000000000";
const CART = "0000000c-0000-4000-8000-000000000000";
// Values of the shape OVHcloud expects for each argument name ovh-mcp uses.
const BY_NAME: Record<string, unknown> = {
  service_name: "vps-ab12cd34.vps.ovh.net", project: "0123456789abcdef0123456789abcdef", instance_id: UUID, cluster_id: UUID, kube_id: UUID,
  id: UUID, volume_id: UUID, ip: "192.0.2.10", ip_block: "192.0.2.0/24", block: "192.0.2.0/24", zone: "example.com", domain: "example.com",
  region: "GRA11", flavor_id: UUID, image_id: UUID, ssh_key_id: "a1b2c3", plan_code: "vps-2025-model1", cart_id: CART,
  subsidiary: "DE", subsidiaries: ["DE", "CA", "US"], datacenter: "DE", os: "Ubuntu 24.04", name: "web-1", description: "ovh-mcp test",
  reverse: "host.example.com.", from: "2026-10-01", to: "2026-11-30", snapshot_name: "pre", target: "192.0.2.20", subdomain: "www",
  sub_domain: "www", subDomain: "www", field_type: "A", duration: "P1M", path: "/vps", public_ssh_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOvhmcp test",
  user_data: "#cloud-config", expected_total: 1, extra_options: [], addons: {}, duplicate_override_reason: undefined,
};
// Where one argument name means different things in different tools.
const PER_TOOL: Record<string, Record<string, unknown>> = {
  ovh_request: { query: {}, body: { description: "ovh-mcp test" } },
  api_lookup: { query: "vps", section: "/vps" },
  ip_list: { type: "failover" },
  vps_catalog: { plan_code: undefined },
  dns_apply: { plan_id: undefined },
  termination_preview: { service_name: "vps-ab12cd34.vps.ovh.net" },
  infra_map: { workspace: undefined }, infra_audit: { workspace: undefined }, spend_history: { workspace: undefined },
};
const SVC = "vps-ab12cd34.vps.ovh.net";
const RAW_ROUTE: Record<string, Record<string, unknown>> = {
  "v1 GET": { path: "/vps", body: undefined }, "v2 GET": { path: "/location", body: undefined },
  "v1 POST": { path: `/vps/${SVC}/reboot`, body: undefined }, "v1 PUT": { path: `/vps/${SVC}`, body: { displayName: "web-1" } },
  "v1 DELETE": { path: `/vps/${SVC}/snapshot`, body: undefined },
};
// Refusals the tools are meant to give with these inputs. Anything else that errors fails the suite.
// vps_order runs once per argument set on one cart, so every call after the first is a reused cart.
const EXPECTED_ERRORS: Array<[string, RegExp]> = [["vps_order", /^DUPLICATE GUARD\. Cart \S+ was already claimed for checkout/]];

function valueFor(name: string, s: Schema = {}): unknown {
  if (name === "confirm") return true;
  if (s.enum?.length) return s.enum[0];
  if (Object.hasOwn(BY_NAME, name)) return BY_NAME[name];
  if (s.type === "boolean") return false;
  if (s.type === "integer" || s.type === "number") return Math.max(1, s.minimum ?? 1);
  if (s.type === "array") return [valueFor(name.replace(/s$/, ""), s.items ?? {})];
  if (s.type === "object") return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, valueFor(k, v)]));
  return "x";
}

/** Paths to every enum in an argument schema, through object properties and array items. */
function enumPaths(s: Schema, at: Array<string | number>): Array<[Array<string | number>, unknown[]]> {
  if (s.enum?.length) return [[at, s.enum]];
  if (s.type === "array" && s.items) return enumPaths(s.items, [...at, 0]);
  return Object.entries(s.properties ?? {}).flatMap(([k, v]) => enumPaths(v, [...at, k]));
}

/** A deep copy of args with one value replaced at path. */
function setAt(args: Record<string, unknown>, path: Array<string | number>, value: unknown): Record<string, unknown> {
  const copy = structuredClone(args);
  let node: Record<string | number, unknown> = copy;
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>;
  node[path[path.length - 1]] = value;
  return copy;
}

/** All arguments, only the required ones, and one call per extra value of every enum, nested ones included. */
function argSets(tool: string, schema: Schema): Array<Record<string, unknown>> {
  const props = schema.properties ?? {};
  const over = PER_TOOL[tool] ?? {};
  const pick = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, Object.hasOwn(over, k) ? over[k] : valueFor(k, props[k])]).filter(([, v]) => v !== undefined));
  const base = pick(Object.keys(props));
  const required = pick(Object.keys(props).filter((k) => (schema.required ?? []).includes(k) || k === "confirm" || (Object.hasOwn(over, k) && over[k] !== undefined)));
  const sets = [base, required];
  // Every extra enum value at any depth, for example records[].fieldType, gets its own call.
  for (const [path, values] of enumPaths({ type: "object", properties: props }, [])) for (const e of values.slice(1)) sets.push(setAt(base, path, e));
  // ovh_request passes method and path through as given, so each method gets a route that takes it.
  const raw = (s: Record<string, unknown>) => (tool === "ovh_request" ? { ...s, ...RAW_ROUTE[`${s.api ?? "v1"} ${s.method ?? "GET"}`] } : s);
  // The local map server is not an OVHcloud request and would keep this process alive.
  return sets.map(raw).map((s) => ("serve" in props ? { ...s, serve: false } : s));
}

// List routes answer one id of the type their item route expects, so the item calls behind them run too.
const ALL_RIGHTS = { rules: ["GET", "POST", "PUT", "DELETE"].map((method) => ({ method, path: "/*" })) };
const LIST_IDS: Array<[RegExp, unknown]> = [
  [/^\/vps$/, ["vps-ab12cd34.vps.ovh.net"]], [/\/disks$/, [1]], [/\/images\/available$/, [UUID]], [/^\/me\/sshKey$/, ["key1"]],
  [/^\/cloud\/project$/, ["0123456789abcdef0123456789abcdef"]], [/^\/auth\/currentCredential$/, ALL_RIGHTS],
  [/^\/order\/cart\/[^/]+$/, { cartId: CART, description: "ovh-mcp quote", items: [7] }],
  [/^\/order\/cart\/[^/]+\/item\/7$/, { itemId: 7, productId: "vps", settings: { planCode: "vps-2025-model1" }, configurations: [1] }],
  [/^\/order\/cart\/[^/]+\/item\/7\/configuration\/1$/, { id: 1, label: "vps_datacenter", value: "DE" }],
  [/^\/me$/, { nichandle: "ab12345-ovh", ovhSubsidiary: "DE" }],
  [/^\/vps\/order\/rule\/datacenter$/, { datacenters: [{ datacenter: "DE", status: "available" }] }],
  [/^\/order\/cart\/[^/]+\/checkout$/, { prices: { withTax: { value: 1, currencyCode: "EUR" }, withoutTax: { value: 0.84, currencyCode: "EUR" }, tax: { value: 0.16 } } }],
  [/^\/$/, { apis: [] }], [/^\/[A-Za-z/]+\.json$/, { apis: [], models: {} }],
];
const LIST_PATH = /\/(project|instance|kube|nodepool|service|volume|network|private|public|floatingip|loadbalancer|storage|policy|resource|resourceGroup|record|server|ip|vrack|domain|zone|bill|order|services|sshkey|cart|flavor|image|region|snapshot|quota|requiredConfiguration|options|reverse|upgrade\/vps\/[^/]+)$/;
const routes = [
  on("GET", /.*/, (r) => LIST_IDS.find(([re]) => re.test(r.path))?.[1] ?? (LIST_PATH.test(r.path) ? [] : {})),
  on("POST", /^\/order\/cart$/, { cartId: CART }),
  on("POST", /^\/order\/cart\/[^/]+\/vps$/, { itemId: 7 }),
  on("POST", /.*/, {}),
  on("PUT", /.*/, {}),
  on("DELETE", /.*/, null),
];
mockFetch(routes);

// A fresh home, so no saved account or workspace on this machine changes what the tools do.
const env = { OVH_MCP_ALLOW_BILLED: "1", OVH_MCP_HOME: mkdtempSync(join(tmpdir(), "ovh-every-")) };
// The map, audit and spend tools read the process environment, so the fresh home is set there too.
process.env.OVH_MCP_HOME = env.OVH_MCP_HOME;
const c = await client(cfgWith(env), env);
const tools = (await c.tools()) as unknown as ToolInfo[];
let calls = 0;
const hung: string[] = [];
const errored: string[] = [];
for (const t of tools) {
  for (const args of argSets(t.name, t.inputSchema ?? {})) {
    // A call that never settles fails the suite by name instead of hanging it.
    const timer = new Promise<"timeout">((ok) => setTimeout(() => ok("timeout"), 15000).unref());
    const r = await Promise.race([c.call(t.name, args), timer]); // BESTPRACTICE_OK: calls share one mocked fetch and the recorded request log, so they run in order
    if (r === "timeout") hung.push(`${t.name} ${JSON.stringify(args)}`);
    else if (r.isError && !EXPECTED_ERRORS.some(([n, re]) => n === t.name && re.test(r.text))) errored.push(`${t.name} ${JSON.stringify(args)} -> ${r.text.replace(/\s+/g, " ").slice(0, 200)}`);
    calls++;
  }
}
const writes = sent.filter((r) => r.method !== "GET").length;
const broken = sent.filter((r) => /\/(NaN|undefined|null)(\/|$)/.test(r.path)).map((r) => `${r.method} ${r.path}`);
assert(`no request path carries NaN, undefined or null${broken.length ? ": " + broken.join(", ") : ""}`, broken.length === 0);
assert(`called all ${tools.length} tools (${calls} calls)`, calls >= tools.length);
assert(`no call hung${hung.length ? ": " + hung.join(" | ") : ""}`, hung.length === 0);
assert(`no unexpected tool error${errored.length ? ":\n  " + errored.join("\n  ") : ""}`, errored.length === 0);
assert(`the calls built requests (${sent.length}, of which ${writes} writes)`, sent.length > 0 && writes > 0);
const methodsOn = (re: RegExp) => new Set(sent.filter((r) => re.test(r.path)).map((r) => r.method));
assert("ip_reverse reached GET, POST and DELETE", ["GET", "POST", "DELETE"].every((m) => methodsOn(/^\/ip\/[^/]+\/reverse/).has(m)));
assert("vps_order ran the guard's cart, stock and order-history reads", sent.some((r) => r.method === "GET" && /\/item\/7\/configuration\/1$/.test(r.path)) && sent.some((r) => r.method === "GET" && r.path === "/me/order") && sent.some((r) => r.method === "GET" && r.path === "/vps/order/rule/datacenter" && new URL(r.url).searchParams.get("planCode") === "vps-2025-model1"));
assert("vps_quote built the whole cart, and vps_order reached checkout", methodsOn(/\/item\/7\/configuration$/).has("POST") && methodsOn(/\/checkout$/).has("POST"));
assert("cloud_delete_instance sent its DELETE", methodsOn(/\/instance\/[^/]+$/).has("DELETE"));
const dnsTypes = new Set(sent.filter((r) => r.method === "POST" && /\/domain\/zone\/[^/]+\/record$/.test(r.path)).map((r) => JSON.parse(r.body).fieldType));
assert(`dns_apply created records of every field type (${dnsTypes.size})`, dnsTypes.size >= 20);

const before = sent.length;
const badType = await c.call("ip_list", { type: "x" });
assert("ip_list refuses a type OVHcloud does not accept, names the valid ones, and sends nothing", badType.isError && badType.text.includes("failover") && sent.length === before);
await c.call("vps_price_compare", { subsidiaries: ["CA", "US", "DE"] });
const hostOf = (sub: string) => sent.find((r) => r.path === "/order/catalog/public/vps" && r.url.includes(`ovhSubsidiary=${sub}`))?.url.split("/1.0/")[0];
assert("vps_price_compare asks each subsidiary's own API", hostOf("CA") === "https://ca.api.ovh.com" && hostOf("US") === "https://api.us.ovhcloud.com" && hostOf("DE") === "https://eu.api.ovh.com");

// A cart reply whose item id is null, empty or false must stop the quote, never become item 0.
for (const bad of [null, "", false]) {
  mockFetch([on("POST", /^\/order\/cart$/, { cartId: CART }), on("POST", /\/vps$/, { itemId: bad }), ...routes]);
  const q = await c.call("vps_quote", { plan_code: "vps-2025-model1", datacenter: "DE", os: "Ubuntu 24.04" }); // BESTPRACTICE_OK: each case swaps the shared mock, so they run in order
  assert(`vps_quote stops on itemId ${JSON.stringify(bad)} and names why`, q.isError && q.text.includes("missing cart item id") && !sent.some((r) => /\/item\//.test(r.path)));
}
await c.close();
done("every-tool");
