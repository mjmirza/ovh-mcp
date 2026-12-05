// Offline tests for the extended surface: annotations, remediation codes, the new reads, DNS
// plan and apply, guarded ops, elicitation, structured output, resources, prompts, tool search.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { registerAllTools } from "../src/tools/register.js";
import { ANNOTATIONS } from "../src/tools/annotate.js";
import { planDns, planId } from "../src/tools/ops.js";
import { detectAnomalies, renewalRisk } from "../src/tools/finops.js";
import { pct } from "../src/tools/cloud-more.js";
import { assert, cfgWith, client, done, mockFetch, on, orderGuardReads, sent } from "./helpers.js";
import type { OvhConfig } from "../src/config.js";

const json = (t: string) => JSON.parse(t.split("\n")[0]!) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CART = "a19d3db3-0643-4dfa-b188-d079a558b07b";
const posts = (re: RegExp, method = "POST") => sent.filter((s) => s.method === method && re.test(s.path));

/** A client that answers elicitation with the given action, to test the human confirmation. */
async function elicitingClient(cfg: OvhConfig, answer: "accept" | "decline" | "cancel", proceed = true) {
  const server = new McpServer({ name: "ovh-mcp", version: "test" });
  registerAllTools(server, cfg, {});
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "t", version: "1" }, { capabilities: { elicitation: { form: {} } } });
  let asked = 0;
  let question = "";
  c.setRequestHandler(ElicitRequestSchema, async (req) => {
    asked++;
    question = String(req.params.message ?? "");
    return answer === "accept" ? { action: "accept", content: { proceed } } : { action: answer };
  });
  await Promise.all([server.connect(a), c.connect(b)]);
  return {
    asked: () => asked,
    question: () => question,
    call: async (name: string, args: Record<string, unknown>) => {
      const r = (await c.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
      return { text: r.content.map((x) => x.text).join("\n"), isError: !!r.isError };
    },
    close: () => c.close(),
  };
}

// 1. Annotations. Every tool has explicit hints, and they match what the tool does.
mockFetch([]);
const full = await client(cfgWith());
const tools = (await full.tools()) as Array<{ name: string; annotations?: Record<string, boolean>; outputSchema?: unknown }>;
assert(`every one of ${tools.length} tools has annotations`, tools.every((t) => t.annotations && typeof t.annotations.readOnlyHint === "boolean" && typeof t.annotations.destructiveHint === "boolean" && typeof t.annotations.openWorldHint === "boolean"));
assert("the annotation table has no stale names", Object.keys(ANNOTATIONS).every((n) => tools.some((t) => t.name === n)));
const hint = (n: string) => tools.find((t) => t.name === n)?.annotations ?? {};
assert("reads are read-only: vps_list, cloud_kube, cost_forecast, dns_plan", ["vps_list", "cloud_kube", "cost_forecast", "dns_plan"].every((n) => hint(n).readOnlyHint === true));
assert("destructive tools say so: vps_rebuild, cloud_delete_instance, dns_apply, dedicated_reboot", ["vps_rebuild", "cloud_delete_instance", "dns_apply", "dedicated_reboot"].every((n) => hint(n).readOnlyHint === false && hint(n).destructiveHint === true));
assert("billed creates are writes but not destructive", ["vps_order", "cloud_create_instance", "cloud_snapshot"].every((n) => hint(n).readOnlyHint === false && hint(n).destructiveHint === false));
assert("tool_search is local, not open world", hint("tool_search").openWorldHint === false);
assert("cost_forecast and renewals publish an outputSchema", ["cost_forecast", "renewals"].every((n) => !!tools.find((t) => t.name === n)?.outputSchema));
let threw = "";
try {
  const s = new McpServer({ name: "x", version: "1" });
  const { annotate } = await import("../src/tools/annotate.js");
  annotate(s);
  s.registerTool("unlabelled_tool", { description: "x" }, async () => ({ content: [] }));
} catch (e) {
  threw = String(e);
}
assert("a tool missing from the table cannot register", threw.includes("missing annotations"));

// 2. Remediation codes on errors.
mockFetch([on("GET", "/cloud/project/p/kube", { status: 403, body: { class: "Client::Forbidden", message: "This call has not been granted" } })]);
const forbidden = await full.call("cloud_kube", { project: "p" });
assert("a 403 carries OVH_FORBIDDEN and a next step", forbidden.isError && forbidden.text.includes("[OVH_FORBIDDEN]") && forbidden.text.includes("ovh_account"));
mockFetch([]);
const missing = await full.call("cloud_databases", { project: "p" });
assert("a 404 carries OVH_NOT_FOUND", missing.isError && missing.text.includes("[OVH_NOT_FOUND]"));

// 3. New reads.
mockFetch([
  on("GET", "/cloud/project/p/kube", ["k1"]),
  on("GET", "/cloud/project/p/kube/k1", { id: "k1", name: "prod", region: "GRA11", version: "1.31", status: "READY", isUpToDate: false, nextUpgradeVersions: ["1.32"], nodesUrl: "x", customization: { big: 1 } }),
  on("GET", "/cloud/project/p/kube/k1/nodepool", [{ id: "n1", name: "pool", flavor: "b3-8", status: "READY", currentNodes: 3, desiredNodes: 3, template: { huge: 1 } }]),
  on("GET", "/cloud/project/p/database/service", (r) => (r.url.includes("engine=postgresql") ? ["00000001-0000-4000-8000-000000000000"] : ["00000001-0000-4000-8000-000000000000", "00000002-0000-4000-8000-000000000000"])),
  on("GET", /\/database\/service\/[0-9a-f-]{36}$/, (r) => ({ id: r.path.split("/").pop(), engine: "postgresql", version: "16", plan: "business", nodeNumber: 2, status: "READY", disk: { size: 80 }, nodes: [{ region: "GRA" }], endpoints: [{ secret: 1 }] })),
  on("GET", "/cloud/project/p/volume", [{ id: "v1", name: "data", size: 100, attachedTo: ["i1"] }, { id: "v2", name: "orphan", size: 50, attachedTo: [] }]),
  on("GET", "/cloud/project/p/volume/snapshot", [{ id: "s1", volumeId: "v1", size: 100, name: "nightly" }]),
  on("GET", "/cloud/project/p/region", ["GRA11", "DE1"]),
  on("GET", "/cloud/project/p/region/GRA11/floatingip", [{ id: "f1", ip: "5.6.7.8", region: "GRA11", status: "ACTIVE", associatedEntity: { id: "i1" } }, { id: "f2", ip: "5.6.7.9", region: "GRA11", status: "DOWN" }]),
  on("GET", "/cloud/project/p/region/DE1/floatingip", { status: 404, body: { message: "not here" } }),
  on("GET", "/cloud/project/p/region/GRA11/loadbalancing/loadbalancer", [{ id: "l1", name: "lb", region: "GRA11", vipAddress: "10.0.0.1", operatingStatus: "online", floatingIp: { ip: "5.6.7.10" } }]),
  on("GET", "/cloud/project/p/region/DE1/loadbalancing/loadbalancer", []),
  on("GET", "/cloud/project/p/region/GRA11/storage", [{ name: "assets", region: "GRA", objectsCount: 10, objectsSize: 2.5e9 }]),
  on("GET", "/cloud/project/p/region/DE1/storage", []),
  on("GET", "/cloud/project/p/network/private", [{ id: "pn-1", name: "back", vlanId: 12, regions: [{ region: "GRA11" }] }]),
  on("GET", "/cloud/project/p/quota", [{ region: "GRA11", instance: { usedInstances: 9, maxInstances: 10, usedCores: 10, maxCores: 40, usedRAM: 1000, maxRam: 100000 }, volume: { usedGigabytes: 10, maxGigabytes: 1000 } }]),
]);
const kube = json((await full.call("cloud_kube", { project: "p" })).text);
assert("cloud_kube lists clusters with the upgrade flag and drops heavy fields", kube.items[0].name === "prod" && kube.items[0].isUpToDate === false && !("customization" in kube.items[0]));
const one = json((await full.call("cloud_kube", { project: "p", kube_id: "k1" })).text);
assert("cloud_kube with an id adds node pools, compact", one.nodePools[0].currentNodes === 3 && !("template" in one.nodePools[0]));
const db = json((await full.call("cloud_databases", { project: "p", engine: "postgresql" })).text);
assert("cloud_databases filters by engine and hides endpoints", db.total === 1 && db.items[0].disk === 80 && db.items[0].region === "GRA" && !JSON.stringify(db).includes("secret"));
const vols = json((await full.call("cloud_volumes", { project: "p" })).text);
assert("cloud_volumes flags detached volumes and totals the size", vols.totalGb === 150 && vols.detached.length === 1 && vols.detached[0] === "orphan");
assert("cloud_volumes lists snapshots", json((await full.call("cloud_volumes", { project: "p", kind: "snapshots" })).text).items[0].volumeId === "v1");
const fips = json((await full.call("cloud_networks", { project: "p", kind: "floating_ips" })).text);
assert("floating IPs scan every region, keep going past a region without them, flag the unattached", fips.count === 2 && fips.unattached[0] === "5.6.7.9" && fips.skippedRegions[0] === "DE1");
assert("private networks show their VLAN and regions", json((await full.call("cloud_networks", { project: "p" })).text).items[0].vlanId === 12);
assert("load balancers carry the floating IP", json((await full.call("cloud_loadbalancers", { project: "p" })).text).items[0].floatingIp === "5.6.7.10");
const s3 = json((await full.call("cloud_storage", { project: "p" })).text);
assert("object storage reports size in GB, never object names", s3.totalGb === 2.5 && s3.items[0].objectsCount === 10);
assert("verbose storage still totals the size", json((await full.call("cloud_storage", { project: "p", verbose: true })).text).totalGb === 2.5);
assert("verbose floating IPs still list the unattached", json((await full.call("cloud_networks", { project: "p", kind: "floating_ips", verbose: true })).text).unattached.join() === "5.6.7.9");
const quota = json((await full.call("cloud_quota", { project: "p" })).text);
assert("cloud_quota warns at 80 percent", quota.nearLimit[0] === "GRA11" && quota.items[0].warning.includes("instances 90%"));
assert("pct is undefined without a maximum", pct(1, 0) === undefined && pct(1, 4) === 25);

