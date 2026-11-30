// Calls every registered tool with every value of each enum argument against a mocked OVHcloud, with
// billed writes allowed and confirmed, so validate:schema sees every request shape the tools can build.
import { assert, cfgWith, client, done, mockFetch, on, sent } from "./helpers.js";

type Schema = { type?: string; enum?: unknown[]; items?: Schema; properties?: Record<string, Schema>; required?: string[]; minimum?: number };
type ToolInfo = { name: string; inputSchema?: Schema };

const UUID = "0000000a-0000-4000-8000-000000000000";
// Values of the shape OVHcloud expects for each argument name ovh-mcp uses.
const BY_NAME: Record<string, unknown> = {
  service_name: "vps-ab12cd34.vps.ovh.net", project: "0123456789abcdef0123456789abcdef", instance_id: UUID, cluster_id: UUID,
  id: UUID, volume_id: UUID, ip: "192.0.2.10", block: "192.0.2.0/24", zone: "example.com", domain: "example.com",
  region: "GRA11", flavor_id: UUID, image_id: UUID, ssh_key_id: "a1b2c3", plan_code: "vps-2025-model1", cart_id: UUID,
  subsidiary: "DE", datacenter: "DE", os: "Ubuntu 24.04", name: "web-1", description: "ovh-mcp test", reverse: "host.example.com.",
  from: "2026-10-01", to: "2026-11-30", snapshot_name: "pre", target: "192.0.2.20", subdomain: "www", path: "/vps", query: "vps",
  public_ssh_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOvhmcp test", user_data: "#cloud-config", workspace: "default",
};

function valueFor(name: string, s: Schema): unknown {
  if (name === "confirm") return true;
  if (s.enum?.length) return s.enum[0];
  if (Object.hasOwn(BY_NAME, name)) return BY_NAME[name];
  if (s.type === "boolean") return false;
  if (s.type === "integer" || s.type === "number") return Math.max(1, s.minimum ?? 1);
  if (s.type === "array") return [valueFor(name.replace(/s$/, ""), s.items ?? {})];
  if (s.type === "object") return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, valueFor(k, v)]));
  return "x";
}

/** All arguments, only the required ones, and one call per extra value of each enum argument. */
function argSets(schema: Schema): Array<Record<string, unknown>> {
  const props = schema.properties ?? {};
  const base = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, valueFor(k, v)]));
  const required = Object.fromEntries(Object.entries(props).filter(([k]) => (schema.required ?? []).includes(k) || k === "confirm").map(([k, v]) => [k, valueFor(k, v)]));
  const sets = [base, required];
  for (const [k, v] of Object.entries(props)) for (const e of (v.enum ?? []).slice(1)) sets.push({ ...base, [k]: e });
  // The local map server is not an OVHcloud request and would keep this process alive.
  return sets.map((s) => ("serve" in props ? { ...s, serve: false } : s));
}

// A list path gets one id of the type its item path expects, so the item calls behind it run too.
const LIST_IDS: Array<[RegExp, unknown[]]> = [
  [/^\/vps$/, ["vps-ab12cd34.vps.ovh.net"]], [/\/disks$/, [1]], [/\/images\/available$/, [UUID]], [/^\/me\/sshKey$/, ["key1"]],
  [/^\/cloud\/project$/, ["0123456789abcdef0123456789abcdef"]],
];
// Other GETs return an empty list for collection paths and an empty object for item paths; writes return an empty object.
mockFetch([
  on("GET", /.*/, (r) => LIST_IDS.find(([re]) => re.test(r.path))?.[1] ?? (/\/(project|instance|kube|service|volume|network|loadbalancing|storage|policy|resource|resourceGroup|record|server|ip|vrack|domain|zone|bill|order|services|sshkey|cart|flavor|image|region|snapshot|quota)$/.test(r.path) ? [] : {})),
  on("POST", /.*/, {}),
  on("PUT", /.*/, {}),
  on("DELETE", /.*/, null),
]);

const env = { OVH_MCP_ALLOW_BILLED: "1" };
const c = await client(cfgWith(env), env);
const tools = (await c.tools()) as unknown as ToolInfo[];
let calls = 0;
const hung: string[] = [];
for (const t of tools) {
  for (const args of argSets(t.inputSchema ?? {})) {
    // A call that never settles fails the suite by name instead of hanging it.
    const timer = new Promise<"timeout">((ok) => setTimeout(() => ok("timeout"), 15000).unref());
    const r = await Promise.race([c.call(t.name, args), timer]); // BESTPRACTICE_OK: calls share one mocked fetch and the recorded request log, so they run in order
    if (r === "timeout") hung.push(`${t.name} ${JSON.stringify(args)}`);
    calls++;
  }
}
const writes = sent.filter((r) => r.method !== "GET").length;
const broken = sent.filter((r) => /\/(NaN|undefined|null)(\/|$)/.test(r.path)).map((r) => `${r.method} ${r.path}`);
assert(`no request path carries NaN, undefined or null${broken.length ? ": " + broken.join(", ") : ""}`, broken.length === 0);
const before = sent.length;
const badType = await c.call("ip_list", { type: "x" });
assert("ip_list refuses a type OVHcloud does not accept, and sends nothing", badType.isError && sent.length === before);
await c.call("vps_price_compare", { subsidiaries: ["CA", "US", "DE"] });
const hostOf = (sub: string) => sent.find((r) => r.path === "/order/catalog/public/vps" && r.url.includes(`ovhSubsidiary=${sub}`))?.url.split("/1.0/")[0];
assert("vps_price_compare asks each subsidiary's own API", hostOf("CA") === "https://ca.api.ovh.com" && hostOf("US") === "https://api.us.ovhcloud.com" && hostOf("DE") === "https://eu.api.ovh.com");
assert(`called all ${tools.length} tools (${calls} calls)`, calls >= tools.length);
assert(`no call hung${hung.length ? ": " + hung.join(" | ") : ""}`, hung.length === 0);
assert(`the calls built requests (${sent.length}, of which ${writes} writes)`, sent.length > 0 && writes > 0);
await c.close();
done("every-tool");
