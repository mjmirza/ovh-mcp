// Every tool, resource and prompt the server exposes, in one place, so the server and the tests match.
// OVH_MCP_TOOLS=lean keeps the guarded order and delete paths; ovh_request reaches the rest.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { annotate } from "./annotate.js";
import { registerGenericTools } from "./generic.js";
import { registerReadTools } from "./reads.js";
import { registerVpsOrderTools } from "./vps-order.js";
import { registerWriteTools } from "./write.js";
import { registerContributeTool } from "./contribute.js";
import { registerInsightTools } from "./insight.js";
import { registerCloudMoreTools } from "./cloud-more.js";
import { registerOpsTools } from "./ops.js";
import { registerFinopsTools } from "./finops.js";
import { registerMetaTools } from "./meta.js";

export const isLean = (env: NodeJS.ProcessEnv = process.env): boolean => env.OVH_MCP_TOOLS === "lean";

export function registerAllTools(server: McpServer, cfg: OvhConfig, env: NodeJS.ProcessEnv = process.env): void {
  annotate(server);
  registerGenericTools(server, cfg);
  if (!isLean(env)) {
    registerReadTools(server, cfg);
    registerCloudMoreTools(server, cfg);
    registerFinopsTools(server, cfg);
    registerOpsTools(server, cfg);
  }
  registerVpsOrderTools(server, cfg);
  registerWriteTools(server, cfg);
  registerInsightTools(server, cfg);
  registerContributeTool(server);
  registerMetaTools(server, cfg);
}