mockFetch([on("GET", "/cloud/project/p/region", Array.from({ length: 41 }, (_, i) => `R${i}`)), on("GET", /\/region\/R40\/storage$/, [{ name: "late", objectsSize: 1e9 }]), on("GET", /\/storage$/, [])]);
assert("a bucket in the 41st region is still found", json((await full.call("cloud_storage", { project: "p" })).text).count === 1);

mockFetch([on("GET", "/iam/policy", [{ id: "pol1", name: "ops", identities: ["urn:v1:eu:identity:user:x/y"], permissions: { allow: [{ action: "vps:apiovh:*" }] }, resources: [{ urn: "urn:v1:eu:resource:vps:vps-1" }] }])]);
const iam = json((await full.call("iam", { kind: "policies" })).text);
assert("iam reads v2 policies with identities, actions and resources", iam.items[0].actions[0] === "vps:apiovh:*" && iam.items[0].resources[0].includes("vps-1") && sent.some((s) => s.url.includes("/v2/iam/policy")));

const dbt = tools.find((t) => t.name === "cloud_databases") as unknown as { inputSchema: { properties: { engine: { enum: string[] } } } };
assert("cloud_databases accepts every engine in the schema enum, including kafkaConnect", dbt.inputSchema.properties.engine.enum.includes("kafkaConnect") && dbt.inputSchema.properties.engine.enum.length === 10);
const dnst = tools.find((t) => t.name === "dns_plan") as unknown as { inputSchema: { properties: { records: { items: { properties: { fieldType: { enum: string[] } } } } } } };
assert("dns tools accept every record type in the schema enum, including HTTPS and SVCB", ["HTTPS", "SVCB", "RP"].every((x) => dnst.inputSchema.properties.records.items.properties.fieldType.enum.includes(x)) && dnst.inputSchema.properties.records.items.properties.fieldType.enum.length === 20);

// 4. DNS plan and apply.
const cur = [
  { id: 1, fieldType: "A", subDomain: "www", target: "1.1.1.1", ttl: 300 },
  { id: 2, fieldType: "A", subDomain: "www", target: "2.2.2.2", ttl: 300 },
  { id: 3, fieldType: "CNAME", subDomain: "app", target: "old.example.net.", ttl: 60 },
  { id: 4, fieldType: "TXT", subDomain: "", target: '"v=spf1 -all"', ttl: 60 },
];
const steps = planDns(cur, [{ fieldType: "A", subDomain: "www", target: "1.1.1.1" }, { fieldType: "CNAME", subDomain: "app", target: "new.example.net" }, { fieldType: "TXT", subDomain: "", target: "v=spf1 -all", ttl: 600 }, { fieldType: "MX", subDomain: "", target: "10 mx.example.net" }], false);
const op = (o: string) => steps.filter((s) => s.op === o);
assert("dns plan keeps an exact record", op("keep").length === 1 && op("keep")[0]!.id === 1);
assert("dns plan changes a CNAME in place instead of adding a second", op("update").some((s) => s.id === 3 && s.target === "new.example.net"));
assert("dns plan matches TXT through quotes and updates only the TTL", op("update").some((s) => s.id === 4 && s.ttl === 600));
assert("dns plan creates the missing MX", op("create").length === 1 && op("create")[0]!.fieldType === "MX");
assert("without prune the extra A record is left alone", op("delete").length === 0);
assert("with prune the other A target of www is deleted, nothing else", planDns(cur, [{ fieldType: "A", subDomain: "www", target: "1.1.1.1" }], true).filter((s) => s.op === "delete").map((s) => s.id).join() === "2");
assert("plan id is stable and differs per zone", planId("z", steps) === planId("z", [...steps]) && planId("z", steps) !== planId("y", steps));
assert("plan id ignores kept records", planId("z", steps) === planId("z", [...steps, { op: "keep", fieldType: "A", subDomain: "x", target: "9.9.9.9", id: 77 }]));
const naptr = '100 10 "U" "E2U+sip" "!^A$!sip:x@example.com!" .';
assert("NAPTR targets compare case-sensitively", planDns([{ id: 1, fieldType: "NAPTR", subDomain: "", target: naptr }], [{ fieldType: "NAPTR", subDomain: "", target: naptr.replace("^A$", "^a$") }], true).map((x) => x.op).sort().join() === "create,delete");
assert("owner names are case-insensitive, so prune removes the old www record", planDns([{ id: 1, fieldType: "A", subDomain: "www", target: "1.1.1.1" }], [{ fieldType: "A", subDomain: "WWW", target: "2.2.2.2" }], true).map((x) => x.op).sort().join() === "create,delete");
assert("a second PTR target is added, never overwriting the first", planDns([{ id: 1, fieldType: "PTR", subDomain: "4.3.2.1", target: "mail-a.example.com." }], [{ fieldType: "PTR", subDomain: "4.3.2.1", target: "mail-b.example.com." }], false).map((x) => x.op).join() === "create");
const cnameFrom = (t: string) => planDns([{ id: 3, fieldType: "CNAME", subDomain: "app", target: t }], [{ fieldType: "CNAME", subDomain: "app", target: "new.example.net" }], false);
assert("a plan made against one CNAME target goes stale when that target changes", planId("z", cnameFrom("old.example.net")) !== planId("z", cnameFrom("third.example.net")));
assert("host names compare case-insensitively", planDns([{ id: 1, fieldType: "CNAME", subDomain: "a", target: "Host.Example.NET." }], [{ fieldType: "CNAME", subDomain: "a", target: "host.example.net." }], false)[0]!.op === "keep");
assert("a relative target and an absolute one are different records", planDns([{ id: 1, fieldType: "CNAME", subDomain: "a", target: "host.example.net" }], [{ fieldType: "CNAME", subDomain: "a", target: "host.example.net." }], false)[0]!.op === "update");

