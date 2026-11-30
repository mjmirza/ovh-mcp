// Checks every request the tools build against OVHcloud's live official schema, writes included,
// without sending anything to OVHcloud. Run: npm run validate:schema
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSchemas, type ApiName, type Model, type Param, type Route } from "./schema-load.js";

type Logged = { method: string; api: ApiName; path: string; query: string[]; body: string };

const { ops, models } = await loadSchemas();

// test/http.ts tests the transport with made-up paths and query keys, so its requests are not tool requests.
const NOT_TOOL_SUITES = new Set(["test/http.ts"]);
const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
const suites = [...pkg.scripts["test:offline"].matchAll(/tsx (test\/[\w-]+\.ts)/g)].map((m) => m[1]).filter((f) => !NOT_TOOL_SUITES.has(f));

// SCHEMA_RECORDS feeds hand-made requests instead of the suites. test/schema-conformance-proof.ts uses it.
const fixed = process.env.SCHEMA_RECORDS;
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

// OVHcloud routes a literal segment ahead of a {param} in the same position.
function precedence(a: Route, b: Route): number {
  const sa = a.template.split("/"), sb = b.template.split("/");
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const pa = sa[i].startsWith("{"), pb = sb[i].startsWith("{");
    if (pa !== pb) return pa ? 1 : -1;
  }
  return 0;
}

const PRIMITIVE: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === "string", password: (v) => typeof v === "string", text: (v) => typeof v === "string",
  long: Number.isInteger, int: Number.isInteger, double: (v) => typeof v === "number", boolean: (v) => typeof v === "boolean",
  datetime: (v) => typeof v === "string", date: (v) => typeof v === "string", ip: (v) => typeof v === "string", ipBlock: (v) => typeof v === "string",
  uuid: (v) => typeof v === "string", time: (v) => typeof v === "string", any: () => true,
};
// Every remaining non-model type name in OVHcloud's schema on 30 Nov 2026, all sent as strings.
for (const t of ["duration", "ipv4", "ipv6", "ipv4Block", "ipv6Block", "phoneNumber", "internationalPhoneNumber", "macAddress"]) PRIMITIVE[t] = (v) => typeof v === "string";

/** Problems with value against an OVHcloud type name. Unknown or generic types are reported, never passed. */
function check(value: unknown, type: string, where: string, out: string[]): void {
  if (value === null) return;
  if (type.endsWith("[]")) {
    if (!Array.isArray(value)) { out.push(`${where} must be an array of ${type.slice(0, -2)}`); return; }
    value.forEach((v, i) => check(v, type.slice(0, -2), `${where}[${i}]`, out));
    return;
  }
  const map = /^map\[[^\]]+\](.+)$/.exec(type);
  if (map) {
    if (typeof value !== "object" || Array.isArray(value)) { out.push(`${where} must be an object (${type})`); return; }
    for (const [k, v] of Object.entries(value as object)) check(v, map[1], `${where}.${k}`, out);
    return;
  }
  const base = type.includes(":") ? type.split(":").pop() as string : type;
  if (PRIMITIVE[base]) { if (!PRIMITIVE[base](value)) out.push(`${where} must be ${base}`); return; }
  const model: Model | undefined = models[base];
  if (!model || base.includes("<")) { out.push(`${where} has type ${type}, which this check cannot resolve`); return; }
  if (model.enum) { if (!model.enum.includes(value as string)) out.push(`${where}=${JSON.stringify(value)} is not in ${base}`); return; }
  if (!model.properties) { out.push(`${where} has model ${base} with no properties to check`); return; }
  if (typeof value !== "object" || Array.isArray(value)) { out.push(`${where} must be an object (${base})`); return; }
  const obj = value as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    const prop = Object.hasOwn(model.properties, k) ? model.properties[k] : undefined;
    if (!prop) out.push(`${where}.${k} is not a field of ${base}`);
    else if (prop.readOnly) out.push(`${where}.${k} is read-only in ${base}`);
    else check(obj[k], prop.fullType ?? prop.type, `${where}.${k}`, out);
  }
  for (const [k, prop] of Object.entries(model.properties)) if (prop.required && !Object.hasOwn(obj, k)) out.push(`${where}.${k} is required by ${base}`);
}

