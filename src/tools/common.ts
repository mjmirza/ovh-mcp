// Shared helpers for every tool: result text, the write guard, bounded fan-out, rights check.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { hasCredentials, type ApiVersion, type OvhConfig } from "../config.js";
import { ovhRequest } from "../http.js";
import { classifyCost, classifyDestructive } from "../cost.js";
import { OvhApiError } from "../errors.js";
import { oneLine } from "../text.js";

export interface ToolText {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export function text(value: unknown, isError = false): ToolText {
  const t = typeof value === "string" ? value : JSON.stringify(value);
  return { content: [{ type: "text", text: t }], isError };
}

// Only messages we wrote go back to the model; anything else could echo input or a secret.
/** A stable code and one next step per HTTP status, so an agent can recover without guessing. */
function remedy(status: number): { code: string; hint: string } | undefined {
  if (status === 401) return { code: "OVH_AUTH", hint: "The keys are rejected or expired. Run npx ovh-mcp doctor, then npx ovh-mcp setup." };
  if (status === 403) return { code: "OVH_FORBIDDEN", hint: "The credential lacks this right. Check ovh_account rules, or create a key that includes it." };
  if (status === 404) return { code: "OVH_NOT_FOUND", hint: "Check the id or name. List the parent first, for example vps_list or cloud_projects." };
  if (status === 409) return { code: "OVH_CONFLICT", hint: "A task is already running on it. Wait and retry." };
  if (status === 429) return { code: "OVH_RATE_LIMIT", hint: "Rate limited. Wait a few seconds and retry with a smaller limit." };
  if (status >= 500) return { code: "OVH_UPSTREAM", hint: "OVHcloud failed on its side. Retry later, and quote the query id to support." };
  return undefined;
}

function errorText(err: unknown): string {
  if (err instanceof OvhApiError) {
    const r = remedy(err.status);
    return `Error: ${oneLine(err.describe(), 400)}${r ? ` [${r.code}] ${r.hint}` : ""}`;
  }
  if (err instanceof Error && /^(path |unsupported HTTP method|needs |missing )/.test(err.message)) return `Error: ${oneLine(err.message, 200)}`;
  return "Error: the request failed before OVHcloud answered.";
}

export const fail = (err: unknown): ToolText => text(errorText(err), true);

/** An OVH service name or id as one safe path segment value. */
export const name = z.string().min(1).max(200).regex(/^[A-Za-z0-9._:@-]+$/, "letters, digits and . _ : @ - only");
export const verbose = z.boolean().optional().describe("Full payload. Default is a compact view.");

export const READ_ONLY_MSG = "Refused. The server is in read-only mode (OVH_MCP_READONLY=1).";
export const BILLED_OFF_MSG = "Blocked. Billed operations are disabled. Set OVH_MCP_ALLOW_BILLED=1 to allow them with confirm.";

/**
 * The shared write guard. Returns a refusal, or undefined when the call may run.
 * Read-only blocks every write; billed needs allowBilled and confirm; destructive needs confirm.
 */
export function guard(cfg: OvhConfig, o: { api?: ApiVersion; method: string; path: string; confirm?: boolean; label: string; preview?: string }): ToolText | undefined {
  const api = o.api ?? "v1";
  if (cfg.readOnly) return text(READ_ONLY_MSG, true);
  const cost = classifyCost(api, o.method, o.path);
  const extra = o.preview ? ` ${o.preview}` : "";
  if (cost.hit) {
    if (!cfg.allowBilled) return text(`${BILLED_OFF_MSG} ${cost.reason}.`, true);
    if (o.confirm !== true) return text(`COST GUARD. ${o.label}. ${cost.reason}. This costs money. Re-run with confirm set to true.${extra}`, true);
  }
  const d = classifyDestructive(api, o.method, o.path);
  if (d.hit && o.confirm !== true) return text(`DESTRUCTIVE GUARD. ${o.label}. ${d.reason}. Re-run with confirm set to true.${extra}`, true);
  return undefined;
}

export interface FanOut<T> {
  total: number;
  shown: number;
  items: T[];
  failed: Array<{ id: string; error: string }>;
  truncated?: string;
}

/** OVH lists return ids; this fetches each one, capped, with concurrency bounded by the limiter. */
export async function fanOut<T>(ids: unknown, cap: number, get: (id: string) => Promise<T>): Promise<FanOut<T>> {
  const all = Array.isArray(ids) ? ids.map(String) : [];
  const pick = all.slice(0, cap);
  const settled = await Promise.allSettled(pick.map((id) => get(id)));
  const items: T[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  settled.forEach((s, i) => {
    if (s.status === "fulfilled") items.push(s.value);
    else failed.push({ id: pick[i]!, error: errorText(s.reason).replace(/^Error: /, "") });
  });
  const out: FanOut<T> = { total: all.length, shown: pick.length, items, failed };
  if (all.length > pick.length) out.truncated = `Showing ${pick.length} of ${all.length}. Raise limit (max ${500}) or fetch one by id.`;
  return out;
}

/** Drops empty failure lists so the compact output stays small. */
export function fanOutView<T>(f: FanOut<T>): Record<string, unknown> {
  return { total: f.total, items: f.items, ...(f.failed.length ? { failed: f.failed } : {}), ...(f.truncated ? { truncated: f.truncated } : {}) };
}

export const limitArg = z.number().int().min(1).max(500).optional().describe("How many to fetch details for. Default OVH_MCP_MAX_ITEMS (50).");

interface Rule {
  method: string;
  path: string;
}
let rulesCache: { at: number; rules: Rule[] } | undefined;

/** Whether the current credential may call method on path: true, false, or undefined if unknown. */
export async function granted(cfg: OvhConfig, method: string, path: string): Promise<boolean | undefined> {
  if (!hasCredentials(cfg)) return undefined;
  try {
    if (!rulesCache || Date.now() - rulesCache.at > 300000) {
      const c = (await ovhRequest(cfg, { path: "/auth/currentCredential" })) as { rules?: Rule[] };
      rulesCache = { at: Date.now(), rules: c.rules ?? [] };
    }
    const m = method.toUpperCase();
    return rulesCache.rules.some((r) => {
      if (r.method !== m) return false;
      const re = new RegExp("^" + r.path.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
      return re.test(path);
    });
  } catch {
    return undefined;
  }
}

/** Test hook. Clears the cached credential rules. */
export function resetRights(): void {
  rulesCache = undefined;
}

let subsidiaryCache: string | undefined;

/** The OVH subsidiary for catalogs and carts: argument, then config, then /me, then FR. */
export async function subsidiary(cfg: OvhConfig, arg?: string): Promise<string> {
  const a = arg?.trim().toUpperCase();
  if (a && /^[A-Z]{2,4}$/.test(a)) return a;
  if (cfg.subsidiary) return cfg.subsidiary;
  if (subsidiaryCache) return subsidiaryCache;
  if (hasCredentials(cfg)) {
    try {
      const me = (await ovhRequest(cfg, { path: "/me" })) as { ovhSubsidiary?: string };
      if (me.ovhSubsidiary) return (subsidiaryCache = me.ovhSubsidiary);
    } catch {
      /* fall through to the default */
    }
  }
  return "FR";
}

export const subsidiaryArg = z.string().regex(/^[A-Za-z]{2,4}$/).optional().describe("OVH subsidiary, for example DE or FR. Default from config or your account.");

export const overrideArg = z.string().trim().min(10).max(300).optional().describe("Why a repeat order is intended.");

export type HumanAnswer = "accept" | "decline" | "unsupported";

/**
 * A second, human yes for a billed action, by MCP elicitation when the client supports it.
 * It never replaces confirm. A client without elicitation, or OVH_MCP_ELICIT=0, returns unsupported.
 */
export async function askHuman(server: McpServer, message: string, env: NodeJS.ProcessEnv = process.env): Promise<HumanAnswer> {
  if (env.OVH_MCP_ELICIT === "0") return "unsupported";
  const low = server.server;
  const el = low.getClientCapabilities()?.elicitation as { form?: object; url?: object } | undefined;
  // An empty elicitation capability means form, per the spec; a URL-only client cannot show this form.
  if (!el || (!el.form && el.url)) return "unsupported";
  try {
    const r = await low.elicitInput({ mode: "form", message, requestedSchema: { type: "object", properties: { proceed: { type: "boolean", title: "Proceed", description: "Yes places the billed action." } }, required: ["proceed"] } });
    return r.action === "accept" && r.content?.proceed === true ? "accept" : "decline";
  } catch {
    return "decline";
  }
}

export const HUMAN_DECLINED = "Refused. The person declined the confirmation prompt, so nothing was sent.";
