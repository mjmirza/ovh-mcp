// Checks every request the tools build against OVHcloud's live official schema, writes included,
// without sending anything to OVHcloud. Run: npm run validate:schema
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkText, checkValue, loadSchemas, type ApiName, type Param, type Route } from "./schema-load.js";

type Logged = { host?: string; method: string; api: ApiName; path: string; query: Array<[string, string]>; body: string };


// test/http.ts tests the transport with made-up paths and query keys, so its requests are not tool requests.
const NOT_TOOL_SUITES = new Set(["test/http.ts"]);
const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
const suites = [...pkg.scripts["test:offline"].matchAll(/tsx (test\/[\w-]+\.ts)/g)].map((m) => m[1]).filter((f) => !NOT_TOOL_SUITES.has(f));

// SCHEMA_RECORDS feeds hand-made requests instead of the suites. test/schema-conformance-proof.ts uses it.
const fixed = process.env.SCHEMA_RECORDS;
if (fixed && !existsSync(fixed)) throw new Error(`SCHEMA_RECORDS file ${fixed} does not exist.`);
const log = fixed ?? join(tmpdir(), `ovh-mcp-schema-${process.pid}.jsonl`);
if (!fixed) rmSync(log, { force: true });
for (const suite of fixed ? [] : suites) {
  const run = spawnSync("npx", ["tsx", suite], { env: { ...process.env, OVH_MCP_SCHEMA_LOG: log }, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }); // BESTPRACTICE_OK: suites share one log file and the mocked fetch is global, so they run one at a time
  if (run.status !== 0) {
    process.stdout.write(run.stdout.slice(-2000) + run.stderr.slice(-2000));
    throw new Error(`${suite} failed, so the requests it built cannot be trusted.`);
  }
}
const records = (existsSync(log) ? readFileSync(log, "utf8") : "").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Logged);
if (!fixed) rmSync(log, { force: true });

// Each request is judged against the schema of the API it went to (EU, Canada or US).
const EU = "https://eu.api.ovh.com";
const hostOf = (r: Logged): string => r.host ?? EU;
const schemaByHost = new Map(await Promise.all([...new Set([EU, ...records.map(hostOf)])].map(async (h) => [h, await loadSchemas(h)] as const)));
const ops = schemaByHost.get(EU)!.ops;

// OVHcloud routes a literal segment ahead of a {param} in the same position.
function precedence(a: Route, b: Route): number {
  const sa = a.template.split("/"), sb = b.template.split("/");
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const pa = sa[i].startsWith("{"), pb = sb[i].startsWith("{");
    if (pa !== pb) return pa ? 1 : -1;
  }
  return 0;
}