function verify(r: Logged): { line: string; pass: boolean; route?: string } {
  const path = r.path.replace(/\?.*$/, "");
  const candidates = ops.filter((o) => o.api === r.api && o.re.test(path)).sort(precedence);
  if (!candidates.length) return { pass: false, line: `NO ROUTE  ${r.api} ${r.method} ${path}` };
  const template = candidates[0].template;
  const match = candidates.find((o) => o.template === template && o.method === r.method);
  if (!match) return { pass: false, line: `FAIL  ${r.api} ${r.method} ${template}  -> route takes ${candidates.filter((o) => o.template === template).map((o) => o.method).join(",")}, not ${r.method}` };
  const params: Param[] = match.op.parameters ?? [];
  const problems: string[] = [];
  const queryParams = params.filter((p) => p.paramType === "query");
  for (const q of r.query) if (!queryParams.some((p) => p.name === q)) problems.push(`query ${q} is not declared`);
  for (const p of queryParams) if (p.required && !r.query.includes(p.name as string)) problems.push(`query ${p.name} is required`);
  let body: unknown;
  try { body = r.body ? JSON.parse(r.body) : undefined; } catch { problems.push("body is not JSON"); }
  const bodyParams = params.filter((p) => p.paramType === "body");
  const whole = bodyParams.find((p) => !p.name);
  const named = bodyParams.filter((p) => p.name);
  if (whole) {
    if (body === undefined) { if (whole.required) problems.push("body is required"); } else check(body, whole.fullType ?? whole.dataType ?? "?", "body", problems);
  } else if (named.length) {
    const obj = (body ?? {}) as Record<string, unknown>;
    if (typeof obj !== "object" || Array.isArray(obj)) problems.push("body must be an object");
    else {
      for (const k of Object.keys(obj)) {
        const p = named.find((n) => n.name === k);
        if (!p) problems.push(`body.${k} is not a parameter`);
        else check(obj[k], p.fullType ?? p.dataType ?? "?", `body.${k}`, problems);
      }
      for (const p of named) if (p.required && !Object.hasOwn(obj, p.name as string)) problems.push(`body.${p.name} is required`);
    }
  } else if (body !== undefined) problems.push("sends a body the route does not take");
  const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body as object).join(",") : "";
  const line = `${problems.length ? "FAIL" : "OK  "}  ${r.api} ${r.method} ${match.template} [${match.op.apiStatus?.value ?? "?"}]${r.query.length ? " query " + r.query.join(",") : ""}${keys ? " body " + keys : ""}${problems.length ? "  -> " + problems.join("; ") : ""}`;
  return { pass: problems.length === 0, line, route: `${r.api} ${r.method} ${match.template}` };
}

// Schema documents api_lookup reads. GET only, so a write can never hide here.
const isSchemaDoc = (r: Logged): boolean => r.method === "GET" && (r.path === "/" || /^\/[A-Za-z/]+\.json$/.test(r.path));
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

const lines = [...results].sort((a, b) => Number(a[1]) - Number(b[1]) || a[0].localeCompare(b[0]));
for (const [line] of lines) process.stdout.write(line + "\n");
const failed = lines.filter(([, pass]) => !pass).length;
const writes = [...routes].filter((x) => !/ GET /.test(x)).length;
const summary = `\nSchema check: ${checked} requests from ${suites.length} suites checked one by one, ${lines.length} distinct shapes, ${failed} failing. ${routes.size} official routes used cleanly (${writes} writes). ${ops.length} operations in the live schema. ${schemaDocs} schema-document reads skipped. Nothing was sent to OVHcloud.\n`;
process.stdout.write(summary);
if (process.env.SCHEMA_REPORT) writeFileSync(process.env.SCHEMA_REPORT, lines.map(([l]) => l).join("\n") + summary);
process.exit(failed ? 1 : 0);
