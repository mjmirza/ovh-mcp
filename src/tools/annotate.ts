// MCP tool annotations for every tool, kept in one table so a new tool cannot ship unlabelled.
// Hints follow the MCP spec 2025-11-25. They help a client decide when to ask a human.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export interface Hints {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

const READ: Hints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const LOCAL: Hints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const ADDITIVE: Hints = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const DESTRUCTIVE: Hints = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

/** Every tool name the server registers, with its hints. A name missing here fails the tests. */
export const ANNOTATIONS: Record<string, Hints> = {
  ovh_request: DESTRUCTIVE,
  ovh_account: READ, vps_list: READ, vps_get: READ, vps_catalog: READ, vps_datacenters: READ, vps_backup_info: READ,
  dedicated_servers: READ, cloud_projects: READ, cloud_instances: READ, cloud_flavors: READ, cloud_regions: READ,
  cloud_images: READ, ssh_keys: READ, ip_list: READ, vrack_list: READ, domains: READ, dns_records: READ, billing: READ,
  vps_quote: ADDITIVE, vps_order: ADDITIVE, vps_images: READ, vps_upgrade_quote: READ, termination_preview: READ,
  vps_power: DESTRUCTIVE, vps_rebuild: DESTRUCTIVE, vps_snapshot: DESTRUCTIVE, vps_upgrade: ADDITIVE,
  cloud_create_instance: ADDITIVE, cloud_delete_instance: DESTRUCTIVE, cart_cleanup: DESTRUCTIVE,
  infra_map: READ, infra_audit: READ, spend_history: READ, contribute_or_report: LOCAL, tool_search: LOCAL, api_lookup: READ,
  cloud_kube: READ, cloud_databases: READ, cloud_volumes: READ, cloud_networks: READ, cloud_loadbalancers: READ,
  cloud_storage: READ, cloud_quota: READ, iam: READ, ip_reverse: DESTRUCTIVE,
  cloud_instance_power: DESTRUCTIVE, cloud_snapshot: ADDITIVE, dedicated_reboot: DESTRUCTIVE,
  dns_plan: READ, dns_apply: DESTRUCTIVE,
  cost_forecast: READ, cost_anomalies: READ, renewals: READ, vps_price_compare: READ, vps_stock_watch: READ, backups_overview: READ,
};

export interface Registered {
  name: string;
  title: string;
  description: string;
  hints: Hints;
}
const INDEX = new WeakMap<McpServer, Registered[]>();

/** The tools registered on this server, for tool_search. Each server keeps its own index. */
export const registeredOn = (server: McpServer): Registered[] => INDEX.get(server) ?? [];

/** Wraps registerTool so each tool gets its annotations and lands in the search index. */
export function annotate(server: McpServer): void {
  const index: Registered[] = [];
  INDEX.set(server, index);
  const original = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, cb: unknown) => {
    const n = String(name);
    const c = (config ?? {}) as { title?: string; description?: string; annotations?: Record<string, unknown> };
    const hints = ANNOTATIONS[n];
    if (!hints) throw new Error(`missing annotations for tool ${n}. Add it to ANNOTATIONS in src/tools/annotate.ts.`);
    index.push({ name: n, title: c.title ?? n, description: c.description ?? "", hints });
    return original(n, { ...c, annotations: { ...hints, ...(c.annotations ?? {}) } }, cb);
  };
}
