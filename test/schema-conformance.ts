// Checks every request the tools build against OVHcloud's live official schema, writes included,
// without sending anything to OVHcloud. Run: npm run validate:schema
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSchemas, type ApiName } from "./schema-load.js";

type Logged = { method: string; api: ApiName; path: string; body: string };

const { ops, models } = await loadSchemas();

const log = join(tmpdir(), `ovh-mcp-schema-${process.pid}.jsonl`);
if (existsSync(log)) rmSync(log);
const run = spawnSync("npm", ["run", "-s", "test:offline"], { env: { ...process.env, OVH_MCP_SCHEMA_LOG: log }, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
if (run.status !== 0) {
  process.stdout.write(run.stdout.slice(-2000) + run.stderr.slice(-2000));
  throw new Error("The offline suite failed, so the requests it built cannot be trusted.");
}

const seen = new Map<string, Logged>();
for (const line of (existsSync(log) ? readFileSync(log, "utf8") : "").split("\n").filter(Boolean)) {
  const r = JSON.parse(line) as Logged;
  let keys: string[] = [];
  try { keys = r.body ? Object.keys(JSON.parse(r.body) as object).sort() : []; } catch { /* not JSON */ }
  seen.set(`${r.api} ${r.method} ${r.path.replace(/\?.*$/, "")} ${keys.join(",")}`, r);
}
rmSync(log, { force: true });

const rows: Array<{ pass: boolean; line: string }> = [];
const routes = new Set<string>();
// Not API routes: the schema documents api_lookup reads, and the size-limit fake in test/http.ts.
const notRoutes = (p: string): boolean => p === "/" || /\.json$/.test(p) || p === "/big";
let skipped = 0;
for (const r of seen.values()) {
  // Kept encoded: an IP block like 1.2.3.0%2F24 is one path segment, as OVHcloud receives it.
  const path = r.path.replace(/\?.*$/, "");
  if (notRoutes(path)) { skipped++; continue; }
  const match = ops.filter((o) => o.api === r.api && o.method === r.method && o.re.test(path)).sort((a, b) => a.specificity - b.specificity)[0];
  if (!match) {
    rows.push({ pass: false, line: `NO ROUTE  ${r.api} ${r.method} ${path}` });
    continue;
  }
  routes.add(`${r.api} ${r.method} ${match.template}`);
  const bodyParams = (match.op.parameters ?? []).filter((p) => p.paramType === "body");
  let body: Record<string, unknown> = {};
  try { body = r.body ? (JSON.parse(r.body) as Record<string, unknown>) : {}; } catch { body = {}; }
  const sent = Object.keys(body);
  const problems: string[] = [];
  const named = bodyParams.filter((p) => p.name);
  const whole = bodyParams.find((p) => !p.name);
  if (named.length) {
    const allowed = new Set(named.map((p) => p.name as string));
    for (const k of sent) if (!allowed.has(k)) problems.push(`unknown field ${k}`);
    for (const p of named) if (p.required && !((p.name as string) in body)) problems.push(`missing required ${p.name}`);
  } else if (whole) {
    const model = models[whole.fullType ?? whole.dataType ?? ""];
    if (model?.properties) for (const k of sent) if (!(k in model.properties)) problems.push(`unknown field ${k} in ${whole.fullType}`);
    if (whole.required && sent.length === 0) problems.push("body required but empty");
  } else if (sent.length) problems.push(`sends a body the route does not take (${sent.join(",")})`);
  const status = match.op.apiStatus?.value ?? "?";
  rows.push({ pass: problems.length === 0, line: `${problems.length ? "FAIL" : "OK  "}  ${r.api} ${r.method} ${match.template} [${status}]${sent.length ? " body " + sent.join(",") : ""}${problems.length ? "  -> " + problems.join("; ") : ""}` });
}

rows.sort((a, b) => Number(a.pass) - Number(b.pass) || a.line.localeCompare(b.line));
for (const r of rows) process.stdout.write(r.line + "\n");
const failed = rows.filter((r) => !r.pass).length;
const writes = [...routes].filter((x) => !/ GET /.test(x)).length;
const summary = `\nSchema check: ${rows.length - failed}/${rows.length} distinct requests conform. ${routes.size} official routes used (${writes} writes). ${ops.length} operations in the live schema. ${skipped} schema-document or test-fake fetches skipped. Nothing was sent to OVHcloud.\n`;
process.stdout.write(summary);
if (process.env.SCHEMA_REPORT) writeFileSync(process.env.SCHEMA_REPORT, rows.map((r) => r.line).join("\n") + summary);
process.exit(failed ? 1 : 0);
