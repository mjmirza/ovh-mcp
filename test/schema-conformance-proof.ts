// Proves the schema check can fail: each known-bad request must be rejected, each good one passed.
// The bad cases are the counterexamples found in five rounds of attacking the check.
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Rec = { method: string; api: "v1" | "v2"; path: string; query?: Array<[string, string]>; body?: unknown };
const cases: Array<{ name: string; expect: "fail" | "pass"; recs: Rec[] }> = [
  { name: "required body field missing", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { description: "x" } }] },
  { name: "v2 whole-body model missing required fields", expect: "fail", recs: [{ method: "POST", api: "v2", path: "/iam/policy", body: { name: "x" } }] },
  { name: "inherited name used as a field", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "DE", toString: 1 } }] },
  { name: "unknown field", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "DE", bogus: true } }] },
  { name: "enum value not allowed", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "XX" } }] },
  { name: "required query parameter missing", expect: "fail", recs: [{ method: "GET", api: "v1", path: "/order/catalog/public/vps" }] },
  { name: "undeclared query parameter", expect: "fail", recs: [{ method: "GET", api: "v1", path: "/vps", query: [["x", "1"]] }] },
  { name: "method not on the literal route", expect: "fail", recs: [{ method: "PUT", api: "v1", path: "/dedicated/server/log" }] },
  { name: "route does not exist", expect: "fail", recs: [{ method: "DELETE", api: "v1", path: "/definitely-not-a-route.json" }] },
  { name: "a good request hides no earlier bad one", expect: "fail", recs: [
    { method: "POST", api: "v1", path: "/order/cart", body: { "description,ovhSubsidiary": 1 } },
    { method: "POST", api: "v1", path: "/order/cart", body: { description: "x", ovhSubsidiary: "DE" } },
  ] },
  { name: "null for a field that cannot be null", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: null } }] },
  { name: "whole body null", expect: "fail", recs: [{ method: "POST", api: "v2", path: "/iam/policy", body: null }] },
  { name: "bad enum in a query value", expect: "fail", recs: [{ method: "GET", api: "v1", path: "/order/catalog/public/vps", query: [["ovhSubsidiary", "XX"]] }] },
  { name: "path id of the wrong type", expect: "fail", recs: [{ method: "DELETE", api: "v1", path: "/domain/zone/example.com/record/not-a-number" }] },
  { name: "malformed datetime", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "DE", expire: "not-a-date" } }] },
  { name: "unlisted .json path is not a schema document", expect: "fail", recs: [{ method: "GET", api: "v1", path: "/bogus.json" }] },
  { name: "nothing captured is not a pass", expect: "fail", recs: [] },
  { name: "an enum checked against the route's own section", expect: "fail", recs: [{ method: "PUT", api: "v1", path: "/freefax/0033123456789/voicemail", body: { redirectionEmails: [{ type: "transcript" }] } }] },
  { name: "impossible calendar date", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "DE", expire: "2026-02-30T00:00:00Z" } }] },
  { name: "impossible date in a query", expect: "fail", recs: [{ method: "GET", api: "v1", path: "/me/carbonCalculator/hasInvoice", query: [["date", "2026-99-99"]] }] },
  { name: "IPv4 block with an IPv6 prefix length", expect: "fail", recs: [{ method: "DELETE", api: "v1", path: "/vps/x/backupftp/access/192.0.2.1%2F128" }] },
  { name: "long outside the 64-bit range", expect: "fail", recs: [{ method: "DELETE", api: "v1", path: "/domain/zone/example.com/record/10000000000000000000000000000000000000000" }] },
  { name: "a v1 section name is not a v2 schema document", expect: "fail", recs: [{ method: "GET", api: "v1", path: "/vps" }, { method: "GET", api: "v2", path: "/vps.json" }] },
  { name: "timezone offset out of range", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "DE", expire: "2026-12-31T23:59:59+99:99" } }] },
  { name: "offset minutes of 60", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "DE", expire: "2026-12-31T23:59:59+00:60" } }] },
  { name: "a real offset passes", expect: "pass", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "DE", expire: "2026-12-31T23:59:59+05:30" } }] },
  { name: "a numeric enum sent as a string", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/freefax/new", body: { quantity: "10" } }] },
  { name: "a numeric enum sent as a number passes", expect: "pass", recs: [{ method: "POST", api: "v1", path: "/order/freefax/new", body: { quantity: 10 } }] },
  { name: "bare date where the schema says datetime passes, as OVHcloud accepts it", expect: "pass", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "DE", expire: "2026-12-31" } }] },
  { name: "valid cart creation passes", expect: "pass", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { description: "x", ovhSubsidiary: "DE" } }] },
  { name: "valid catalog read passes", expect: "pass", recs: [{ method: "GET", api: "v1", path: "/order/catalog/public/vps", query: [["ovhSubsidiary", "DE"]] }] },
];

let ok = 0;
for (const c of cases) {
  const file = join(tmpdir(), `ovh-mcp-proof-${process.pid}.jsonl`);
  writeFileSync(file, c.recs.map((r) => JSON.stringify({ query: [], ...r, body: r.body === undefined ? "" : JSON.stringify(r.body) }) + "\n").join(""));
  const run = spawnSync("npx", ["tsx", "test/schema-conformance.ts"], { env: { ...process.env, SCHEMA_RECORDS: file }, encoding: "utf8" }); // BESTPRACTICE_OK: each case needs its own record file, so the runs are sequential
  rmSync(file, { force: true });
  const got = run.status === 0 ? "pass" : run.status === 1 ? "fail" : "crash";
  const good = got === c.expect;
  if (good) ok++;
  process.stdout.write(`${good ? "OK  " : "FAIL"} ${c.name} (expected ${c.expect}, got ${got})\n`);
}
process.stdout.write(`\n${ok}/${cases.length} schema-check proof cases passed\n`);
process.exit(ok === cases.length ? 0 : 1);
