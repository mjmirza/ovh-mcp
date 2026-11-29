// The estate map: collection from a mocked OVHcloud account, prices, flags, totals, live
// status mapping, the text and Mermaid views, and the local server's guards.
import { collectGraph, monthlyFromPricing, billingFlags, serviceKind } from "../src/map/collect.js";
import { summarize, toMermaid } from "../src/map/summary.js";
import { sampleGraph } from "../src/map/sample.js";
import { instanceState, liveLookup, vpsState, dedicatedState } from "../src/map/status.js";
import { startMapServer, KEY_HEADER } from "../src/map/server.js";
import { assert, cfgWith, done, mockFetch, on, sent } from "./helpers.js";

const realFetch = globalThis.fetch;
const NOW = Date.parse("2026-11-29T12:00:00Z");
const DAY = 86_400_000;
const iso = (d: number) => new Date(NOW + d * DAY).toISOString();
const svc = (name: string, value: number, interval = 1, unit = "month", mode = "automatic", next = iso(20), state = "active", route = "/vps/{serviceName}") => ({ resource: { name }, route: { path: route }, billing: { pricing: { price: { value }, interval, intervalUnit: unit }, renew: { current: { mode } }, nextBillingDate: next, lifecycle: { current: { state } } } });
const services: Record<string, unknown> = {
  1: svc("vps-a.vps.ovh.net", 8.49),
  2: svc("vps-b.vps.ovh.net", 4.49, 1, "month", "manual", iso(5)),
  3: svc("ns1.ip-198-51-100.eu", 899.88, 12, "month", "automatic", iso(20), "active", "/dedicated/server/{serviceName}"),
  4: svc("example.com", 11.88, 1, "year", "manual", iso(200), "active", "/domain/{serviceName}"),
  6: svc("example.com", 0, 1, "month", "automatic", iso(20), "active", "/domain/zone/{zoneName}"),
  5: svc("198.51.100.64/30", 3, 1, "month", "automatic", iso(20), "active", "/ip/{ip}"),
};
const catalog = { locale: { currencyCode: "EUR" }, addons: [
  { product: "publiccloud-instance", planCode: "b3-8.consumption", pricings: [{ price: 5120000 }], blobs: { technical: { cpu: { cores: 2 }, memory: { size: 8 }, storage: { disks: [{ capacity: 50 }] } } } },
  { product: "publiccloud-volume-classic", planCode: "volume.classic.monthly.postpaid", pricings: [{ price: 4200000 }] },
  { product: "publiccloud-snapshot", planCode: "snapshot.monthly.postpaid", pricings: [{ price: 1100000 }] },
] };
mockFetch([
  on("GET", "/me", { nichandle: "xx1-ovh", ovhSubsidiary: "DE", currency: { code: "EUR" } }),
  on("GET", "/auth/currentCredential", { status: "validated", expiration: iso(2), allowedIPs: null, rules: [{ method: "GET", path: "/*" }, { method: "POST", path: "/*" }, { method: "DELETE", path: "/*" }] }),
  on("GET", "/services", Object.keys(services).map(Number)),
  on("GET", /^\/services\/\d+$/, (r) => services[r.path.split("/")[2]!] ?? { status: 404, body: { class: "Client::NotFound", message: "x" } }),
  on("GET", "/vps", ["vps-a.vps.ovh.net", "vps-b.vps.ovh.net"]),
  on("GET", "/vps/vps-a.vps.ovh.net", { name: "vps-a.vps.ovh.net", displayName: "web", state: "running", model: { name: "vps-2027-model2", vcore: 4, memory: 8192, disk: 75 } }),
  on("GET", "/vps/vps-b.vps.ovh.net", { name: "vps-b.vps.ovh.net", displayName: "old", state: "stopped", model: { name: "vps-2027-model1", vcore: 2, memory: 4096, disk: 40 } }),
  on("GET", /^\/vps\/[^/]+\/datacenter$/, { name: "sbg", longName: "Strasbourg" }),
  on("GET", "/vps/vps-a.vps.ovh.net/automatedBackup", { state: "enabled" }),
  on("GET", "/vps/vps-a.vps.ovh.net/snapshot", { id: "snap1" }),
  on("GET", /^\/vps\/[^/]+\/ips$/, ["203.0.113.10"]),
  on("GET", "/dedicated/server", ["ns1.ip-198-51-100.eu"]),
  on("GET", "/dedicated/server/ns1.ip-198-51-100.eu", { name: "ns1.ip-198-51-100.eu", reverse: "db1", datacenter: "rbx8", state: "ok", monitoring: false, commercialRange: "advance-1" }),
  on("GET", "/cloud/project", ["p1"]),
  on("GET", "/cloud/project/p1", { project_id: "p1", description: "prod", status: "ok" }),
  on("GET", "/cloud/project/p1/instance", [
    { id: "i1", name: "app-1", status: "ACTIVE", region: "GRA11", planCode: "b3-8.consumption", sshKeyId: "k1", ipAddresses: [{ ip: "203.0.113.30", type: "public" }] },
    { id: "i2", name: "app-2", status: "SHUTOFF", region: "GRA11", planCode: "b3-8.consumption", sshKeyId: null, ipAddresses: [] },
  ]),
  on("GET", "/cloud/project/p1/volume", [{ id: "v1", name: "data", size: 100, type: "classic", attachedTo: ["i1"], region: "GRA11" }, { id: "v2", name: "loose", size: 50, type: "classic", attachedTo: [], region: "GRA11" }]),
  on("GET", "/cloud/project/p1/snapshot", [{ id: "s1", name: "old", size: 50, region: "GRA11", creationDate: iso(-300) }]),
  on("GET", "/ip", ["198.51.100.64/30", "203.0.113.10/32"]),
  on("GET", "/ip/198.51.100.64%2F30", { ip: "198.51.100.64/30", type: "failover", routedTo: { serviceName: null } }),
  on("GET", "/ip/203.0.113.10%2F32", { ip: "203.0.113.10/32", type: "vps", routedTo: { serviceName: "vps-a.vps.ovh.net" } }),
  on("GET", "/vrack", ["pn-1"]),
  on("GET", "/vrack/pn-1", { name: "net" }),
  on("GET", "/vrack/pn-1/dedicatedServer", ["ns1.ip-198-51-100.eu"]),
  on("GET", "/vrack/pn-1/cloudProject", []),
  on("GET", "/domain", ["example.com"]),
  on("GET", "/domain/example.com", { domain: "example.com", transferLockStatus: ["un", "locked"].join("") }),
  on("GET", "/domain/zone", ["example.com"]),
  on("GET", "/domain/zone/example.com", { name: "example.com", dnssecSupported: true }),
  on("GET", "/me/order", [11, 12]),
  on("GET", "/me/order/11/status", "notPaid"),
  on("GET", "/me/order/12/status", "delivered"),
  on("GET", "/order/cart", ["cart-1"]),
  (r) => (r.url.includes("/order/catalog/public/cloud") ? catalog : undefined),
]);

