// Calls EVERY GET in OVHcloud's official v1 and v2 schema with the key in ~/.ovh.conf. GET only.
// Path ids come from the parent list; otherwise a probe of the declared type checks the route.
import { appendFileSync, writeFileSync } from "node:fs";
import { loadConfig } from "../src/config.js";
import { ovhRequestFull } from "../src/http.js";
import { OvhApiError } from "../src/errors.js";
import { loadSchemas, probeFor, type Route } from "./schema-load.js";

const cfg = loadConfig();
if (!cfg.appKey) throw new Error(cfg.credentialError ?? "No OVHcloud credentials in ~/.ovh.conf.");
const out = process.env.SWEEP_OUT ?? "live-sweep.jsonl";
writeFileSync(out, "");

const { ops } = await loadSchemas();
const gets = ops.filter((o) => o.method === "GET");
const getTemplates = new Set(gets.map((o) => `${o.api} ${o.template}`));

async function get(api: Route["api"], path: string, query?: Record<string, string>) {
  // The one call site, GET only: the sweep cannot send a write.
  return ovhRequestFull(cfg, { method: "GET", api, path, query, auth: true });
}

// First listed id for a concrete list path, cached. Null when the list is empty or unreadable.
const firstIds = new Map<string, Promise<string | null>>();
function firstId(api: Route["api"], listPath: string): Promise<string | null> {
  const key = `${api} ${listPath}`;
  let p = firstIds.get(key);
  if (!p) {
    p = get(api, listPath).then((r) => {
      const items = Array.isArray(r.data) ? r.data : [];
      const it = items[0] as unknown;
      if (it === undefined || it === null) return null;
      if (typeof it === "string" || typeof it === "number") return String(it);
      const o = it as Record<string, unknown>;
      const v = o.id ?? o.name ?? o.serviceName;
      return v === undefined ? null : String(v);
    }, () => null);
    firstIds.set(key, p);
  }
  return p;
}

/** Fill each {param} from its parent list, left to right. Reports whether any probe value was used. */
async function resolve(r: Route): Promise<{ path: string; probed: boolean }> {
  const parts = r.template.split("/");
  const built: string[] = [];
  const tmpl: string[] = [];
  let probed = false;
  for (const seg of parts) {
    if (/^\{.+\}$/.test(seg)) {
      const listTemplate = tmpl.join("/") || "/";
      const listPath = built.join("/") || "/";
      const canList = getTemplates.has(`${r.api} ${listTemplate}`) && !probed;
      const id = canList ? await firstId(r.api, listPath) : null; // BESTPRACTICE_OK: each id needs the previous segment's value
      if (id === null) probed = true;
      const param = (r.op.parameters ?? []).find((p) => p.paramType === "path" && `{${p.name}}` === seg);
      built.push(encodeURIComponent(id ?? probeFor(param?.fullType ?? param?.dataType ?? "string", r.models)));
    } else built.push(seg);
    tmpl.push(seg);
  }
  return { path: built.join("/"), probed };
}

type Row = { api: string; section: string; template: string; status: string; probed: boolean; queryProbed: boolean; code: number; cls: string; msg: string };
function classify(code: number, cls: string, msg: string, probed: boolean): string {
  if (code >= 200 && code < 300) return "OK";
  if (code === 403) return "FORBIDDEN";
  if (code === 404 && /invalid \(or empty\) URL|unknown path|no route/i.test(msg)) return "ROUTE_MISSING";
  if (code === 404) return probed ? "REACHED_NO_RESOURCE" : "NOT_FOUND";
  if (code === 400 || code === 409 || code === 460) return "REACHED_REJECTED";
  if (code === 429) return "RATE_LIMITED";
  if (code >= 500) return "SERVER_ERROR";
  if (code === 0) return "NETWORK_" + cls.toUpperCase();
  return "OTHER_" + code;
}

async function sweepOne(r: Route): Promise<Row> {
  const { path, probed } = await resolve(r);
  // Required query parameters get a value of their declared type, so the route is judged, not the omission.
  const query = Object.fromEntries((r.op.parameters ?? []).filter((p) => p.paramType === "query" && p.required).map((p) => [p.name as string, probeFor(p.fullType ?? p.dataType ?? "string", r.models)]));
  let code = 0, cls = "", msg = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await get(r.api, path, query); // BESTPRACTICE_OK: retry loop, each try depends on the last
      code = res.status; cls = ""; msg = "";
      break;
    } catch (e) {
      if (!(e instanceof OvhApiError)) { code = 0; cls = "exception"; msg = String(e).slice(0, 200); break; }
      code = e.status; cls = e.errorClass; msg = e.message.slice(0, 200);
      if (code !== 429 && !(code === 0 && cls === "timeout")) break;
      await new Promise((ok) => setTimeout(ok, 5000 * (attempt + 1))); // BESTPRACTICE_OK: backoff between retries
    }
  }
  const row: Row = { api: r.api, section: r.section, template: r.template, status: r.op.apiStatus?.value ?? "?", probed, queryProbed: Object.keys(query).length > 0, code, cls, msg };
  appendFileSync(out, JSON.stringify({ ...row, verdict: classify(code, cls, msg, probed) }) + "\n");
  return row;
}

// Four in flight, matching the client's per-key limit.
let next = 0;
let done = 0;
const rows: Row[] = [];
async function worker(): Promise<void> {
  while (next < gets.length) {
    const r = gets[next++];
    rows.push(await sweepOne(r)); // BESTPRACTICE_OK: a bounded worker pool, four workers run in parallel
    if (++done % 250 === 0) process.stdout.write(`${done}/${gets.length}\n`);
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);

const tally = new Map<string, number>();
for (const r of rows) {
  const v = classify(r.code, r.cls, r.msg, r.probed);
  tally.set(v, (tally.get(v) ?? 0) + 1);
}
process.stdout.write(`\nLive sweep: ${rows.length} GET operations called (${gets.filter((g) => g.api === "v1").length} v1, ${gets.filter((g) => g.api === "v2").length} v2). Nothing but GET was sent.\n`);
for (const [k, v] of [...tally].sort((a, b) => b[1] - a[1])) process.stdout.write(`  ${k.padEnd(22)} ${v}\n`);
