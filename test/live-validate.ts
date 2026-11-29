// Live validation. Drives the BUILT server over stdio against the real OVHcloud API with the
// credentials in ~/.ovh.conf. Reads, guards and one VPS quote only: it never orders anything.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const entry = resolve(here, "..", "dist", "index.js");
const NOPE = "ovhmcp-no-such-resource";

type Result = { content?: Array<{ type: string; text?: string }>; isError?: boolean };
const rows: Array<{ name: string; pass: boolean; detail: string }> = [];
const textOf = (r: Result) => (r.content ?? []).map((c) => c.text ?? "").join("\n");
function record(name: string, pass: boolean, detail = ""): void {
  rows.push({ name, pass, detail });
  process.stdout.write(`${pass ? "OK  " : "FAIL"}  ${name}${detail ? "  -> " + detail.replace(/\s+/g, " ").slice(0, 220) : ""}\n`);
}

// The child gets no billed opt-in, so a billed call can never go through even by mistake.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("OVH_MCP_"))) as Record<string, string>;
const client = new Client({ name: "live-validate", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env }));
const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as Result;

async function read(name: string, args: Record<string, unknown> = {}, check?: (t: string) => boolean): Promise<string> {
  const r = await call(name, args);
  const t = textOf(r);
  record(`read ${name} ${Object.keys(args).length ? JSON.stringify(args) : ""}`.trim(), !r.isError && (check ? check(t) : true), t);
  return t;
}

/** A tool pointed at a resource that does not exist must fail cleanly with the OVH API 404 and a query id. */
async function missing(name: string, args: Record<string, unknown>): Promise<void> {
  const r = await call(name, args);
  const t = textOf(r);
  const clean = !!r.isError && /HTTP 404|HTTP 400/.test(t) && /query id/.test(t);
  record(`error path ${name} (no such resource)`, clean, t);
}

await read("ovh_account", {}, (t) => t.includes("nichandle") && t.includes("credential"));
await read("vps_list", {}, (t) => t.includes('"total"'));
await read("vps_catalog", { subsidiary: "DE" }, (t) => t.includes("vps-2027-model4"));
await read("vps_catalog", { subsidiary: "DE", plan_code: "vps-2027-model4" }, (t) => t.includes('"noCommitment":23.49') && t.includes("Ubuntu 24.04"));
await read("vps_datacenters", { plan_code: "vps-2027-model4", subsidiary: "DE" }, (t) => t.includes('"datacenter":"DE"'));
await read("dedicated_servers");
await read("cloud_projects");
await read("cloud_flavors", { subsidiary: "DE", name_prefix: "b3" }, (t) => t.includes('"flavor":"b3-8"') && t.includes('"hourly":0.0512'));
await read("ssh_keys");
await read("ip_list");
await read("vrack_list");
await read("domains");
await read("domains", { kind: "zones" });
for (const kind of ["orders", "bills", "services"]) await read("billing", { kind });

// The extended surface, read only.
await read("cost_forecast", {}, (t) => t.includes('"currency"'));
await read("cost_anomalies", { months: 13 }, (t) => t.includes('"scannedMonths"'));
await read("renewals", { days: 60 }, (t) => t.includes('"windowDays":60'));
await read("vps_price_compare", { plan_code: "vps-2027-model4", subsidiaries: ["DE", "FR"] }, (t) => t.includes('"subsidiary":"DE"') && t.includes('"subsidiary":"FR"'));
await read("vps_stock_watch", { subsidiary: "DE" }, (t) => t.includes("vps-2027-model4"));
await read("backups_overview", {}, (t) => t.includes('"checked"'));
await read("iam", { kind: "policies", limit: 5 }, (t) => t.includes('"total"'));
await read("tool_search", { query: "kubernetes cluster" }, (t) => t.includes("cloud_kube"));
await read("api_lookup", { section: "/ip", query: "reverse post" }, (t) => t.includes("ipReverse: ip"));
const projectsText = textOf(await call("cloud_projects"));
const firstProject = /"project_id":"([0-9a-f]{32})"/.exec(projectsText)?.[1];
if (firstProject) {
  for (const t of ["cloud_kube", "cloud_databases", "cloud_volumes", "cloud_networks", "cloud_loadbalancers", "cloud_storage", "cloud_quota"]) await read(t, { project: firstProject });
} else record("cloud project reads skipped, the account has no Public Cloud project", true);
await missing("cloud_kube", { project: NOPE });
await missing("cloud_quota", { project: NOPE });
await missing("dns_plan", { zone: "example.invalid", records: [{ fieldType: "A", subDomain: "www", target: "192.0.2.1" }] });
{
  const r = await call("cloud_snapshot", { project: NOPE, kind: "volume", id: "v", snapshot_name: "x", confirm: true });
  record("guard: cloud_snapshot is blocked with billed operations off", !!r.isError && textOf(r).includes("OVH_MCP_ALLOW_BILLED"), textOf(r));
}
// GET /vps/datacenter answered HTTP 500 for every client on 2026-11-29, so a stable list is used.
await read("ovh_request", { path: "/order/cart" }, (t) => t.includes('"count"'));
await read("ovh_request", { api: "v2", path: "/location" }, (t) => t.includes('"count"'));

