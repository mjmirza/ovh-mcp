// Fan-out and token budget. List tools turn OVH id lists into details with a cap and bounded
// concurrency, and the tool list plus common answers stay small. Fails on regressions.
import { MAX_IN_FLIGHT_PER_KEY } from "../src/http.js";
import { formatResult } from "../src/format.js";
import { assert, cfgWith, client, done, mockFetch, on, peakInFlight, sent } from "./helpers.js";

const ids = Array.from({ length: 120 }, (_, i) => `vps-${i}.vps.ovh.net`);
mockFetch([
  on("GET", "/vps", ids),
  on("GET", /^\/vps\/vps-7\.vps\.ovh\.net$/, { status: 500, body: { class: "Server::InternalServerError", message: "boom" } }),
  on("GET", /^\/vps\/[^/]+$/, (r) => ({ name: r.path.split("/")[2], displayName: "web", state: "running", zone: "Region OpenStack: os-de1", model: { name: "vps-2027-model4", vcore: 8, memory: 24576, disk: 200, offer: "VPS", availableOptions: Array(30).fill("x"), datacenter: Array(20).fill("DE") }, monitoringIpBlocks: Array(10).fill("1.2.3.4/32"), cluster: "x", keymap: null })),
  on("GET", /\/ips$/, ["1.2.3.4"]),
], 15);
const c = await client(cfgWith());
const r = await c.call("vps_list");
const parsed = JSON.parse(r.text.split("\n")[0]!) as { total: number; items: Array<Record<string, unknown>>; failed?: Array<{ id: string; error: string }>; truncated?: string };
assert("fan-out: total counts every id", parsed.total === 120);
assert("fan-out: details stop at the default cap of 50", parsed.items.length + (parsed.failed?.length ?? 0) === 50);
assert("fan-out: one failing item is reported, not fatal", parsed.failed?.length === 1 && parsed.failed[0]!.id === "vps-7.vps.ovh.net" && parsed.failed[0]!.error.includes("query id"));
assert("fan-out: the truncation hint says how to get more", (parsed.truncated ?? "").includes("Showing 50 of 120"));
assert(`fan-out: never more than ${MAX_IN_FLIGHT_PER_KEY} requests in flight per credential (peak ${peakInFlight})`, peakInFlight <= MAX_IN_FLIGHT_PER_KEY && peakInFlight > 1);
assert("fan-out: compact items drop the heavy model fields", !r.text.includes("availableOptions") && !r.text.includes("monitoringIpBlocks") && r.text.includes('"vcore":8'));
process.stdout.write(`vps_list answer with 50 items: ${r.text.length} chars\n`);
assert("fan-out: a VPS answer of 50 items stays under 10500 chars", r.text.length < 10500);
const sentBefore = sent.length;
const r2 = await c.call("vps_list", { limit: 3 });
assert("fan-out: limit narrows the details fetched", (JSON.parse(r2.text.split("\n")[0]!) as { items: unknown[] }).items.length === 3 && sent.length - sentBefore === 1 + 3 * 2);

// The tool list itself, full and lean.
const tools = await c.tools();
const lean = await (await client(cfgWith(), { OVH_MCP_TOOLS: "lean" })).tools();
const fullChars = JSON.stringify(tools).length;
const leanChars = JSON.stringify(lean).length;
process.stdout.write(`tools=${tools.length} list=${fullChars} chars (about ${Math.round(fullChars / 4)} tokens). lean: tools=${lean.length} list=${leanChars} chars\n`);
// Budgets sit just above the measured size, so growth fails here first. Lower them, never raise casually.
// 2026-11-29: raised for 22 new tools and MCP annotations on every tool (about 100 chars each).
// 2026-12-05: raised for duplicate_override_reason on vps_order and ovh_request (about 300 chars).
assert("full tool list stays under 51800 chars", fullChars < 51800);
assert("lean tool list stays under 19050 chars", leanChars < 19050);
assert("lean keeps tool_search so an agent can find the rest", lean.some((t) => t.name === "tool_search"));
assert("lean keeps request, quote, order, the guarded writes and the insight tools", ["ovh_request", "vps_quote", "vps_order", "cloud_create_instance", "cloud_delete_instance", "contribute_or_report", "infra_map", "infra_audit", "spend_history"].every((n) => lean.some((t) => t.name === n)));
assert("lean drops the typed read shortcuts", !lean.some((t) => t.name === "vps_list"));
assert("no tool repeats its name as its title", tools.every((t) => t.title !== t.name));
assert("every tool has a description", tools.every((t) => (t.description ?? "").length > 20));
assert("tool names are unique", new Set(tools.map((t) => t.name)).size === tools.length);

// Compact view shape on a generic answer.
const fake = [{ id: "i1", name: "web", status: "ACTIVE", region: "GRA11", flavor: { name: "b3-8", vcpus: 2, ram: 8000, disk: 50, planCodes: { hourly: "x" }, quota: 9 }, image: { name: "Ubuntu 24.04", type: "linux", minDisk: 0 }, ipAddresses: [{ ip: "1.2.3.4", type: "public", version: 4 }], sshKey: null, operationIds: [] }];
const out = formatResult(fake, false);
assert("compact view keeps flavor size, drops its plan codes", out.includes('"flavor":{"name":"b3-8","vcpus":2,"ram":8000,"disk":50}') && !out.includes("planCodes"));
assert("compact view collapses IP objects to the address", out.includes('"ipAddresses":["1.2.3.4"]'));
assert("compact view drops null and empty fields", !out.includes("sshKey") && !out.includes("operationIds"));
assert("verbose returns everything", formatResult(fake, true).includes("planCodes"));
await c.close();

done("token-budget");
