// Agent ergonomics on the MCP surface: a tool search index, read-only resources with argument
// completion, and prompts for the safe multi-step flows. Nothing here calls a billed endpoint.
import { z } from "zod";
import { completable } from "@modelcontextprotocol/sdk/server/completable.js";
import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { ovhRequest } from "../http.js";
import { isCurrentVpsPlan, parseVpsPlan, vpsCatalog } from "../catalog.js";
import { registeredOn } from "./annotate.js";
import { fail, text } from "./common.js";

const SUBSIDIARIES = ["ASIA", "AU", "CA", "CZ", "DE", "ES", "FI", "FR", "GB", "IE", "IN", "IT", "LT", "MA", "NL", "PL", "PT", "QC", "SG", "SN", "TN", "US", "WE", "WS"];

/** Tools ranked by how many query words hit their name, title or description. */
function searchTools(server: McpServer, query: string, limit = 8): Array<{ name: string; title: string; why: string; readOnly: boolean; destructive: boolean }> {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
  const scored = registeredOn(server).map((t) => {
    const hay = `${t.name.replace(/_/g, " ")} ${t.title} ${t.description}`.toLowerCase();
    const score = words.reduce((s, w) => s + (t.name.includes(w) ? 3 : 0) + (hay.includes(w) ? 1 : 0), 0);
    return { t, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name));
  return scored.slice(0, limit).map(({ t }) => ({ name: t.name, title: t.title, why: t.description.slice(0, 140), readOnly: t.hints.readOnlyHint, destructive: t.hints.destructiveHint }));
}

const SAFETY = [
  "# ovh-mcp safety model",
  "",
  "1. Reads are free and never change anything.",
  "2. OVH_MCP_READONLY=1 refuses every write.",
  "3. Billed writes need OVH_MCP_ALLOW_BILLED=1 and confirm true. vps_order also needs expected_total to match the fresh price.",
  "4. Destructive writes need confirm true, and show what is lost first.",
  "5. When the client supports elicitation, a billed write also asks the person directly. Set OVH_MCP_ELICIT=0 to turn that off.",
  "6. DNS changes go through dns_plan then dns_apply with a plan_id, so a zone that moved is never applied blindly.",
].join("\n");

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const schemaCache = new Map<string, { at: number; data: Promise<Json> }>();

/** One section of the official API schema, public and cached for 30 minutes. */
function apiSchema(cfg: OvhConfig, api: "v1" | "v2", section: string): Promise<Json> {
  const key = `${cfg.endpoint}:${api}:${section}`;
  const hit = schemaCache.get(key);
  if (hit && Date.now() - hit.at < 1800000) return hit.data;
  const data = ovhRequest(cfg, { api, path: section === "/" ? "/" : `${section}.json`, auth: false }) as Promise<Json>;
  schemaCache.set(key, { at: Date.now(), data });
  data.catch(() => schemaCache.delete(key));
  return data;
}

/** Operations of a schema whose path, method or description match every query word. */
function findOperations(schema: Json, query: string, limit: number): Json[] {
  const words = query.toLowerCase().split(/[^a-z0-9{}]+/).filter((w) => w.length > 1);
  const models = (schema.models ?? {}) as Json;
  const out: Json[] = [];
  for (const a of (schema.apis ?? []) as Json[]) {
    for (const o of (a.operations ?? []) as Json[]) {
      const hay = `${o.httpMethod} ${a.path} ${o.description ?? ""}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
      const params = (o.parameters ?? []) as Json[];
      // An unnamed sole body parameter is the whole body; a named one wraps it, as {paymentMethod: {...}}.
      const bodies = params.filter((p) => p.paramType === "body");
      const bodyModel = bodies.length === 1 && !bodies[0]!.name && models[bodies[0]!.dataType]?.properties ? bodies[0] : undefined;
      const body = bodyModel ? Object.entries(models[bodyModel.dataType].properties as Json).filter(([, v]) => !v.readOnly).map(([n, v]) => `${n}${v.required ? "" : "?"}: ${v.type}`) : params.filter((p) => p.paramType === "body").map((p) => `${p.name}${p.required ? "" : "?"}: ${p.dataType}`);
      out.push({ method: o.httpMethod, path: a.path, what: String(o.description ?? "").slice(0, 120), ...(o.apiStatus?.value && o.apiStatus.value !== "PRODUCTION" ? { status: o.apiStatus.value } : {}), query: params.filter((p) => p.paramType === "query").map((p) => p.name), ...(body.length ? { body } : {}), returns: o.responseType });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function registerMetaTools(server: McpServer, cfg: OvhConfig): void {
  server.registerTool("api_lookup", {
    title: "Look up an OVHcloud API endpoint",
    description: "Search the official OVHcloud API schema for the right path, method, query and body fields before calling ovh_request. Without section, lists the sections. Public, needs no credentials, changes nothing.",
    inputSchema: {
      query: z.string().max(200).optional().describe("Words that must all match, for example 'reverse post' or 'kube nodepool'."),
      section: z.string().max(60).regex(/^\/[A-Za-z0-9/]+$/).optional().describe("For example /vps, /cloud, /domain or /dedicated/server."),
      api: z.enum(["v1", "v2"]).optional().describe("Default v1."),
      limit: z.number().int().min(1).max(40).optional(),
    },
  }, async (a) => {
    try {
      const api = a.api ?? "v1";
      const sections = ((await apiSchema(cfg, api, "/")).apis as Json[]).map((x) => x.path as string);
      if (!a.section || !sections.includes(a.section)) return text({ api, note: a.section ? `Unknown section ${a.section}. Pick one below.` : "Pick a section, then search inside it.", sections });
      const ops = findOperations(await apiSchema(cfg, api, a.section), a.query ?? "", a.limit ?? 15);
      return text({ api, section: a.section, count: ops.length, operations: ops, next: "Call it with ovh_request. Writes still pass the cost and destructive guards." });
    } catch (err) {
      return fail(err);
    }
  });


  server.registerTool("tool_search", {
    title: "Find the right tool",
    description: "Search the loaded tools by what you want to do, for example 'dns', 'cost', 'kubernetes' or 'backup'. Returns names with read-only and destructive flags. Local, no API call.",
    inputSchema: { query: z.string().min(1).max(200), limit: z.number().int().min(1).max(20).optional() },
  }, async (a) => {
    const hits = searchTools(server, a.query, a.limit ?? 8);
    return text(hits.length ? { count: hits.length, tools: hits } : { count: 0, note: "No tool matches. ovh_request reaches every OVHcloud endpoint." });
  });

  server.registerResource("safety", "ovh://guide/safety", { title: "Safety model", description: "How the read-only, billed and destructive guards work.", mimeType: "text/markdown" }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: SAFETY }] }));

  server.registerResource("vps-plans", new ResourceTemplate("ovh://catalog/vps/{subsidiary}", {
    list: undefined,
    complete: { subsidiary: (v) => SUBSIDIARIES.filter((s) => s.startsWith(v.toUpperCase())) },
  }), { title: "VPS plans by subsidiary", description: "Current VPS plans and monthly prices from the public catalog. No credentials needed.", mimeType: "application/json" }, async (uri, vars) => {
    const sub = String(vars.subsidiary ?? "FR").toUpperCase();
    if (!SUBSIDIARIES.includes(sub)) throw new Error(`missing subsidiary ${sub}. Known: ${SUBSIDIARIES.join(", ")}`);
    const c = await vpsCatalog(cfg, sub);
    const plans = (c.plans as Array<Record<string, unknown>>).filter((p) => isCurrentVpsPlan(String(p.planCode))).map((p) => parseVpsPlan(p, c.products)).map(({ datacenters, os, ...rest }) => rest); // eslint-disable-line @typescript-eslint/no-unused-vars
    return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({ subsidiary: sub, currency: c.currency, plans }) }] };
  });

  // A prompt is offered only when every tool it names is on this server, so lean mode never sends one that fails.
  const have = new Set(registeredOn(server).map((t) => t.name));
  const offer = (needs: string[]) => needs.every((n) => have.has(n));

  if (offer(["vps_datacenters", "vps_quote", "vps_order"])) server.registerPrompt("provision_vps", {
    title: "Order a VPS safely",
    description: "Walks quote, price check, then order, with every guard on.",
    argsSchema: {
      plan_code: z.string().describe("For example vps-2027-model2."),
      subsidiary: completable(z.string().describe("OVH subsidiary, for example DE."), (v) => SUBSIDIARIES.filter((s) => s.startsWith((v ?? "").toUpperCase()))),
    },
  }, (a) => ({ messages: [{ role: "user", content: { type: "text", text: `Order a ${a.plan_code} VPS in subsidiary ${a.subsidiary}. Steps: 1. vps_datacenters to pick a datacenter in stock. 2. vps_quote and show me the full price with tax. 3. Stop and wait for my explicit yes. 4. Only then vps_order with that cart_id, expected_total equal to the quoted total, and confirm true.` } }] }));

  if (offer(["cost_forecast", "cost_anomalies", "renewals", "infra_audit"])) server.registerPrompt("monthly_cost_review", {
    title: "Monthly cost review",
    description: "Forecast, spikes, renewals at risk and idle spend in one pass.",
  }, () => ({ messages: [{ role: "user", content: { type: "text", text: "Review my OVHcloud costs. Run cost_forecast, cost_anomalies, renewals with days 45, and infra_audit. Then give me the three changes that save the most, with the tool call for each. Change nothing yourself." } }] }));

  if (offer(["dns_plan", "dns_apply"])) server.registerPrompt("dns_change", {
    title: "Change DNS safely",
    description: "Plan the records first, show the diff, then apply with the plan id.",
    argsSchema: { zone: z.string().describe("Zone, for example example.com."), change: z.string().describe("What you want, in plain words.") },
  }, (a) => ({ messages: [{ role: "user", content: { type: "text", text: `In zone ${a.zone}: ${a.change}. First run dns_plan and show me every create, update and delete. Wait for my yes, then run dns_apply with the same records, the plan_id, and confirm true.` } }] }));
}
