// Public Cloud reads beyond compute: Kubernetes, managed databases, volumes, networks, load
// balancers, object storage, quotas, plus IAM v2. Free GETs, verified against the 2026-11-29 schemas.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { ovhRequest, ovhRequestFull, type Query } from "../http.js";
import { seg } from "../security.js";
import { resultBlocks } from "../format.js";
import { fail, fanOut, fanOutView, limitArg, name, verbose, type ToolText } from "./common.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const get = (cfg: OvhConfig, path: string, query?: Query) => ovhRequest(cfg, { path, query }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const pick = (o: Json | undefined, keys: string[]): Json => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined && o?.[k] !== null && o?.[k] !== "").map((k) => [k, o![k]]));
const project = name.describe("Public Cloud project id.");
const region = z.string().min(1).max(40).regex(/^[A-Za-z0-9-]+$/).describe("Region, for example GRA11 or DE1.");

/** Regions to scan: the given one, or every region enabled in the project. */
async function regionsOf(cfg: OvhConfig, p: string, r?: string): Promise<string[]> {
  if (r) return [r];
  const all = (await get(cfg, `/cloud/project/${seg(p)}/region`)) as string[];
  return Array.isArray(all) ? all : [];
}

/** Runs one call per region and keeps what each returned, skipping regions without the product. */
async function perRegion<T>(regions: string[], fn: (r: string) => Promise<T[]>): Promise<{ items: T[]; skipped: string[] }> {
  const settled = await Promise.allSettled(regions.map((r) => fn(r)));
  const items: T[] = [];
  const skipped: string[] = [];
  settled.forEach((s, i) => (s.status === "fulfilled" && Array.isArray(s.value) ? items.push(...s.value) : skipped.push(regions[i]!)));
  return { items, skipped };
}

/** Percent used, rounded, or undefined when the maximum is unknown. */
export const pct = (used?: number, max?: number): number | undefined => (typeof used === "number" && typeof max === "number" && max > 0 ? Math.round((used / max) * 100) : undefined);

