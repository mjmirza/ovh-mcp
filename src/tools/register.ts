// Every tool the server exposes, in one place, so the server and the token-budget test match.
// OVH_MCP_TOOLS=lean skips the typed read tools; ovh_request GET covers the same reads.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { registerGenericTools } from "./generic.js";
import { registerReadTools } from "./reads.js";
import { registerVpsOrderTools } from "./vps-order.js";
import { registerWriteTools } from "./write.js";
import { registerContributeTool } from "./contribute.js";
import { registerInsightTools } from "./insight.js";

export const isLean = (env: NodeJS.ProcessEnv = process.env): boolean => env.OVH_MCP_TOOLS === "lean";

export function registerAllTools(server: McpServer, cfg: OvhConfig, env: NodeJS.ProcessEnv = process.env): void {
  registerGenericTools(server, cfg);
  if (!isLean(env)) registerReadTools(server, cfg);
  registerVpsOrderTools(server, cfg);
  registerWriteTools(server, cfg);
  registerInsightTools(server, cfg);
  registerContributeTool(server);
}