let zone = [...cur];
mockFetch([
  on("GET", "/domain/zone/example.com", { name: "example.com" }),
  on("GET", "/domain/zone/example.com/record", (r) => { const u = new URL(r.url); return zone.filter((x) => x.fieldType === u.searchParams.get("fieldType") && x.subDomain === (u.searchParams.get("subDomain") ?? "")).map((x) => x.id); }),
  on("GET", /^\/domain\/zone\/example\.com\/record\/\d+$/, (r) => zone.find((x) => x.id === Number(r.path.split("/").pop()))),
  on("POST", "/domain/zone/example.com/record", (r) => { const b = JSON.parse(r.body); zone.push({ id: 9, ...b }); return { id: 9, ...b }; }),
  on("PUT", /^\/domain\/zone\/example\.com\/record\/\d+$/, null),
  on("DELETE", /^\/domain\/zone\/example\.com\/record\/\d+$/, null),
  on("POST", "/domain/zone/example.com/refresh", null),
]);
const want = { zone: "example.com", records: [{ fieldType: "CNAME", subDomain: "app", target: "new.example.net" }, { fieldType: "MX", subDomain: "", target: "10 mx.example.net", ttl: 3600 }] };
const plan = json((await full.call("dns_plan", want)).text);
assert("dns_plan returns a plan id and a summary, and sends no write", /^[0-9a-f]{12}$/.test(plan.plan_id) && plan.summary.create === 1 && plan.summary.update === 1 && !sent.some((s) => s.method !== "GET"));
const noConfirm = await full.call("dns_apply", want);
assert("dns_apply without confirm is a dry run that writes nothing", noConfirm.isError && noConfirm.text.includes("DNS GUARD") && !sent.some((s) => s.method !== "GET"));
const stale = await full.call("dns_apply", { ...want, plan_id: "000000000000", confirm: true });
assert("dns_apply refuses when the zone changed since the plan", stale.isError && stale.text.includes("zone changed") && !sent.some((s) => s.method !== "GET"));
const applied = json((await full.call("dns_apply", { ...want, plan_id: plan.plan_id, confirm: true })).text);
const created = posts(/\/record$/)[0];
const updated = posts(/\/record\/3$/, "PUT")[0];
assert("dns_apply creates and updates, then refreshes the zone last", applied.applied === 2 && !!created && !!updated && sent[sent.length - 1]!.path === "/domain/zone/example.com/refresh");
assert("the update really carries the new target", JSON.parse(updated!.body).target === "new.example.net" && JSON.parse(created!.body).target === "10 mx.example.net" && JSON.parse(created!.body).ttl === 3600);
assert("dns record bodies use only schema fields (RecordCreate, RecordUpdate)", Object.keys(JSON.parse(created!.body)).every((k) => ["fieldType", "subDomain", "target", "ttl"].includes(k)) && Object.keys(JSON.parse(updated!.body)).every((k) => ["subDomain", "target", "ttl"].includes(k)));
zone = zone.map((x) => (x.id === 3 ? { ...x, target: "new.example.net" } : x));
const again = json((await full.call("dns_apply", { ...want, confirm: true })).text);
assert("dns_apply is idempotent: a second run changes nothing", again.applied === 0 && posts(/./).filter((s) => s.path.endsWith("/record")).length === 1);
assert("a no-op dns_apply still refreshes, so a failed refresh earlier gets published", again.refreshed === true && posts(/\/refresh$/).length === 2);
const ttlRun = json((await full.call("dns_apply", { zone: "example.com", records: [{ fieldType: "TXT", subDomain: "", target: "v=spf1 -all", ttl: 600 }], confirm: true })).text);
const ttlPut = posts(/\/record\/4$/, "PUT")[0];
assert("a TTL-only change sends the new TTL in the update", ttlRun.applied === 1 && !!ttlPut && JSON.parse(ttlPut.body).ttl === 600);
const dkim = "v=DKIM1; k=rsa; p=" + "A".repeat(342) + "AQAB";
mockFetch([on("GET", "/domain/zone/example.com", { name: "example.com" }), on("GET", "/domain/zone/example.com/record", [])]);
const dkimPlan = json((await full.call("dns_plan", { zone: "example.com", records: [{ fieldType: "TXT", subDomain: "selector._domainkey", target: dkim }] })).text);
assert("a long DKIM target is shown whole in the plan", dkimPlan.steps[0].target === dkim);
const noZone = await full.call("dns_plan", { zone: "example.invalid", records: want.records });
assert("dns_plan on a zone you do not have fails with 404 instead of planning creates", noZone.isError && noZone.text.includes("OVH_NOT_FOUND"));
mockFetch([on("GET", "/domain/zone/example.com", { name: "example.com" }), on("GET", "/domain/zone/example.com/record", { status: 403, body: { message: "not granted" } })]);
const denied = await full.call("dns_apply", { ...want, confirm: true });
assert("a failed record read stops dns_apply before any write", denied.isError && denied.text.includes("OVH_FORBIDDEN") && !sent.some((s) => s.method !== "GET"));
mockFetch([on("GET", "/domain/zone/example.com", { name: "example.com" }), on("GET", "/domain/zone/example.com/record", Array.from({ length: 501 }, (_, i) => i + 1))]);
const tooMany = await full.call("dns_plan", { zone: "example.com", records: [{ fieldType: "A", subDomain: "www", target: "10.0.0.1" }] });
assert("more records than the plan can hold is an error, not a partial plan", tooMany.isError && tooMany.text.includes("501") && sent.filter((s) => /record\/\d+$/.test(s.path)).length === 0);
let nthPost = 0;
mockFetch([
  on("GET", "/domain/zone/example.com", { name: "example.com" }),
  on("GET", "/domain/zone/example.com/record", []),
  on("POST", "/domain/zone/example.com/record", () => (++nthPost === 1 ? { id: 1 } : { status: 500, body: { message: "boom" } })),
  on("POST", "/domain/zone/example.com/refresh", null),
]);
const half = await full.call("dns_apply", { zone: "example.com", records: [{ fieldType: "A", subDomain: "a", target: "10.0.0.1" }, { fieldType: "A", subDomain: "b", target: "10.0.0.2" }], confirm: true });
assert("a failed step reports what was already applied and how to finish", half.isError && half.text.includes('"applied":1') && half.text.includes("create A a 10.0.0.1") && half.text.includes("not yet published") && half.text.includes("dns_plan again") && posts(/\/refresh$/).length === 0);
let refreshOk = false;
const stagedZone: Array<Record<string, unknown>> = [];
mockFetch([
  on("GET", "/domain/zone/example.com", { name: "example.com" }),
  on("GET", "/domain/zone/example.com/record", () => stagedZone.map((x) => x.id)),
  on("GET", /^\/domain\/zone\/example\.com\/record\/\d+$/, () => stagedZone[0]),
  on("POST", "/domain/zone/example.com/record", (r) => { stagedZone.push({ id: 7, ...JSON.parse(r.body) }); return { id: 7 }; }),
  on("POST", "/domain/zone/example.com/refresh", () => (refreshOk ? null : { status: 403, body: { message: "no refresh right" } })),
]);
const pubArgs = { zone: "example.com", records: [{ fieldType: "A", subDomain: "www", target: "192.0.2.1" }], confirm: true };
const pubFail = await full.call("dns_apply", pubArgs);
assert("a failed publish reports the applied change as staged, not as done", pubFail.isError && pubFail.text.includes("create A www 192.0.2.1") && pubFail.text.includes("not yet published"));
const pubStill = await full.call("dns_apply", pubArgs);
assert("a no-op retry whose publish fails again says so instead of claiming success", pubStill.isError && pubStill.text.includes("publishing the zone failed"));
refreshOk = true;
const pubRetry = json((await full.call("dns_apply", pubArgs)).text);
assert("the retry after a failed publish changes nothing and publishes", pubRetry.applied === 0 && pubRetry.refreshed === true && posts(/\/record$/).length === 1);
const ro = await client(cfgWith({ OVH_MCP_READONLY: "1" }));
assert("read-only mode refuses dns_apply", (await ro.call("dns_apply", { ...want, confirm: true })).text.includes("read-only"));

