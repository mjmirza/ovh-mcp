// Shared helpers for every tool: result text, the write guard, bounded fan-out, rights check.
import { z } from "zod";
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
export function errorText(err: unknown): string {
  if (err instanceof OvhApiError) return `Error: ${oneLine(err.describe(), 400)}`;
  if (err instanceof Error && /^(path |unsupported HTTP method|needs |missing )/.test(err.message)) return `Error: ${oneLine(err.message, 200)}`;
  return "Error: the request failed before OVHcloud answered.";
}

export const fail = (err: unknown): ToolText => text(errorText(err), true);

/** An OVH service name or id as one safe path segment value. */
export const name = z.string().min(1).max(200).regex(/^[A-Za-z0-9._:@-]+$/, "letters, digits and . _ : @ - only");
export const flag = z.boolean().optional();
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
