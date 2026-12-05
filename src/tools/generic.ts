// The generic request tool. Complete coverage of every OVHcloud v1 and v2 endpoint,
// including ones without a typed wrapper, while still enforcing the read-only and cost guards.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { ovhRequestFull } from "../http.js";
import { isWrite, normalizeMethod, normalizePath } from "../security.js";
import { resultBlocks } from "../format.js";
import { classifyCost, normalizeCostPath } from "../cost.js";
import { checkOrder, markSent, releaseCart, reserveCart } from "../order-guard.js";
import { HUMAN_DECLINED, askHuman, fail, guard, overrideArg, subsidiary, text } from "./common.js";

export function registerGenericTools(server: McpServer, cfg: OvhConfig): void {
  server.registerTool(
    "ovh_request",
    {
      title: "OVHcloud raw request",
      description:
        "Call any OVHcloud API endpoint, v1 (/1.0) or v2, with a relative path like /vps or /dedicated/server. " +
        "Reads are free. Writes obey the read-only, cost and destructive guards. Orders, upgrades, terminations and hourly billed creates need OVH_MCP_ALLOW_BILLED=1 plus confirm. " +
        "If an endpoint you need is missing or misbehaving, use contribute_or_report.",
      inputSchema: {
        api: z.enum(["v1", "v2"]).optional().describe("API version. Default v1. VPS, orders and billing live in v1."),
        method: z.enum(["GET", "POST", "PUT", "DELETE"]).optional().describe("HTTP method. Default GET."),
        path: z.string().min(1).describe("Relative path without the version, for example /vps or /cloud/project."),
        query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe("Query string parameters."),
        body: z.union([z.record(z.string(), z.unknown()), z.array(z.unknown()), z.string()]).optional().describe("JSON body for writes. A JSON string is parsed."),
        all_pages: z.boolean().optional().describe("v2 GET only. Follow the pagination cursor up to OVH_MCP_MAX_PAGES."),
        confirm: z.boolean().optional().describe("Must be true for billed or destructive writes."),
        duplicate_override_reason: overrideArg,
        verbose: z.boolean().optional().describe("Full payload. Default is a compact, token-efficient view."),
      },
    },
    async (args) => {
      try {
        const method = normalizeMethod(args.method);
        const api = args.api ?? "v1";
        let body: unknown = args.body;
        if (typeof body === "string" && body.trim()) {
          try {
            body = JSON.parse(body);
          } catch {
            return text('Error: the body was a string but not valid JSON. Pass a JSON object, for example {"description":"web"}.', true);
          }
        }
        // A raw cart checkout gets the same stock and duplicate checks as vps_order.
        const cartId = api === "v1" && method === "POST" ? /^\/order\/cart\/([^/]+)\/checkout$/.exec(normalizeCostPath(args.path))?.[1] : undefined;
        // The request layer would refuse a bad path; refusing it first keeps the cart unclaimed.
        if (cartId) normalizePath(args.path);
        if (isWrite(method)) {
          const refused = guard(cfg, { api, method, path: args.path, confirm: args.confirm, label: `${method} request` });
          if (refused) return refused;
          const check = () => (cartId ? checkOrder(cfg, { cartId, windowHours: cfg.duplicateWindowHours ?? 24, overrideReason: args.duplicate_override_reason, subsidiary: () => subsidiary(cfg) }) : Promise.resolve(undefined));
          const blocked = await check();
          if (blocked) return text(blocked, true);
          const cost = classifyCost(api, method, args.path);
          const asked = cost.hit ? await askHuman(server, `Raw billed request. ${cost.reason}. No price check is possible here; prefer vps_quote and vps_order.`) : "unsupported";
          if (asked === "decline") return text(HUMAN_DECLINED, true);
          const stale = asked === "accept" ? await check() : undefined;
          if (stale) return text(stale, true);
          const claimed = cartId ? reserveCart(cartId, cfg.duplicateWindowHours ?? 24, args.duplicate_override_reason) : undefined;
          if (claimed) return text(claimed, true);
        }
        const first = await ovhRequestFull(cfg, { api, method, path: args.path, query: args.query, body }).catch((err) => {
          if (cartId) releaseCart(cartId, err);
          throw err;
        });
        if (cartId) markSent(cartId);
        let data = first.data;
        let next = first.nextCursor;
        if (api === "v2" && method === "GET" && args.all_pages && Array.isArray(data)) {
          const rows = [...data];
          for (let page = 1; next && page < cfg.maxPages; page++) {
            const r = await ovhRequestFull(cfg, { api, path: args.path, query: args.query, cursor: next }); // BESTPRACTICE_OK each page needs the previous cursor
            if (Array.isArray(r.data)) rows.push(...r.data);
            next = r.nextCursor;
          }
          data = rows;
        }
        const blocks = resultBlocks(data, args.verbose ?? false);
        if (next) blocks.push({ type: "text", text: `More results exist. Pass all_pages:true to follow the cursor.` });
        if (isWrite(method) && first.queryId) blocks.push({ type: "text", text: `query id ${first.queryId}` });
        if (cartId && args.duplicate_override_reason) blocks.push({ type: "text", text: `duplicate override: ${args.duplicate_override_reason}` });
        return { content: blocks };
      } catch (err) {
        return fail(err);
      }
    },
  );
}