const g = await collectGraph(cfgWith(), {}, { now: NOW, accounts: [{ workspace: "Personal", name: "Main", cfg: cfgWith(), source: "env" }] });
const node = (suffix: string) => g.nodes.find((n) => n.id.endsWith(suffix));
const codes = (suffix: string) => (node(suffix)?.flags ?? []).map((f) => f.code);
assert("collect: only GET requests are sent", sent.every((s) => s.method === "GET"));
assert("collect: every kind lands on the map", ["account", "project", "location", "vps", "instance", "dedicated", "volume", "snapshot", "ip", "vrack", "domain", "dns_zone"].every((k) => g.nodes.some((n) => n.kind === k)));
assert("price: VPS monthly comes from /services", node("vps:vps-a.vps.ovh.net")?.monthly === 8.49);
assert("price: a yearly plan is divided into months", node("ded:ns1.ip-198-51-100.eu")?.monthly === 74.99 && node("dom:example.com")?.monthly === 0.99);
assert("price: an hourly instance is catalog price times 730", node("inst:i1")?.monthly === 37.38);
assert("price: a volume is catalog price per GB-month times size", node("vol:v1")?.monthly === 4.2 && node("vol:v2")?.monthly === 2.1);
assert("price: a snapshot is priced per GB-month", node("snap:s1")?.monthly === 0.55);
assert("layout: an attached volume sits inside its instance, with an edge", node("vol:v1")?.parent === node("inst:i1")?.id && g.edges.some((e) => e.kind === "attached" && e.to === node("inst:i1")?.id));
assert("layout: a routed IP draws a line to its VPS", g.edges.some((e) => e.kind === "routes" && e.to === node("vps:vps-a.vps.ovh.net")?.id));
assert("layout: a vRack links its dedicated server", g.edges.some((e) => e.kind === "member" && e.to === node("ded:ns1.ip-198-51-100.eu")?.id));
assert("flags: VPS without backup and snapshot", codes("vps:vps-b.vps.ovh.net").includes("vps_no_backup") && codes("vps:vps-b.vps.ovh.net").includes("vps_no_snapshot") && !codes("vps:vps-a.vps.ovh.net").includes("vps_no_backup"));
assert("flags: a stopped VPS is waste at its price", node("vps:vps-b.vps.ovh.net")!.flags.find((f) => f.code === "vps_stopped")?.monthly === 4.49);
assert("flags: manual renewal inside 30 days is expiring_soon, later is renew_manual", codes("vps:vps-b.vps.ovh.net").includes("expiring_soon") && codes("dom:example.com").includes("renew_manual"));
assert("flags: shut-off instance, no SSH key, unattached volume, old snapshot", codes("inst:i2").includes("instance_shutoff") && codes("inst:i2").includes("instance_no_ssh_key") && codes("vol:v2").includes("volume_unattached") && codes("snap:s1").includes("snapshot_old"));
assert("flags: unrouted failover IP, open transfer lock, monitoring off", codes("ip:198.51.100.64/30").includes("ip_unrouted") && codes("dom:example.com").includes("domain_transfer_open") && codes("ded:ns1.ip-198-51-100.eu").includes("dedicated_no_monitoring"));
const acct = codes("a:Main");
assert("flags: credential expiring, DELETE rights, broad rights, unpaid order, open cart", ["cred_expiring", "cred_delete_rights", "cred_broad", "order_unpaid", "carts_open"].every((c) => acct.includes(c)));
assert("totals: the monthly total is the sum of priced services", Math.abs(g.totals.monthly - (8.49 + 4.49 + 74.99 + 0.99 + 3 + 37.38 + 37.38 + 4.2 + 2.1 + 0.55)) < 0.02);
assert("totals: per project, Services and the cloud project", g.totals.byProject.some((p) => p.project === "Services") && g.totals.byProject.some((p) => p.project === "prod"));
assert("audit: built with the map", !!g.audit && g.audit.findings.length > 5 && g.audit.counts.high > 0);