await missing("vps_get", { service_name: NOPE });
await missing("vps_images", { service_name: NOPE });
await missing("vps_upgrade_quote", { service_name: NOPE });
await missing("cloud_instances", { project: NOPE });
await missing("cloud_regions", { project: NOPE });
await missing("cloud_images", { project: NOPE });
await missing("cloud_flavors", { project: NOPE, subsidiary: "DE" });
await missing("ssh_keys", { project: NOPE });
await missing("dns_records", { zone: "example.invalid" });
await missing("dedicated_servers", { service_name: NOPE });
await missing("ovh_request", { path: `/vps/${NOPE}` });

// vps_backup_info treats every sub-request as optional, so a missing VPS reads as nothing ordered.
{
  const r = await call("vps_backup_info", { service_name: NOPE });
  record("read vps_backup_info (missing VPS reads as nothing ordered)", !r.isError && textOf(r).includes("not ordered"), textOf(r));
}
{
  const r = await call("termination_preview", { kind: "vps", service_name: NOPE });
  record("read termination_preview vps", !r.isError && textOf(r).includes("rights"), textOf(r));
}

// Guards against the live server. None of these may send a write.
{
  const r = await call("vps_power", { service_name: NOPE, action: "reboot" });
  record("guard: reboot without confirm is refused", !!r.isError && textOf(r).includes("DESTRUCTIVE GUARD"), textOf(r));
  const c = await call("cloud_create_instance", { project: NOPE, name: "x", flavor_id: "f", image_id: "i", region: "GRA11", confirm: true });
  record("guard: instance create refused while billed is off", !!c.isError && textOf(c).includes("Billed operations are disabled"), textOf(c));
  const g = await call("ovh_request", { method: "POST", path: "/order/cart/abc/checkout", confirm: true });
  record("guard: raw checkout refused while billed is off", !!g.isError && textOf(g).includes("Billed operations are disabled"), textOf(g));
}

// The VPS-4 quote. Builds a real cart and reads the checkout price. Nothing is ordered.
const q = await call("vps_quote", { plan_code: "vps-2027-model4", datacenter: "DE", os: "Ubuntu 24.04", duration: "P1M", subsidiary: "DE" });
const qt = textOf(q);
let quote: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
try {
  quote = JSON.parse(qt);
} catch {
  /* recorded below */
}
record("vps_quote vps-2027-model4 DE Ubuntu 24.04 P1M returns a price", !q.isError && typeof quote.price?.withTax === "number" && !("orderId" in quote), qt);
if (quote.cartId) {
  writeFileSync(resolve(here, ".live-quote.json"), JSON.stringify(quote, null, 2));
  const o = await call("vps_order", { cart_id: quote.cartId, expected_total: quote.price.withTax });
  record("guard: vps_order refused while billed is off, and shows the price", !!o.isError && textOf(o).includes("Billed operations are disabled") && textOf(o).includes(String(quote.price.withTax)), textOf(o));
}
{
  const r = await call("cart_cleanup", {});
  record("cart_cleanup lists the quote carts", !r.isError && textOf(r).includes("wouldDelete"), textOf(r));
  const d = await call("cart_cleanup", { confirm: true });
  record("cart_cleanup with confirm reports the result or the missing DELETE right", !d.isError && /deleted/.test(textOf(d)), textOf(d));
}

// The insight tools, live and read-only. serve:false keeps the map server off.
await read("infra_map", { serve: false }, (t) => t.includes("€") && !t.startsWith("SAMPLE"));
await read("infra_audit", {}, (t) => t.includes("Audit score"));
await read("spend_history", { months: 12 }, (t) => t.length > 0 && !t.startsWith("SAMPLE"));
await client.close();

// The command line, live: doctor checks the keys, audit --json scores the real account.
const cli = (args: string[]) => spawnSync(process.execPath, [entry, ...args], { encoding: "utf8", env, timeout: 90000 });
const doc = cli(["doctor"]);
record("cli doctor exits 0 and verifies the keys", doc.status === 0 && /valid|accepted|verified/i.test(doc.stdout), doc.stdout + doc.stderr);
const aud = cli(["audit", "--json"]);
let score = -1;
try {
  score = (JSON.parse(aud.stdout) as { score: number }).score;
} catch {
  /* recorded below */
}
record("cli audit --json scores the live account", aud.status === 0 && score >= 0, `score ${score} ${aud.stderr}`);

const passed = rows.filter((r) => r.pass).length;
process.stdout.write(`\n${passed}/${rows.length} live checks passed\n`);
if (passed !== rows.length) process.exitCode = 1;