function verify(r: Logged): { line: string; pass: boolean; route?: string } {
  const path = r.path.replace(/\?.*$/, "");
  const candidates = schemaByHost.get(hostOf(r))!.ops.filter((o) => o.api === r.api && o.re.test(path)).sort(precedence);
  if (!candidates.length) return { pass: false, line: `NO ROUTE  ${r.api} ${r.method} ${path}` };
  const template = candidates[0].template;
  const match = candidates.find((o) => o.template === template && o.method === r.method);
  if (!match) return { pass: false, line: `FAIL  ${r.api} ${r.method} ${template}  -> route takes ${candidates.filter((o) => o.template === template).map((o) => o.method).join(",")}, not ${r.method}` };
  const params: Param[] = match.op.parameters ?? [];
  const models = match.models;
  const problems: string[] = [];

  const tSegs = template.split("/"), pSegs = path.split("/");
  tSegs.forEach((seg, i) => {
    const name = /^\{(.+)\}$/.exec(seg)?.[1];
    if (!name) return;
    const p = params.find((x) => x.paramType === "path" && x.name === name);
    let value = pSegs[i];
    try { value = decodeURIComponent(value); } catch { problems.push(`path ${name} is not valid percent-encoding`); }
    if (!p) problems.push(`path ${name} is not declared`);
    else checkText(value, p.fullType ?? p.dataType ?? "?", `path ${name}`, problems, models);
  });

  const queryParams = params.filter((p) => p.paramType === "query");
  for (const [k, v] of r.query) {
    const p = queryParams.find((x) => x.name === k);
    if (!p) problems.push(`query ${k} is not declared`);
    else checkText(v, p.fullType ?? p.dataType ?? "?", `query ${k}`, problems, models);
  }
  for (const p of queryParams) if (p.required && !r.query.some(([k]) => k === p.name)) problems.push(`query ${p.name} is required`);

  let body: unknown;
  let hasBody = false;
  if (r.body) {
    hasBody = true;
    try { body = JSON.parse(r.body); } catch { problems.push("body is not JSON"); }
  }
  const bodyParams = params.filter((p) => p.paramType === "body");
  const whole = bodyParams.find((p) => !p.name);
  const named = bodyParams.filter((p) => p.name);
  if (whole) {
    if (!hasBody) { if (whole.required) problems.push("body is required"); } else checkValue(body, whole.fullType ?? whole.dataType ?? "?", "body", problems, models);
  } else if (named.length) {
    if (hasBody && (body === null || typeof body !== "object" || Array.isArray(body))) problems.push("body must be an object");
    else {
      const obj = (body ?? {}) as Record<string, unknown>;
      for (const k of Object.keys(obj)) {
        const p = named.find((n) => n.name === k);
        if (!p) problems.push(`body.${k} is not a parameter`);
        else checkValue(obj[k], p.fullType ?? p.dataType ?? "?", `body.${k}`, problems, models);
      }
      for (const p of named) if (p.required && !Object.hasOwn(obj, p.name as string)) problems.push(`body.${p.name} is required`);
    }
  } else if (hasBody) problems.push("sends a body the route does not take");

  const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body as object).join(",") : "";
  const q = r.query.map(([k]) => k).join(",");
  const where = hostOf(r) === EU ? "" : `${new URL(hostOf(r)).hostname} `;
  const line = `${problems.length ? "FAIL" : "OK  "}  ${where}${r.api} ${r.method} ${match.template} [${match.op.apiStatus?.value ?? "?"}]${q ? " query " + q : ""}${keys ? " body " + keys : ""}${problems.length ? "  -> " + problems.join("; ") : ""}`;
  return { pass: problems.length === 0, line, route: `${where}${r.api} ${r.method} ${match.template}` };
}

// The schema documents api_lookup reads: the index or a listed section, GET only, no query or body.
const isSchemaDoc = (r: Logged): boolean =>
  r.method === "GET" && r.query.length === 0 && !r.body && (r.path === "/" || (r.path.endsWith(".json") && schemaByHost.get(hostOf(r))!.sections.has(`${r.api} ${r.path.slice(0, -5)}`)));
let schemaDocs = 0;
const results = new Map<string, boolean>();
const routes = new Set<string>();
let checked = 0;
for (const r of records) {
  if (isSchemaDoc(r)) { schemaDocs++; continue; }
  checked++;
  const v = verify(r);
  if (v.route && v.pass) routes.add(v.route);
  results.set(v.line, v.pass);
}
if (checked === 0) results.set("FAIL  no requests were captured, so nothing was checked", false);

const lines = [...results].sort((a, b) => Number(a[1]) - Number(b[1]) || a[0].localeCompare(b[0]));
for (const [line] of lines) process.stdout.write(line + "\n");
const failed = lines.filter(([, pass]) => !pass).length;
const writes = [...routes].filter((x) => !/ GET /.test(x)).length;
const summary = `\nSchema check: ${checked} requests from ${fixed ? "a fixture" : suites.length + " suites"} checked one by one, ${lines.length} distinct shapes, ${failed} failing. ${routes.size} official routes used cleanly (${writes} writes). ${ops.length} operations in the live schema. ${schemaDocs} schema-document reads skipped. Nothing was sent to OVHcloud.\n`;
process.stdout.write(summary);
if (process.env.SCHEMA_REPORT) writeFileSync(process.env.SCHEMA_REPORT, lines.map(([l]) => l).join("\n") + summary);
process.exit(failed ? 1 : 0);