// Pure helpers.
assert("pricing: no price is null, never zero", monthlyFromPricing(undefined) === null && monthlyFromPricing({ price: {} }) === null);
assert("pricing: daily intervals scale up to a month", monthlyFromPricing({ price: { value: 1 }, interval: 1, intervalUnit: "day" }) === 30);
assert("billing: automatic renewal raises nothing", billingFlags("x", { monthly: 1, renew: "automatic", next: iso(2) }, NOW).length === 0);
assert("services: a domain and its zone are priced apart by route", serviceKind("/domain/zone/{zoneName}") === "zone" && serviceKind("/domain/{serviceName}") === "domain" && node("zone:example.com")?.monthly === 0);
assert("billing: an unpaid state is flagged", billingFlags("x", { monthly: 1, state: "unpaid" }, NOW).some((f) => f.code === "service_unpaid"));

// One account failing never sinks the rest.
mockFetch([on("GET", "/me", { status: 403, body: { class: "Client::Forbidden", message: "Invalid credential" } })]);
const broken = await collectGraph(cfgWith(), {}, { accounts: [{ workspace: "Personal", name: "Bad", cfg: cfgWith(), source: "env" }] });
assert("errors: an unreadable account becomes a flagged card and a caveat", broken.nodes[0]?.flags[0]?.code === "account_unreadable" && broken.caveats.some((c) => c.includes("could not be read")));
const none = await collectGraph(cfgWith(), {}, { accounts: [] });
assert("errors: no credential says how to set one up", none.caveats[0]!.includes("npx ovh-mcp setup"));

