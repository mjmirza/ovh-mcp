// Proves the schema check can fail: each known-bad request must be rejected, each good one passed.
// The bad cases are the counterexamples found when the first version of the check was attacked.
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Rec = { method: string; api: "v1" | "v2"; path: string; query?: string[]; body?: unknown };
const cases: Array<{ name: string; expect: "fail" | "pass"; recs: Rec[] }> = [
  { name: "required body field missing", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { description: "x" } }] },
  { name: "v2 whole-body model missing required fields", expect: "fail", recs: [{ method: "POST", api: "v2", path: "/iam/policy", body: { name: "x" } }] },
  { name: "inherited name used as a field", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "DE", toString: 1 } }] },
  { name: "unknown field", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "DE", bogus: true } }] },
  { name: "enum value not allowed", expect: "fail", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { ovhSubsidiary: "XX" } }] },
  { name: "required query parameter missing", expect: "fail", recs: [{ method: "GET", api: "v1", path: "/order/catalog/public/vps" }] },
  { name: "undeclared query parameter", expect: "fail", recs: [{ method: "GET", api: "v1", path: "/vps", query: ["x"] }] },
  { name: "method not on the literal route", expect: "fail", recs: [{ method: "PUT", api: "v1", path: "/dedicated/server/log" }] },
  { name: "route does not exist", expect: "fail", recs: [{ method: "DELETE", api: "v1", path: "/definitely-not-a-route.json" }] },
  { name: "a good request hides no earlier bad one", expect: "fail", recs: [
    { method: "POST", api: "v1", path: "/order/cart", body: { "description,ovhSubsidiary": 1 } },
    { method: "POST", api: "v1", path: "/order/cart", body: { description: "x", ovhSubsidiary: "DE" } },
  ] },
  { name: "valid cart creation passes", expect: "pass", recs: [{ method: "POST", api: "v1", path: "/order/cart", body: { description: "x", ovhSubsidiary: "DE" } }] },
  { name: "valid catalog read passes", expect: "pass", recs: [{ method: "GET", api: "v1", path: "/order/catalog/public/vps", query: ["ovhSubsidiary"] }] },
];

let ok = 0;
for (const c of cases) {
  const file = join(tmpdir(), `ovh-mcp-proof-${process.pid}.jsonl`);
  writeFileSync(file, c.recs.map((r) => JSON.stringify({ query: [], ...r, body: r.body === undefined ? "" : JSON.stringify(r.body) })).join("\n") + "\n");
  const run = spawnSync("npx", ["tsx", "test/schema-conformance.ts"], { env: { ...process.env, SCHEMA_RECORDS: file }, encoding: "utf8" }); // BESTPRACTICE_OK: each case needs its own record file, so the runs are sequential
  rmSync(file, { force: true });
  const got = run.status === 0 ? "pass" : run.status === 1 ? "fail" : "crash";
  const good = got === c.expect;
  if (good) ok++;
  process.stdout.write(`${good ? "OK  " : "FAIL"} ${c.name} (expected ${c.expect}, got ${got})\n`);
}
process.stdout.write(`\n${ok}/${cases.length} schema-check proof cases passed\n`);
process.exit(ok === cases.length ? 0 : 1);