export function registerCloudMoreTools(server: McpServer, cfg: OvhConfig): void {
  const lim = (n?: number) => n ?? cfg.maxItems;
  const reg = (toolName: string, title: string, description: string, inputSchema: Record<string, z.ZodTypeAny>, run: (a: any) => Promise<unknown>) => // eslint-disable-line @typescript-eslint/no-explicit-any
    server.registerTool(toolName, { title, description: `${description} Read only.`, inputSchema }, async (a: any): Promise<ToolText> => { // eslint-disable-line @typescript-eslint/no-explicit-any
      try {
        return { content: resultBlocks(await run(a), a?.verbose ?? false) };
      } catch (err) {
        return fail(err);
      }
    });

  reg("cloud_kube", "Managed Kubernetes clusters", "Managed Kubernetes clusters in a project with version, status and whether an upgrade is due. With kube_id, one cluster and its node pools.", {
    project, kube_id: name.optional().describe("One cluster id."), limit: limitArg, verbose,
  }, async (a) => {
    const p = seg(a.project);
    const view = (k: Json) => (a.verbose ? k : { ...pick(k, ["id", "name", "region", "version", "status", "plan", "isUpToDate", "controlPlaneIsUpToDate", "nextUpgradeVersions", "updatePolicy"]) });
    if (a.kube_id) {
      const k = seg(a.kube_id);
      const [cluster, pools] = await Promise.all([get(cfg, `/cloud/project/${p}/kube/${k}`), get(cfg, `/cloud/project/${p}/kube/${k}/nodepool`)]);
      const nodePools = ((pools ?? []) as Json[]).map((n) => (a.verbose ? n : pick(n, ["id", "name", "flavor", "status", "currentNodes", "desiredNodes", "minNodes", "maxNodes", "autoscale", "monthlyBilled"])));
      return { ...view(cluster), nodePools };
    }
    return fanOutView(await fanOut(await get(cfg, `/cloud/project/${p}/kube`), lim(a.limit), async (id) => view(await get(cfg, `/cloud/project/${p}/kube/${seg(id)}`))));
  });

  reg("cloud_databases", "Managed databases", "Managed database clusters (PostgreSQL, MySQL, MongoDB, Valkey, Kafka and more) with engine, version, plan, nodes and status.", {
    project, engine: z.enum(["clickhouse", "grafana", "kafka", "kafkaConnect", "kafkaMirrorMaker", "mongodb", "mysql", "opensearch", "postgresql", "valkey"]).optional().describe("Filter by engine."), limit: limitArg, verbose,
  }, async (a) => {
    const p = seg(a.project);
    const ids = await get(cfg, `/cloud/project/${p}/database/service`, { engine: a.engine });
    return fanOutView(await fanOut(ids, lim(a.limit), async (id) => {
      const d = await get(cfg, `/cloud/project/${p}/database/service/${seg(id)}`);
      return a.verbose ? d : { ...pick(d, ["id", "description", "engine", "version", "plan", "flavor", "nodeNumber", "status", "networkType", "deletionProtection", "backupTime"]), disk: d.disk?.size, region: d.nodes?.[0]?.region };
    }));
  });

  reg("cloud_volumes", "Block storage volumes and snapshots", "Block storage volumes with size, type and what they are attached to, or volume snapshots. Flags volumes attached to nothing, which are still billed.", {
    project, kind: z.enum(["volumes", "snapshots"]).optional().describe("Default volumes."), region: region.optional(), verbose,
  }, async (a) => {
    const p = seg(a.project);
    if (a.kind === "snapshots") {
      const rows = (await get(cfg, `/cloud/project/${p}/volume/snapshot`, { region: a.region })) as Json[];
      return a.verbose ? rows : { count: rows.length, items: rows.map((s) => pick(s, ["id", "name", "volumeId", "size", "region", "status", "creationDate"])) };
    }
    const rows = (await get(cfg, `/cloud/project/${p}/volume`, { region: a.region })) as Json[];
    const detached = rows.filter((v) => !(v.attachedTo ?? []).length);
    return a.verbose ? rows : {
      count: rows.length,
      totalGb: rows.reduce((s, v) => s + (Number(v.size) || 0), 0),
      detached: detached.map((v) => v.name || v.id),
      items: rows.map((v) => ({ ...pick(v, ["id", "name", "size", "type", "region", "status", "bootable"]), attachedTo: v.attachedTo ?? [] })),
    };
  });

  reg("cloud_networks", "Networks and floating IPs", "Private networks (vRack) and the public network of a project, or the floating IPs per region with what each is attached to.", {
    project, kind: z.enum(["private", "public", "floating_ips"]).optional().describe("Default private."), region: region.optional().describe("For floating_ips. Default every region."), verbose,
  }, async (a) => {
    const p = seg(a.project);
    if (a.kind === "floating_ips") {
      const r = await perRegion<Json>(await regionsOf(cfg, a.project, a.region), (rg) => get(cfg, `/cloud/project/${p}/region/${seg(rg)}/floatingip`));
      const items = r.items.map((f: Json) => (a.verbose ? f : { ...pick(f, ["id", "ip", "region", "status"]), attachedTo: f.associatedEntity?.id ?? null }));
      const unattached = r.items.filter((f: Json) => !f.associatedEntity?.id).map((f: Json) => f.ip);
      return { count: items.length, unattached, items, ...(r.skipped.length ? { skippedRegions: r.skipped } : {}) };
    }
    const rows = (await get(cfg, `/cloud/project/${p}/network/${a.kind === "public" ? "public" : "private"}`)) as Json[];
    return a.verbose ? rows : { count: rows.length, items: rows.map((n) => ({ ...pick(n, ["id", "name", "status", "type", "vlanId"]), regions: (n.regions ?? []).map((x: Json) => x.region) })) };
  });

  reg("cloud_loadbalancers", "Public Cloud load balancers", "Octavia load balancers per region with VIP, floating IP, flavor and operating status.", {
    project, region: region.optional().describe("Default every region."), verbose,
  }, async (a) => {
    const p = seg(a.project);
    const r = await perRegion<Json>(await regionsOf(cfg, a.project, a.region), (rg) => get(cfg, `/cloud/project/${p}/region/${seg(rg)}/loadbalancing/loadbalancer`));
    const items = r.items.map((l: Json) => (a.verbose ? l : { ...pick(l, ["id", "name", "region", "vipAddress", "operatingStatus", "provisioningStatus", "flavorId"]), floatingIp: l.floatingIp?.ip }));
    return { count: items.length, items, ...(r.skipped.length ? { skippedRegions: r.skipped } : {}) };
  });

  reg("cloud_storage", "Object Storage buckets", "S3-compatible Object Storage buckets per region with object count and size. Never reads object contents.", {
    project, region: region.optional().describe("Default every region."), verbose,
  }, async (a) => {
    const p = seg(a.project);
    const r = await perRegion<Json>(await regionsOf(cfg, a.project, a.region), (rg) => get(cfg, `/cloud/project/${p}/region/${seg(rg)}/storage`));
    const items = r.items.map((b: Json) => (a.verbose ? b : { ...pick(b, ["name", "region", "objectsCount", "createdAt", "virtualHost"]), sizeGb: Math.round(((Number(b.objectsSize) || 0) / 1e9) * 100) / 100 }));
    const totalGb = Math.round((r.items.reduce((s: number, b: Json) => s + (Number(b.objectsSize) || 0), 0) / 1e9) * 100) / 100;
    return { count: items.length, totalGb, items, ...(r.skipped.length ? { skippedRegions: r.skipped } : {}) };
  });

  reg("cloud_quota", "Public Cloud quotas and headroom", "Quotas per region with used and maximum instances, cores, RAM and volumes, and the percent used. Warns at 80 percent so a create does not fail on quota.", {
    project, region: region.optional(),
  }, async (a) => {
    const rows = ((await get(cfg, `/cloud/project/${seg(a.project)}/quota`)) as Json[]).filter((q) => !a.region || q.region === a.region);
    const items = rows.map((q) => {
      const i = q.instance ?? {};
      const v = q.volume ?? {};
      const use = { instances: pct(i.usedInstances, i.maxInstances), cores: pct(i.usedCores, i.maxCores), ram: pct(i.usedRAM, i.maxRam), volumeGb: pct(v.usedGigabytes, v.maxGigabytes) };
      const near = Object.entries(use).filter(([, n]) => (n ?? 0) >= 80).map(([k, n]) => `${k} ${n}%`);
      return { region: q.region, instances: `${i.usedInstances ?? "?"}/${i.maxInstances ?? "?"}`, cores: `${i.usedCores ?? "?"}/${i.maxCores ?? "?"}`, ramMb: `${i.usedRAM ?? "?"}/${i.maxRam ?? "?"}`, volumeGb: `${v.usedGigabytes ?? "?"}/${v.maxGigabytes ?? "?"}`, percentUsed: use, ...(near.length ? { warning: `near the limit: ${near.join(", ")}` } : {}) };
    });
    return { count: items.length, nearLimit: items.filter((x) => x.warning).map((x) => x.region), items };
  });

  reg("iam", "IAM policies, resources and groups", "OVHcloud IAM v2: access policies with their identities and actions, the resources IAM knows, or resource groups.", {
    kind: z.enum(["policies", "resources", "resource_groups"]).describe("What to list."), limit: limitArg, verbose,
  }, async (a) => {
    const path = { policies: "/iam/policy", resources: "/iam/resource", resource_groups: "/iam/resourceGroup" }[a.kind as "policies"];
    const r = await ovhRequestFull(cfg, { api: "v2", path });
    const rows = (Array.isArray(r.data) ? r.data : []) as Json[];
    const shown = rows.slice(0, lim(a.limit));
    const view = (x: Json) => {
      if (a.verbose) return x;
      if (a.kind === "policies") return { ...pick(x, ["id", "name", "description", "readOnly"]), identities: x.identities, actions: (x.permissions?.allow ?? []).map((p: Json) => p.action), resources: (x.resources ?? []).map((p: Json) => p.urn) };
      if (a.kind === "resources") return pick(x, ["urn", "name", "displayName", "type", "tags"]);
      return { ...pick(x, ["id", "name", "urn"]), resources: (x.resources ?? []).length };
    };
    return { total: rows.length, items: shown.map(view), ...(r.nextCursor || rows.length > shown.length ? { truncated: "More exist. Raise limit, or use ovh_request api v2 with all_pages." } : {}) };
  });
}