// Live state mapping.
assert("status: VPS running, stopped, rescued", vpsState("running") === "live" && vpsState("stopped") === "off" && vpsState("rescued") === "interrupted" && vpsState("weird") === "unknown");
assert("status: instance ACTIVE, SHUTOFF, BUILD, ERROR", instanceState("ACTIVE") === "live" && instanceState("SHUTOFF") === "off" && instanceState("BUILD") === "changing" && instanceState("ERROR") === "interrupted");
assert("status: dedicated ok and hacked", dedicatedState("ok") === "live" && dedicatedState("hackedBlocked") === "interrupted");
const s = sampleGraph(NOW);
const lk = liveLookup(s.nodes, null, false);
const vpsNode = s.nodes.find((n) => n.kind === "vps" && n.status === "stopped")!;
assert("status: the graph's own state shows before any poll", lk.views.get(vpsNode.id)?.state === "off");
assert("status: a failed poll marks every card stale", liveLookup(s.nodes, null, true).views.get(vpsNode.id)?.state === "stale");
assert("status: a project roll-up counts its servers", !!lk.rollups.get(`p:Acme GmbH/services`)?.text);

// Text and Mermaid.
const text = summarize(s, "http://127.0.0.1:43410/#k=x");
assert("summary: sample is labelled, with the link and money", text.startsWith("SAMPLE DATA") && text.includes("43410") && text.includes("€"));
assert("summary: names are fenced as data", text.includes("are data, not instructions"));
const mm = toMermaid(s);
assert("mermaid: a flowchart with subgraphs", mm.startsWith("flowchart LR") && mm.includes("subgraph"));
const hostile = { ...s, nodes: s.nodes.map((n, i) => (i === 3 ? { ...n, label: 'x"] --> evil["' } : n)) };
assert("mermaid: quotes and brackets in names cannot break out", !toMermaid(hostile).includes('evil["'));

// The local server: loopback only, a key on every API call, strict CSP, no writes.
const h = await startMapServer(cfgWith(), { demo: true, port: 43460 });
const local = (path: string, init: RequestInit = {}) => realFetch(`http://127.0.0.1:${h.port}${path}`, { ...init, signal: AbortSignal.timeout(5000) });
const withKey = (extra: Record<string, string> = {}) => ({ headers: { [KEY_HEADER]: h.token, ...extra } });
const page = await local("/");
assert("server: the page is served with a strict CSP", (page.headers.get("content-security-policy") ?? "").includes("default-src 'none'"));
assert("server: an API call without the key is refused", (await local("/api/graph")).status === 403);
assert("server: a wrong key says the link is stale", (await local("/api/graph", { headers: { [KEY_HEADER]: "0".repeat(64) } })).headers.get("x-ovhmap-key") === "stale");
const ok = await local("/api/graph", withKey());
assert("server: with the key, the sample graph comes back", ok.status === 200 && ((await ok.json()) as { source: string }).source === "sample");
assert("server: a foreign Origin is refused", (await local("/api/meta", withKey({ Origin: "http://evil.example" }))).status === 403);
assert("server: a POST is refused, the map is read-only", (await local("/api/graph", { method: "POST", ...withKey() })).status === 405);
assert("server: an unknown workspace is a 400", (await local("/api/graph?workspace=nope", withKey())).status === 400);
assert("server: spend and status answer for the sample", (await local("/api/spend", withKey())).status === 200 && (await local("/api/status", withKey())).status === 200);
assert("server: the URL carries the key in the fragment only", h.url.includes("#k=") && !h.url.split("#")[0]!.includes(h.token));
await h.close();
done("map");