// 5. Guarded ops.
mockFetch([
  on("POST", /\/instance\/i1\/(start|stop|reboot)$/, null),
  on("POST", /\/snapshot$/, { id: "snap" }),
  on("POST", "/dedicated/server/ns1.ip-1-2-3.eu/reboot", { taskId: 5 }),
  on("GET", "/ip/1.2.3.4%2F32/reverse", ["1.2.3.4"]),
  on("GET", "/ip/1.2.3.0%2F24/reverse", Array.from({ length: 51 }, (_, i) => `1.2.3.${i}`)),
  on("GET", /^\/ip\/1\.2\.3\.0%2F24\/reverse\/[\d.]+$/, (r) => ({ ipReverse: r.path.split("/").pop(), reverse: "h.example.com." })),
  on("GET", /^\/ip\/[^/]+\/reverse\/1\.2\.3\.4$/, { ipReverse: "1.2.3.4", reverse: "mail.example.com." }),
  on("POST", /^\/ip\/[^/]+\/reverse$/, { ipReverse: "1.2.3.4", reverse: "mail.example.com." }),
  on("DELETE", /^\/ip\/[^/]+\/reverse\/1\.2\.3\.4$/, null),
]);
assert("instance stop needs confirm", (await full.call("cloud_instance_power", { project: "p", instance_id: "i1", action: "stop" })).text.includes("DESTRUCTIVE GUARD") && sent.length === 0);
assert("instance start is free and runs", !(await full.call("cloud_instance_power", { project: "p", instance_id: "i1", action: "start" })).isError && posts(/\/start$/).length === 1);
await full.call("cloud_instance_power", { project: "p", instance_id: "i1", action: "reboot_hard", confirm: true });
assert("hard reboot sends the schema body type hard", JSON.parse(posts(/\/reboot$/)[0]!.body).type === "hard");
assert("dedicated reboot needs confirm", (await full.call("dedicated_reboot", { service_name: "ns1.ip-1-2-3.eu" })).text.includes("DESTRUCTIVE GUARD") && posts(/dedicated/).length === 0);
assert("ip_reverse get lists the PTR", json((await full.call("ip_reverse", { ip_block: "1.2.3.4/32", action: "get" })).text).items[0].reverse === "mail.example.com.");
assert("ip_reverse get with ip reads that address directly", json((await full.call("ip_reverse", { ip_block: "1.2.3.0/24", ip: "1.2.3.42", action: "get" })).text).items[0].ip === "1.2.3.42" && sent.slice(-1)[0]!.path.endsWith("/reverse/1.2.3.42"));
await full.call("ip_reverse", { ip_block: "1.2.3.4/32", action: "set", reverse: "mail.example.com" });
const rev = JSON.parse(posts(/\/reverse$/)[0]!.body);
const many = json((await full.call("ip_reverse", { ip_block: "1.2.3.0/24", action: "get" })).text);
assert("ip_reverse get says when it stopped at 50", many.total === 51 && many.items.length === 50 && many.truncated.includes("51"));
assert("ip_reverse set sends exactly ipReverse and reverse", Object.keys(rev).sort().join() === "ipReverse,reverse" && rev.ipReverse === "1.2.3.4");
assert("ip_reverse delete needs confirm", (await full.call("ip_reverse", { ip_block: "1.2.3.4/32", action: "delete" })).text.includes("DESTRUCTIVE GUARD"));
const billedOff = await full.call("cloud_snapshot", { project: "p", kind: "volume", id: "v1", snapshot_name: "x", confirm: true });
assert("a snapshot is blocked while billed operations are off", billedOff.isError && billedOff.text.includes("OVH_MCP_ALLOW_BILLED") && posts(/snapshot/).length === 0);

const billedCfg = cfgWith({ OVH_MCP_ALLOW_BILLED: "1", OVH_MCP_SUBSIDIARY: "DE" });
mockFetch([
  on("GET", "/order/catalog/public/cloud", { locale: { currencyCode: "EUR" }, addons: [{ planCode: "volume.snapshot.consumption", pricings: [{ price: 5900 }] }] }),
  on("POST", /\/snapshot$/, { id: "snap" }),
]);
const billed = await client(billedCfg);
const preview = await billed.call("cloud_snapshot", { project: "p", kind: "volume", id: "v1", snapshot_name: "nightly" });
assert("without confirm a snapshot shows the unrounded catalog rate and the monthly estimate", preview.isError && preview.text.includes("0.000059 EUR per GB per hour") && preview.text.includes("0.0431") && posts(/snapshot/).length === 0);
await billed.call("cloud_snapshot", { project: "p", kind: "volume", id: "v1", snapshot_name: "nightly", confirm: true });
const vsnap = JSON.parse(posts(/volume\/v1\/snapshot$/)[0]!.body);
assert("volume snapshot body is ProjectVolumeSnapshotCreation (name, description)", Object.keys(vsnap).sort().join() === "description,name");
await billed.call("cloud_snapshot", { project: "p", kind: "instance", id: "i1", snapshot_name: "pre" });
await billed.call("cloud_snapshot", { project: "p", kind: "instance", id: "i1", snapshot_name: "pre", confirm: true });
assert("instance snapshot body is ProjectInstanceSnapshotCreation (snapshotName)", Object.keys(JSON.parse(posts(/instance\/i1\/snapshot$/)[0]!.body)).join() === "snapshotName");

// 6. Elicitation: a client that supports it gets asked; decline sends nothing.
mockFetch([on("POST", /\/snapshot$/, { id: "snap" }), on("GET", "/order/catalog/public/cloud", { locale: { currencyCode: "EUR" }, addons: [{ planCode: "volume.snapshot.consumption", pricings: [{ price: 5900 }] }] })]);
const declining = await elicitingClient(billedCfg, "decline");
const d1 = await declining.call("cloud_snapshot", { project: "p", kind: "volume", id: "v1", snapshot_name: "n", confirm: true });
assert("the snapshot question carries the catalog rate", declining.question().includes("0.000059 EUR per GB per hour"));
assert("elicitation decline refuses the billed action and sends nothing", d1.isError && d1.text.includes("declined") && declining.asked() === 1 && posts(/snapshot/).length === 0);
const unticked = await elicitingClient(billedCfg, "accept", false);
assert("accept without ticking proceed is still a no", (await unticked.call("cloud_snapshot", { project: "p", kind: "volume", id: "v1", snapshot_name: "n", confirm: true })).isError && posts(/snapshot/).length === 0);
const accepting = await elicitingClient(billedCfg, "accept");
const ok = await accepting.call("cloud_snapshot", { project: "p", kind: "volume", id: "v1", snapshot_name: "n", confirm: true });
assert("elicitation accept proceeds once", !ok.isError && accepting.asked() === 1 && posts(/snapshot/).length === 1);
const noConfirmElicit = await accepting.call("cloud_snapshot", { project: "p", kind: "volume", id: "v1", snapshot_name: "n" });
assert("elicitation never replaces confirm: no confirm, no prompt, no write", noConfirmElicit.isError && accepting.asked() === 1 && posts(/snapshot/).length === 1);
mockFetch([
  on("GET", /\/order\/upgrade\/vps\/v\/p$/, { order: { prices: { withoutTax: { text: "10.00 EUR" }, withTax: { text: "12.00 EUR" } } } }),
  on("POST", /\/order\/upgrade\/vps\/v\/p$/, { order: {} }),
]);
const upDecline = await elicitingClient(billedCfg, "decline");
const up = await upDecline.call("vps_upgrade", { service_name: "v", plan_code: "p", confirm: true });
assert("vps_upgrade asks the person with the price, and a decline orders nothing", up.isError && up.text.includes("declined") && upDecline.question().includes("12.00 EUR with tax") && posts(/upgrade/).length === 0);
mockFetch([
  on("GET", `/order/cart/${CART}`, { cartId: CART, description: "ovh-mcp quote", items: [7] }),
  ...orderGuardReads(CART),
  on("GET", `/order/cart/${CART}/checkout`, { prices: {} }),
  on("POST", `/order/cart/${CART}/checkout`, { orderId: 1 }),
]);
const noPrice = await billed.call("vps_order", { cart_id: CART, expected_total: 0, confirm: true });
assert("a cart with no price is never ordered", noPrice.isError && noPrice.text.includes("no price") && posts(/checkout$/).length === 0);
mockFetch([on("GET", `/order/cart/${CART}`, { cartId: CART, items: [7] }), ...orderGuardReads(CART), on("POST", `/order/cart/${CART}/checkout`, { orderId: 1 })]);
const rawDecline = await (await elicitingClient(billedCfg, "decline")).call("ovh_request", { method: "POST", path: `/order/cart/${CART}/checkout`, body: {}, confirm: true });
assert("a raw billed ovh_request also asks the person, and a decline sends nothing", rawDecline.isError && rawDecline.text.includes("declined") && posts(/checkout$/).length === 0);
mockFetch([on("POST", /\/instance$/, { id: "i" }), on("GET", /\/flavor\//, { name: "b3-8", planCodes: {} }), on("GET", "/order/catalog/public/cloud", { addons: [] })]);
const declining2 = await elicitingClient(billedCfg, "decline");
assert("cloud_create_instance also asks the person", (await declining2.call("cloud_create_instance", { project: "p", name: "w", flavor_id: "f", image_id: "i", region: "GRA11", confirm: true })).text.includes("declined") && posts(/\/instance$/).length === 0);
mockFetch([on("POST", /\/instance$/, { id: "i" }), on("GET", "/me", { ovhSubsidiary: "FR" }), on("GET", /\/flavor\//, { name: "b3-8", planCodes: { hourly: "b3-8.consumption", monthly: "b3-8.monthly.postpaid" } }), on("GET", /\/order\/catalog\/public\/cloud/, { locale: { currencyCode: "EUR" }, addons: [{ product: "publiccloud-instance", planCode: "b3-8.consumption", pricings: [{ price: 7380000, intervalUnit: "hour" }] }, { product: "publiccloud-instance", planCode: "b3-8.monthly.postpaid", pricings: [{ price: 4400000000, intervalUnit: "month" }] }] })]);
const priced = await elicitingClient(billedCfg, "decline");
await priced.call("cloud_create_instance", { project: "p", name: "w", flavor_id: "f", image_id: "i", region: "GRA11", confirm: true });
assert("a confirmed instance create puts the price in the question", priced.question().includes("0.0738 EUR per hour") && priced.question().includes("44 EUR per month"));
mockFetch([
  on("GET", `/order/cart/${CART}`, { cartId: CART, description: "ovh-mcp quote", items: [7] }),
  ...orderGuardReads(CART),
  on("GET", `/order/cart/${CART}/checkout`, { prices: { withTax: { value: 27.95, currencyCode: "EUR" }, withoutTax: { value: 23.29 } } }),
  on("POST", `/order/cart/${CART}/checkout`, { orderId: 1 }),
]);
const declining3 = await elicitingClient(billedCfg, "decline");
assert("vps_order asks the person and a decline places no order", (await declining3.call("vps_order", { cart_id: CART, expected_total: 27.95, confirm: true })).text.includes("declined") && posts(/checkout$/).length === 0);
let price = 27.95;
mockFetch([
  on("GET", `/order/cart/${CART}`, { cartId: CART, description: "ovh-mcp quote", items: [7] }),
  ...orderGuardReads(CART),
  on("GET", `/order/cart/${CART}/checkout`, () => { const p = price; price = 999.99; return { prices: { withTax: { value: p, currencyCode: "EUR" }, withoutTax: { value: p } } }; }),
  on("POST", `/order/cart/${CART}/checkout`, { orderId: 1 }),
]);
let deciding = false;
mockFetch([
  on("GET", `/order/cart/${CART}`, { cartId: CART, description: "ovh-mcp quote", items: [7] }),
  ...orderGuardReads(CART),
  on("GET", `/order/cart/${CART}/checkout`, () => ({ prices: { withTax: { value: deciding ? 999.99 : 27.95, currencyCode: "EUR" }, withoutTax: { value: 1 } } })),
  on("POST", `/order/cart/${CART}/checkout`, { orderId: 1 }),
]);
const slowServer = new McpServer({ name: "ovh-mcp", version: "test" });
registerAllTools(slowServer, billedCfg, {});
const [sx, sy] = InMemoryTransport.createLinkedPair();
const slow = new Client({ name: "t", version: "1" }, { capabilities: { elicitation: { form: {} } } });
slow.setRequestHandler(ElicitRequestSchema, async () => {
  deciding = true;
  return { action: "accept", content: { proceed: true } };
});
await Promise.all([slowServer.connect(sx), slow.connect(sy)]);
const raced = (await slow.callTool({ name: "vps_order", arguments: { cart_id: CART, expected_total: 27.95, confirm: true } })) as { isError?: boolean; content: Array<{ text: string }> };
const racedText = raced.content.map((x) => x.text).join("\n");
assert("vps_order rechecks the price after the person answers and refuses a change", !!raced.isError && racedText.includes("999.99") && posts(/checkout$/).length === 0);
mockFetch([
  on("GET", `/order/cart/${CART}`, { cartId: CART, description: "ovh-mcp quote", items: [7] }),
  ...orderGuardReads(CART),
  on("GET", `/order/cart/${CART}/checkout`, { prices: { withTax: { value: 27.95, currencyCode: "EUR" }, withoutTax: { value: 23.29 } } }),
  on("POST", `/order/cart/${CART}/checkout`, { orderId: 1 }),
]);
const accepting3 = await elicitingClient(billedCfg, "accept");
assert("vps_order proceeds after an accept", !(await accepting3.call("vps_order", { cart_id: CART, expected_total: 27.95, confirm: true })).isError && posts(/checkout$/).length === 1);
mockFetch([on("POST", /\/snapshot$/, { id: "snap" })]);
assert("a client without elicitation proceeds on confirm alone", !(await billed.call("cloud_snapshot", { project: "p", kind: "volume", id: "v1", snapshot_name: "n", confirm: true })).isError && posts(/snapshot/).length === 1);

{
  mockFetch([on("POST", /\/snapshot$/, { id: "snap" })]);
  const us = new McpServer({ name: "ovh-mcp", version: "test" });
  registerAllTools(us, billedCfg, {});
  const [x, y] = InMemoryTransport.createLinkedPair();
  const uc = new Client({ name: "t", version: "1" }, { capabilities: { elicitation: { url: {} } } });
  await Promise.all([us.connect(x), uc.connect(y)]);
  const r = (await uc.callTool({ name: "cloud_snapshot", arguments: { project: "p", kind: "volume", id: "v1", snapshot_name: "n", confirm: true } })) as { isError?: boolean };
  assert("a URL-only elicitation client is treated as unsupported, so confirm alone proceeds", !r.isError && posts(/snapshot/).length === 1);
  await uc.close();
}

// 7. FinOps pure functions.
const an = detectAnomalies([{ month: "2026-05", net: 100 }, { month: "2026-06", net: 110 }, { month: "2026-07", net: 90 }, { month: "2026-08", net: 160 }, { month: "2026-09", net: 104 }]);
assert("anomaly: a month far above the median of the three before is flagged", an.length === 1 && an[0]!.month === "2026-08" && an[0]!.baseline === 100 && an[0]!.percent === 60);
assert("anomaly: months without a bill count as zero", detectAnomalies([{ month: "2026-01", net: 100 }, { month: "2026-02", net: 100 }, { month: "2026-03", net: 100 }, { month: "2026-07", net: 20 }]).some((x) => x.month === "2026-07" && x.baseline === 0));
assert("anomaly: a small absolute rise stays quiet", detectAnomalies([{ month: "2026-01", net: 2 }, { month: "2026-02", net: 2 }, { month: "2026-03", net: 2 }, { month: "2026-04", net: 5 }]).length === 0);
const now = Date.parse("2026-11-29T00:00:00Z");
const svc = (b: Record<string, unknown>) => ({ resource: { displayName: "example.org", product: { name: "domain" } }, billing: b });
assert("renewal: manual renew inside the window lapses", renewalRisk("1", svc({ expirationDate: "2026-12-10T00:00:00Z", renew: { current: { mode: "manual" } } }), now, 30)?.risk === "lapses");
assert("renewal: a pending termination wins", renewalRisk("1", svc({ expirationDate: "2026-12-10T00:00:00Z", renew: { current: { mode: "automatic" } }, lifecycle: { current: { pendingActions: ["terminateAtExpirationDate"] } } }), now, 30)?.risk === "terminates");
assert("renewal: a scheduled termination date wins even when expiry is far", renewalRisk("1", svc({ expirationDate: "2027-06-01T00:00:00Z", lifecycle: { current: { pendingActions: ["terminate"], terminationDate: "2026-12-01T00:00:00Z" } } }), now, 30)?.risk === "terminates");
assert("renewal: a commitment that cancels the service is a termination", renewalRisk("1", svc({ expirationDate: "2027-06-01T00:00:00Z", engagement: { endDate: "2026-12-15", endRule: { strategy: "CANCEL_SERVICE" } } }), now, 30)?.risk === "terminates");
assert("renewal: a commitment end is reported", renewalRisk("1", svc({ expirationDate: "2027-06-01T00:00:00Z", engagement: { endDate: "2026-12-20" } }), now, 30)?.risk === "engagement_ends");
assert("renewal: outside the window is ignored", renewalRisk("1", svc({ expirationDate: "2027-06-01T00:00:00Z", renew: { current: { mode: "manual" } } }), now, 30) === undefined);

// 8. FinOps tools end to end, with structured output.
mockFetch([
  on("GET", "/me/consumption/usage/forecast", [{ price: { value: 40, currencyCode: "EUR" }, elements: [{ planFamily: "vps", price: { value: 30 } }, { planFamily: "domain", price: { value: 10 } }] }]),
  on("GET", "/cloud/project", ["p"]),
  on("GET", "/cloud/project/p/usage/current", { totalPrice: { value: 12.345, currencyCode: "EUR" } }),
  on("GET", "/cloud/project/p/usage/forecast", { totalPrice: { value: 30.1, currencyCode: "EUR" }, usableCredits: { totalCredit: 5 } }),
  on("GET", "/services", [11, 12, 13]),
  on("GET", "/services/13", { status: 403, body: { message: "no" } }),
  on("GET", "/services/11", svc({ expirationDate: new Date(Date.now() + 5 * 86400000).toISOString(), renew: { current: { mode: "manual" } } })),
  on("GET", "/services/12", svc({ expirationDate: new Date(Date.now() + 200 * 86400000).toISOString(), renew: { current: { mode: "automatic" } } })),
]);
const fcRaw = (await (async () => {
  const server = new McpServer({ name: "ovh-mcp", version: "test" });
  registerAllTools(server, cfgWith(), {});
  const [x, y] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(x), c.connect(y)]);
  const fc = await c.callTool({ name: "cost_forecast", arguments: {} });
  const rn = await c.callTool({ name: "renewals", arguments: {} });
  return { fc, rn };
})());
const fc = fcRaw.fc.structuredContent as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
assert("cost_forecast returns structured content with account and project forecasts", fc.accountForecast === 40 && fc.projects[0].forecast === 30.1 && fc.projects[0].current === 12.35 && fc.projects[0].credits === 5);
assert("cost_forecast ranks the plan families", fc.topFamilies[0].family === "vps");
mockFetch([on("GET", "/me/consumption/usage/forecast", [{ price: { value: 100, currencyCode: "EUR" }, elements: [] }]), on("GET", "/cloud/project", { status: 403, body: { message: "no" } })]);
const fcDenied = json((await full.call("cost_forecast", {})).text);
assert("cost_forecast says when the project list could not be read", fcDenied.partial === true && fcDenied.accountForecast === 100 && fcDenied.notes.some((n: string) => n.includes("missing, not zero")));
const rn = fcRaw.rn.structuredContent as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
assert("renewals returns the lapsing service only, as structured content", rn.atRisk.length === 1 && rn.atRisk[0].risk === "lapses" && rn.scanned === 3);
assert("renewals names a service it could not read instead of hiding it", rn.failed?.[0]?.id === "13");

const plan4 = (code: string, price: number) => ({ planCode: code, product: "x", invoiceName: code, pricings: [{ mode: "default", capacities: ["renew"], price }] });
mockFetch([
  on("GET", "/order/catalog/public/vps", (r) => { const sub = new URL(r.url).searchParams.get("ovhSubsidiary"); return sub === "PL" ? { status: 500, body: { message: "x" } } : { locale: { currencyCode: sub === "GB" ? "GBP" : "EUR" }, plans: [plan4("vps-2027-model1", sub === "DE" ? 500000000 : 600000000), plan4("vps-legacy-1", 1)], products: [] }; }),
  on("GET", "/vps/order/rule/datacenter", (r) => ({ datacenters: [{ datacenter: "GRA", status: "available" }, { datacenter: new URL(r.url).searchParams.get("planCode") === "vps-2027-model1" ? "BHS" : "SGP", status: "out-of-stock" }] })),
]);
const cmp = json((await full.call("vps_price_compare", { subsidiaries: ["FR", "DE", "GB", "PL"] })).text);
assert("price compare sorts cheapest first per currency and skips legacy plans", cmp.plans.length === 1 && cmp.plans[0].prices[0].subsidiary === "DE" && cmp.plans[0].prices[0].monthly === 5);
assert("price compare names an unavailable subsidiary instead of failing", cmp.unavailable[0] === "PL");
const stock = json((await full.call("vps_stock_watch", { subsidiary: "FR" })).text);
assert("stock watch covers every current plan in one call", stock.plans.length === 1 && stock.plans[0].available[0] === "GRA" && stock.plans[0].outOfStock[0] === "BHS");

{
  const ps = new McpServer({ name: "ovh-mcp", version: "test" });
  registerAllTools(ps, cfgWith(), {});
  const [x, y] = InMemoryTransport.createLinkedPair();
  const pc2 = new Client({ name: "t", version: "1" });
  await Promise.all([ps.connect(x), pc2.connect(y)]);
  const seen: Array<{ progress: number; total?: number }> = [];
  await pc2.callTool({ name: "vps_stock_watch", arguments: { subsidiary: "FR" } }, undefined, { onprogress: (p) => void seen.push(p) });
  assert("vps_stock_watch reports progress when the client asks for it", seen.length === 1 && seen[0]!.progress === 1 && seen[0]!.total === 1);
  await pc2.close();
}
mockFetch([
  on("GET", "/vps", ["vps-a", "vps-b"]),
  on("GET", "/vps/vps-a/automatedBackup", { state: "enabled" }),
  on("GET", "/vps/vps-a/automatedBackup/restorePoints", ["2026-11-28T03:00:00Z"]),
  on("GET", "/cloud/project", ["p"]),
  on("GET", "/cloud/project/p/instance", [{ id: "00000001-0000-4000-8000-000000000000", name: "web" }, { id: "00000002-0000-4000-8000-000000000000", name: "web2" }, { id: "00000003-0000-4000-8000-000000000000", name: "db" }]),
  on("GET", "/cloud/project/p/snapshot", (r) => { const id = new URL(r.url).searchParams.get("instanceId"); return id === "00000002-0000-4000-8000-000000000000" ? [{ name: "web2-nightly", status: "active" }] : id === "00000003-0000-4000-8000-000000000000" ? { status: 403, body: { message: "no" } } : id === "00000001-0000-4000-8000-000000000000" ? [{ name: "web-broken", status: "killed" }] : []; }),
  on("GET", "/cloud/project/p/volume", [{ id: "v1", name: "data" }, { id: "v2", name: "logs" }]),
  on("GET", "/cloud/project/p/volume/snapshot", [{ volumeId: "v1", status: "error" }, { volumeId: "v2", status: "available" }]),
]);
const bk = json((await full.call("backups_overview", {})).text);
assert("a killed instance snapshot and an errored volume snapshot protect nothing", bk.unprotected.includes("cloud_instance web") && bk.unprotected.includes("volume data") && bk.protected.some((x: { name: string }) => x.name === "logs"));
assert("backups_overview lists the unprotected VPS, instance and volume", bk.checked === 7 && ["vps vps-b", "cloud_instance web", "volume data"].every((x) => bk.unprotected.includes(x)) && !bk.unprotected.includes("vps vps-a"));
assert("a snapshot of web2 never protects web", bk.protected.some((x: { name: string }) => x.name === "web2") && !bk.protected.some((x: { name: string }) => x.name === "web"));
assert("an instance whose snapshots cannot be read is unknown, not protected", bk.unknown?.[0] === "cloud_instance db" && !bk.protected.some((x: { name: string }) => x.name === "db"));

mockFetch([
  on("GET", "/vps", ["vps-a"]),
  on("GET", "/vps/vps-a/automatedBackup", { status: 403, body: { message: "no" } }),
  on("GET", "/cloud/project", ["p"]),
  on("GET", "/cloud/project/p/instance", []),
  on("GET", "/cloud/project/p/volume", [{ id: "v1", name: "production" }]),
  on("GET", "/cloud/project/p/volume/snapshot", { status: 403, body: { message: "no" } }),
]);
const bk2 = json((await full.call("backups_overview", {})).text);
assert("unreadable backup state is unknown, never unprotected", bk2.unprotected.length === 0 && bk2.unknown.includes("vps vps-a") && bk2.unknown.includes("volume production"));
mockFetch([on("GET", "/vps", ["fresh"]), on("GET", "/vps/fresh/automatedBackup", { state: "enabled" }), on("GET", "/vps/fresh/automatedBackup/restorePoints", []), on("GET", "/cloud/project", [])]);
const fresh = json((await full.call("backups_overview", {})).text);
assert("backups enabled but no restore point yet is not protection", fresh.unprotected.includes("vps fresh"));
mockFetch([on("GET", "/vps", []), on("GET", "/cloud/project/p/instance", { status: 403, body: { message: "no" } }), on("GET", "/cloud/project/p/volume", [])]);
const bk3 = json((await full.call("backups_overview", { project: "p" })).text);
assert("an unreadable instance list makes the backup report partial, not empty and clean", bk3.partial === true && bk3.unreadable.includes("instances of p"));
mockFetch([on("GET", "/vps", []), on("GET", /\/cloud\/project\/gone\//, { status: 404, body: { message: "not found" } })]);
assert("a project that cannot be found is partial, never a clean empty report", json((await full.call("backups_overview", { project: "gone" })).text).partial === true);
mockFetch([on("GET", "/vps", []), on("GET", "/cloud/project", Array.from({ length: 11 }, (_, i) => `q${i}`)), on("GET", /\/instance$|\/volume$|\/volume\/snapshot$/, [])]);
assert("backups_overview says when it skipped projects past the tenth", json((await full.call("backups_overview", { limit: 500 })).text).truncated.includes("projects 10 of 11"));
mockFetch([on("GET", "/vps", []), on("GET", "/cloud/project/p/instance", Array.from({ length: 3 }, (_, i) => ({ id: `0000000${i}-0000-4000-8000-000000000000`, name: `n${i}` }))), on("GET", "/cloud/project/p/snapshot", []), on("GET", "/cloud/project/p/volume", []), on("GET", "/cloud/project/p/volume/snapshot", [])]);
const bk4 = json((await full.call("backups_overview", { project: "p", limit: 2 })).text);
assert("backups_overview says when it checked only part of the instances", bk4.checked === 2 && bk4.truncated.includes("2 of 3"));
mockFetch([
  on("GET", "/me/bill", ["b1", "b2", "b3", "b4"]),
  on("GET", "/me/bill/b1", { billId: "b1", date: "2026-07-05", priceWithoutTax: { value: 100, currencyCode: "EUR" } }),
  on("GET", "/me/bill/b2", { status: 403, body: { message: "no" } }),
  on("GET", "/me/bill/b3", { status: 403, body: { message: "no" } }),
  on("GET", "/me/bill/b4", { billId: "b4", date: "2026-10-05", priceWithoutTax: { value: 20, currencyCode: "EUR" } }),
]);
const partial = json((await full.call("cost_anomalies", {})).text);
assert("cost_anomalies says when bills could not be read", partial.partial === true && partial.warning.includes("2 bill"));

{
  const leanAfter = await client(cfgWith(), { OVH_MCP_TOOLS: "lean" });
  const stillFull = json((await full.call("tool_search", { query: "kubernetes" })).text);
  assert("each server keeps its own tool index, so a later lean server does not change a full one", stillFull.tools.some((t: { name: string }) => t.name === "cloud_kube"));
  assert("a lean server searches only its own tools", !JSON.stringify(json((await leanAfter.call("tool_search", { query: "kubernetes" })).text)).includes("cloud_kube"));
  await leanAfter.close();
}

// 9. Tool search, resources, prompts, completions.
const found = json((await full.call("tool_search", { query: "dns records change" })).text);
assert("tool_search finds the DNS tools first", ["dns_plan", "dns_apply", "dns_records"].every((n) => found.tools.slice(0, 4).some((t: { name: string }) => t.name === n)));
assert("tool_search returns the read-only flag", found.tools.find((t: { name: string }) => t.name === "dns_plan").readOnly === true);
assert("tool_search says how to go on when nothing matches", json((await full.call("tool_search", { query: "zzqq" })).text).note.includes("ovh_request"));

mockFetch([
  on("GET", "/", { apis: [{ path: "/ip" }, { path: "/vps" }] }),
  on("GET", "/ip.json", { apis: [{ path: "/ip/{ip}/reverse", operations: [{ httpMethod: "GET", description: "List reverses", parameters: [{ paramType: "query", name: "ipReverse" }], responseType: "ip[]" }, { httpMethod: "POST", description: "Create a reverse", parameters: [{ paramType: "body", name: "ipReverse", dataType: "ip", required: true }, { paramType: "body", name: "reverse", dataType: "string", required: true }], responseType: "ip.ReverseIp" }] }, { path: "/ip/{ip}/game/{ipOnGame}/rule", operations: [{ httpMethod: "POST", description: "Add a game rule", parameters: [{ paramType: "body", name: "ports", dataType: "complexType.Range<long>", required: true }, { paramType: "body", name: "protocol", dataType: "string", required: true }] }] }, { path: "/ip/{ip}/pay", operations: [{ httpMethod: "POST", description: "Pay with a payment method", parameters: [{ paramType: "body", name: "paymentMethod", dataType: "ip.MoveCreation", required: true }] }] }, { path: "/ip/{ip}/move", operations: [{ httpMethod: "POST", description: "Move this IP", parameters: [{ paramType: "body", dataType: "ip.MoveCreation" }] }] }], models: { "complexType.Range<long>": { properties: { from: { type: "long" }, to: { type: "long" } } }, "ip.MoveCreation": { properties: { to: { type: "string", required: true }, nexthop: { type: "string" }, id: { type: "long", readOnly: true } } } } }),
]);
const sectionsOnly = json((await full.call("api_lookup", {})).text);
assert("api_lookup without a section lists the sections", sectionsOnly.sections.join() === "/ip,/vps");
const lk = json((await full.call("api_lookup", { section: "/ip", query: "reverse post" })).text);
assert("api_lookup finds the method, path and required body fields", lk.count === 1 && lk.operations[0].path === "/ip/{ip}/reverse" && lk.operations[0].body.join() === "ipReverse: ip,reverse: string");
const mv = json((await full.call("api_lookup", { section: "/ip", query: "move" })).text);
assert("api_lookup expands a body model, marks optional fields and drops read-only ones", mv.operations[0].body.join() === "to: string,nexthop?: string");
assert("a named sole body parameter keeps its wrapper name", json((await full.call("api_lookup", { section: "/ip", query: "pay payment" })).text).operations[0].body.join() === "paymentMethod: ip.MoveCreation");
const game = json((await full.call("api_lookup", { section: "/ip", query: "game rule" })).text);
assert("api_lookup keeps every body field when the body has several, even when one is a model", game.operations[0].body.join() === "ports: complexType.Range<long>,protocol: string");
assert("api_lookup is unsigned: no credential header is sent", sent.every((s) => !s.headers["X-Ovh-Signature"]));
assert("an unknown section lists the valid ones instead of failing", json((await full.call("api_lookup", { section: "/nope", query: "x" })).text).note.includes("Unknown section"));

const raw = new McpServer({ name: "ovh-mcp", version: "test" });
registerAllTools(raw, cfgWith(), {});
const [r1, r2] = InMemoryTransport.createLinkedPair();
const rc = new Client({ name: "t", version: "1" });
await Promise.all([raw.connect(r1), rc.connect(r2)]);
const res = await rc.listResources();
const tpls = await rc.listResourceTemplates();
assert("the safety guide is a resource", res.resources.some((r) => r.uri === "ovh://guide/safety"));
assert("VPS plans are a resource template", tpls.resourceTemplates.some((t) => t.uriTemplate === "ovh://catalog/vps/{subsidiary}"));
const guide = await rc.readResource({ uri: "ovh://guide/safety" });
assert("the safety guide names every guard", String((guide.contents[0] as { text: string }).text).includes("OVH_MCP_ALLOW_BILLED") && String((guide.contents[0] as { text: string }).text).includes("elicitation"));
mockFetch([on("GET", "/order/catalog/public/vps", { locale: { currencyCode: "EUR" }, plans: [plan4("vps-2027-model1", 500000000)], products: [] })]);
const cat = await rc.readResource({ uri: "ovh://catalog/vps/DE" });
assert("the VPS template reads the public catalog for that subsidiary", JSON.parse(String((cat.contents[0] as { text: string }).text)).plans[0].monthly.noCommitment === 5 && sent.some((s) => s.url.includes("ovhSubsidiary=DE")));
const comp = await rc.complete({ ref: { type: "ref/resource", uri: "ovh://catalog/vps/{subsidiary}" }, argument: { name: "subsidiary", value: "d" } });
assert("subsidiary completion suggests DE", comp.completion.values.includes("DE"));
const prompts = await rc.listPrompts();
assert("three prompts: provision_vps, monthly_cost_review, dns_change", ["provision_vps", "monthly_cost_review", "dns_change"].every((n) => prompts.prompts.some((p) => p.name === n)));
{
  const leanServer = new McpServer({ name: "ovh-mcp", version: "test" });
  registerAllTools(leanServer, cfgWith(), { OVH_MCP_TOOLS: "lean" });
  const [l1, l2] = InMemoryTransport.createLinkedPair();
  const lean = new Client({ name: "t", version: "1" });
  await Promise.all([leanServer.connect(l1), lean.connect(l2)]);
  const toolNames = new Set((await lean.listTools()).tools.map((t) => t.name));
  const leanPrompts = await lean.listPrompts().then((r) => r.prompts, () => [] as Array<{ name: string }>);
  const named: Record<string, string[]> = { provision_vps: ["vps_datacenters", "vps_quote", "vps_order"], monthly_cost_review: ["cost_forecast", "cost_anomalies", "renewals", "infra_audit"], dns_change: ["dns_plan", "dns_apply"] };
  assert("lean mode offers only prompts whose tools it has", leanPrompts.every((p) => (named[p.name] ?? []).every((n) => toolNames.has(n))) && !leanPrompts.some((p) => p.name === "dns_change"));
  await lean.close();
}
const pv = await rc.getPrompt({ name: "provision_vps", arguments: { plan_code: "vps-2027-model2", subsidiary: "DE" } });
assert("provision_vps tells the agent to stop for an explicit yes before ordering", String((pv.messages[0]!.content as { text: string }).text).includes("wait for my explicit yes"));
const pc = await rc.complete({ ref: { type: "ref/prompt", name: "provision_vps" }, argument: { name: "subsidiary", value: "f" } });
assert("prompt argument completion works", pc.completion.values.includes("FR"));
await rc.close();
await full.close();

done("superpowers");
