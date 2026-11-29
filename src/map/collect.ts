// Reads every configured OVHcloud account into one graph with a monthly cost per service.
// GET requests only, never a write. Prices come from /services and the public catalog.
import { hasCredentials, type OvhConfig } from "../config.js";
import { ovhRequest, type Query } from "../http.js";
import { seg } from "../security.js";
import { cloudAddonPrices, cloudPrices } from "../catalog.js";
import { credentialWarnings, type Rule } from "../setup/validate.js";
import { discoverAccounts, readStored, type AccountRef } from "./accounts.js";
import { settleWithLimit } from "./limit.js";
import { finalize } from "./totals.js";
import type { Flag, InfraGraph, MapEdge, MapNode } from "./types.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const waste = (code: string, text: string, monthly: number | null): Flag => ({ kind: "waste", code, text, monthly });
const risk = (code: string, text: string): Flag => ({ kind: "risk", code, text, monthly: null });
const info = (code: string, text: string): Flag => ({ kind: "info", code, text, monthly: null });

export const ACCOUNT_CONCURRENCY = 4;
/** Services read per list. Bigger estates are capped and say so in the caveats. */
const MAX_PER_LIST = 500;
const DAY_MS = 86_400_000;
const HOURS_PER_MONTH = 730;
export const SERVICES_PROJECT = "Services";
/** Transfer lock states that protect a domain. Anything else means it can be moved away. */
const LOCK_OK = new Set(["locked", "locking", "unavailable"]);

const round = (n: number) => Math.round(n * 100) / 100;
const get = (cfg: OvhConfig, path: string, query?: Query) => ovhRequest(cfg, { path, query }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function maybe<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch {
    return undefined;
  }
}

/** Lists ids, then reads each one, at most MAX_PER_LIST, with the client's own concurrency limit. */
async function each<T>(cfg: OvhConfig, path: string, read: (id: string) => Promise<T>, cut: string[]): Promise<Array<{ id: string; v: T }>> {
  const ids = ((await maybe(get(cfg, path))) ?? []) as unknown[];
  const list = (Array.isArray(ids) ? ids : []).map(String);
  if (list.length > MAX_PER_LIST) cut.push(`${path} (${list.length}, read ${MAX_PER_LIST})`);
  const got = await Promise.all(list.slice(0, MAX_PER_LIST).map(async (id) => ({ id, v: await maybe(read(id)) })));
  return got.filter((x) => x.v !== undefined) as Array<{ id: string; v: T }>;
}

export interface ServiceBilling {
  monthly: number | null;
  /** "automatic", "manual", or what OVHcloud reports. */
  renew?: string;
  state?: string;
  /** Next renewal or expiry, ISO date. */
  next?: string;
}

const MONTHS: Record<string, number> = { month: 1, months: 1, year: 12, years: 12, day: 1 / 30, days: 1 / 30 };

/** Monthly price from a /services billing block: the price divided by its interval in months. */
export function monthlyFromPricing(p: Json | undefined): number | null {
  const value = p?.price?.value;
  if (!p || typeof value !== "number") return null;
  const months = (Number(p.interval) || 1) * (MONTHS[String(p.intervalUnit ?? "month").toLowerCase()] ?? 1);
  return round(value / months);
}

/** Which API a service belongs to, from its route, so a domain and its zone never share a price. */
export function serviceKind(routePath: unknown): string {
  const p = typeof routePath === "string" ? routePath : "";
  if (p.startsWith("/domain/zone")) return "zone";
  for (const [prefix, kind] of [["/domain", "domain"], ["/vps", "vps"], ["/dedicated/server", "dedicated"], ["/ip", "ip"], ["/vrack", "vrack"], ["/cloud/project", "cloud"]] as const) if (p.startsWith(prefix)) return kind;
  return "any";
}

/** /services, keyed by kind and the resource name every other API uses (vps-abc.vps.ovh.net). */
async function readServices(cfg: OvhConfig, cut: string[]): Promise<Map<string, ServiceBilling>> {
  const rows = await each(cfg, "/services", (id) => get(cfg, `/services/${seg(id)}`), cut);
  const out = new Map<string, ServiceBilling>();
  for (const { v: s } of rows as Array<{ v: Json }>) {
    const name = s?.resource?.name;
    if (typeof name !== "string") continue;
    const b = s.billing ?? {};
    out.set(`${serviceKind(s.route?.path)}:${name}`, {
      monthly: monthlyFromPricing(b.pricing),
      renew: b.renew?.current?.mode ?? undefined,
      state: b.lifecycle?.current?.state ?? undefined,
      next: b.nextBillingDate ?? b.expirationDate ?? undefined,
    });
  }
  return out;
}

/** Billing flags every service shares: manual renewal, expiry soon, unpaid or suspended. */
export function billingFlags(name: string, s: ServiceBilling | undefined, now: number): Flag[] {
  if (!s) return [];
  const flags: Flag[] = [];
  const manual = !!s.renew && s.renew !== "automatic";
  const left = s.next ? (Date.parse(s.next) - now) / DAY_MS : NaN;
  if (s.state && /unpaid|rupture|suspend/i.test(s.state)) flags.push(risk("service_unpaid", `${name} is ${s.state}. OVHcloud stops it if the bill stays open.`));
  if (manual && Number.isFinite(left) && left <= 30) flags.push(risk("expiring_soon", `${name} expires ${left <= 0 ? "now" : `in ${Math.max(1, Math.round(left))} day(s)`} (${s.next!.slice(0, 10)}) and is not renewed automatically.`));
  else if (manual) flags.push(risk("renew_manual", `${name} renews by hand (${s.renew}). Forget it once and the service stops.`));
  return flags;
}

/** Everything one account contains, as nodes and edges. Exported for tests. */
export async function collectAccount(ref: AccountRef, now = Date.now()): Promise<{ nodes: MapNode[]; edges: MapEdge[]; errors: Array<{ project: string; account: string; error: string }>; currency: string; cut: string[] }> {
  const { cfg, name: acct } = ref;
  const cut: string[] = [];
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const errors: Array<{ project: string; account: string; error: string }> = [];
  const A = `a:${acct}`;

  const [me, cred, services] = await Promise.all([get(cfg, "/me"), maybe(get(cfg, "/auth/currentCredential")), readServices(cfg, cut)]);
  const currency = me?.currency?.code ?? "EUR";
  const sub = me?.ovhSubsidiary ?? cfg.subsidiary ?? "FR";
  const accountNode: MapNode = { id: A, kind: "account", label: acct, account: acct, monthly: null, flags: [], details: { nichandle: me?.nichandle ?? null, subsidiary: sub, endpoint: cfg.endpoint, credential_expires: cred?.expiration ?? null } };
  nodes.push(accountNode);

  // The credential itself is the first thing the audit looks at.
  if (cred) {
    const rules = (cred.rules ?? []) as Rule[];
    const days = cred.expiration ? (Date.parse(cred.expiration) - now) / DAY_MS : Infinity;
    if (days < 7) accountNode.flags.push(risk("cred_expiring", credentialWarnings([], cred.expiration, now)[0] ?? "The API credential expires within a week."));
    if (rules.some((r) => r.method.toUpperCase() === "DELETE")) accountNode.flags.push(risk("cred_delete_rights", "The API credential may DELETE. A mistaken or injected call can remove a service for good."));
    const broad = rules.some((r) => r.path === "/*" && r.method.toUpperCase() !== "GET");
    const ipLocked = Array.isArray(cred.allowedIPs) && cred.allowedIPs.length > 0;
    if (broad && !ipLocked) accountNode.flags.push(risk("cred_broad", "The API credential may write anywhere (/*) from any IP address."));
  }

  const servicesP = `p:${acct}/services`;
  let servicesProject: MapNode | undefined;
  const ensureServices = (): string => {
    if (!servicesProject) {
      servicesProject = { id: servicesP, kind: "project", label: SERVICES_PROJECT, parent: A, project: SERVICES_PROJECT, account: acct, monthly: null, flags: [], details: { holds: "VPS, dedicated servers, IPs, vRacks, domains and DNS zones" } };
      nodes.push(servicesProject);
    }
    return servicesP;
  };
  const locs = new Set<string>();
  const locationIn = (projectId: string, project: string, code: string): string => {
    const key = `${projectId}/loc:${code}`;
    if (!locs.has(key)) {
      locs.add(key);
      nodes.push({ id: key, kind: "location", label: code, parent: projectId, project, account: acct, location: code, monthly: null, flags: [], details: {} });
    }
    return key;
  };
  const priced = (kind: string, name: string) => services.get(`${kind}:${name}`) ?? services.get(`any:${name}`);

  // VPS: details, datacenter, backup option, snapshot, IPs.
  const vps = await each(cfg, "/vps", async (s) => {
    const p = `/vps/${seg(s)}`;
    const [v, dc, backup, snap, ips] = await Promise.all([get(cfg, p), maybe(get(cfg, `${p}/datacenter`)), maybe(get(cfg, `${p}/automatedBackup`)), maybe(get(cfg, `${p}/snapshot`)), maybe(get(cfg, `${p}/ips`))]);
    return { v, dc, backup, snap, ips };
  }, cut);
  for (const { id: s, v: r } of vps as Array<{ id: string; v: Json }>) {
    const code = String(r.dc?.name ?? r.v?.zone ?? "unknown").replace(/^Region OpenStack: /i, "");
    const bill = priced("vps", s);
    const flags = billingFlags(r.v?.displayName || s, bill, now);
    const backupOn = !!r.backup && r.backup.state !== "disabled";
    if (!backupOn) flags.push(risk("vps_no_backup", "No automated backup is ordered. A disk failure or a bad change has no restore point."));
    if (!r.snap) flags.push(risk("vps_no_snapshot", "No snapshot exists, so there is no quick rollback before risky changes."));
    if (r.v?.state === "stopped") flags.push(waste("vps_stopped", "Stopped, but a VPS is billed whether it runs or not.", bill?.monthly ?? null));
    nodes.push({
      id: `${ensureServices()}/vps:${s}`, kind: "vps", label: r.v?.displayName || s, parent: locationIn(servicesP, SERVICES_PROJECT, code), project: SERVICES_PROJECT, account: acct, location: code,
      status: r.v?.state, monthly: bill?.monthly ?? null, ...(bill ? {} : { costNote: "No price in /services for this VPS." }), flags,
      details: { service_name: s, type: r.v?.model?.name ?? null, cores: r.v?.model?.vcore ?? null, memory_gb: typeof r.v?.model?.memory === "number" ? Math.round(r.v.model.memory / 1024) : null, disk_gb: r.v?.model?.disk ?? null, backup: backupOn, ip: Array.isArray(r.ips) ? r.ips.join(", ") : null, renew: bill?.renew ?? null, next_billing: bill?.next ?? null },
    });
  }

  // Dedicated servers.
  const ded = await each(cfg, "/dedicated/server", (s) => get(cfg, `/dedicated/server/${seg(s)}`), cut);
  for (const { id: s, v: d } of ded as Array<{ id: string; v: Json }>) {
    const code = String(d.datacenter ?? "unknown");
    const bill = priced("dedicated", s);
    const flags = billingFlags(d.reverse || s, bill, now);
    if (d.monitoring === false) flags.push(risk("dedicated_no_monitoring", "OVHcloud monitoring is off, so a hardware failure is not picked up for you."));
    nodes.push({
      id: `${ensureServices()}/ded:${s}`, kind: "dedicated", label: d.reverse || s, parent: locationIn(servicesP, SERVICES_PROJECT, code), project: SERVICES_PROJECT, account: acct, location: code,
      status: d.state, monthly: bill?.monthly ?? null, ...(bill ? {} : { costNote: "No price in /services for this server." }), flags,
      details: { service_name: s, type: d.commercialRange ?? null, os: d.os ?? null, ip: d.ip ?? null, power: d.powerState ?? null, monitoring: d.monitoring ?? null, renew: bill?.renew ?? null, next_billing: bill?.next ?? null },
    });
  }

  // Public Cloud projects: instances and volumes per region, snapshots on the project shelf.
  const projects = await each(cfg, "/cloud/project", (p) => get(cfg, `/cloud/project/${seg(p)}`), cut);
  const [prices, addons] = projects.length ? await Promise.all([maybe(cloudPrices(cfg, sub)), maybe(cloudAddonPrices(cfg, sub))]) : [undefined, undefined];
  await Promise.all((projects as Array<{ id: string; v: Json }>).map(async ({ id: pid, v: proj }) => {
    const label = proj.description || pid;
    const P = `p:${acct}/${pid}`;
    nodes.push({ id: P, kind: "project", label, parent: A, project: label, account: acct, status: proj.status, monthly: null, flags: [], details: { project_id: pid, plan: proj.planCode ?? null } });
    const base = `/cloud/project/${seg(pid)}`;
    const [inst, vols, snaps] = await Promise.allSettled([get(cfg, `${base}/instance`), get(cfg, `${base}/volume`), get(cfg, `${base}/snapshot`)]);
    if (inst.status === "rejected") errors.push({ project: label, account: acct, error: inst.reason instanceof Error ? inst.reason.message : String(inst.reason) });
    const instanceIds = new Map<string, string>();
    for (const i of (inst.status === "fulfilled" && Array.isArray(inst.value) ? inst.value : []) as Json[]) {
      const flavor = String(i.planCode ?? "").replace(/\.(consumption|monthly\.postpaid).*$/, "");
      const p = prices?.prices.get(flavor);
      const monthlyBilling = !!i.monthlyBilling || /monthly/.test(String(i.planCode ?? ""));
      const monthly = monthlyBilling ? (p?.monthly ?? null) : typeof p?.hourly === "number" ? round(p.hourly * HOURS_PER_MONTH) : null;
      const flags: Flag[] = [];
      if (!i.sshKeyId) flags.push(risk("instance_no_ssh_key", "Created without an SSH key, so access relies on a password or nothing you control."));
      if (i.status === "SHUTOFF") flags.push(waste("instance_shutoff", "Shut off, but an instance is billed until it is deleted or shelved.", monthly));
      const id = `${P}/inst:${i.id}`;
      instanceIds.set(String(i.id), id);
      nodes.push({
        id, kind: "instance", label: i.name || i.id, parent: locationIn(P, label, String(i.region ?? "unknown")), project: label, account: acct, location: i.region,
        status: i.status, monthly, costNote: monthlyBilling ? "Monthly billing, catalog price." : "Hourly billing, catalog price times 730 hours.", flags,
        details: { type: flavor || null, cores: p?.cores ?? null, memory_gb: p?.ramGb ?? null, disk_gb: p?.diskGb ?? null, ip: (i.ipAddresses ?? []).filter((x: Json) => x.type === "public").map((x: Json) => x.ip).join(", ") || null, ssh_key: !!i.sshKeyId },
      });
    }
    for (const v of (vols.status === "fulfilled" && Array.isArray(vols.value) ? vols.value : []) as Json[]) {
      const perGb = addons?.get(`volume.${v.type}.monthly.postpaid`) ?? addons?.get("volume.classic.monthly.postpaid");
      const monthly = typeof perGb === "number" && typeof v.size === "number" ? round(perGb * v.size) : null;
      const attached = (v.attachedTo ?? []) as string[];
      const host = attached.length === 1 ? instanceIds.get(String(attached[0])) : undefined;
      const flags = attached.length ? [] : [waste("volume_unattached", "Not attached to any instance, still billed per GB.", monthly)];
      const id = `${P}/vol:${v.id}`;
      nodes.push({ id, kind: "volume", label: v.name || v.id, parent: host ?? locationIn(P, label, String(v.region ?? "unknown")), project: label, account: acct, location: v.region, status: v.status, monthly, costNote: "Catalog price per GB-month.", flags, details: { size_gb: v.size ?? null, type: v.type ?? null } });
      for (const a of attached) {
        const target = instanceIds.get(String(a));
        if (target) edges.push({ from: id, to: target, kind: "attached" });
      }
    }
    const snapPerGb = addons?.get("snapshot.monthly.postpaid");
    for (const s of (snaps.status === "fulfilled" && Array.isArray(snaps.value) ? snaps.value : []) as Json[]) {
      const sizeGb = typeof s.size === "number" ? s.size : null;
      const monthly = typeof snapPerGb === "number" && sizeGb !== null ? round(snapPerGb * sizeGb) : null;
      const ageDays = s.creationDate ? (now - Date.parse(s.creationDate)) / DAY_MS : 0;
      const flags = ageDays > 180 ? [waste("snapshot_old", `Taken ${Math.round(ageDays)} days ago. Old snapshots are rarely restored and keep costing per GB.`, monthly)] : [];
      nodes.push({ id: `${P}/snap:${s.id}`, kind: "snapshot", label: s.name || s.id, parent: P, project: label, account: acct, location: s.region, status: s.status, monthly, costNote: "Catalog price per GB-month.", flags, details: { size_gb: sizeGb, created: s.creationDate ?? null } });
    }
  }));

  // IP blocks, vRacks, domains and DNS zones sit on the Services shelf.
  const routable = new Map(nodes.filter((n) => n.kind === "vps" || n.kind === "dedicated").map((n) => [String(n.details.service_name), n.id]));
  const ips = await each(cfg, "/ip", (b) => get(cfg, `/ip/${seg(b)}`), cut);
  for (const { id: block, v: d } of ips as Array<{ id: string; v: Json }>) {
    const routed = d.routedTo?.serviceName as string | undefined;
    const bill = priced("ip", block);
    const flags = billingFlags(block, bill, now);
    if (!routed && d.type === "failover") flags.push(waste("ip_unrouted", "A failover IP that is not routed to any server.", bill?.monthly ?? null));
    const id = `${ensureServices()}/ip:${block}`;
    nodes.push({ id, kind: "ip", label: block, parent: servicesP, project: SERVICES_PROJECT, account: acct, monthly: bill?.monthly ?? null, flags, details: { ip: block, type: d.type ?? null, routed_to: routed ?? null, description: d.description ?? null } });
    const to = routed ? routable.get(routed) : undefined;
    if (to) edges.push({ from: id, to, kind: "routes" });
  }
  const vracks = await each(cfg, "/vrack", async (s) => {
    const [v, servers, clouds] = await Promise.all([get(cfg, `/vrack/${seg(s)}`), maybe(get(cfg, `/vrack/${seg(s)}/dedicatedServer`)), maybe(get(cfg, `/vrack/${seg(s)}/cloudProject`))]);
    return { v, servers: (servers ?? []) as string[], clouds: (clouds ?? []) as string[] };
  }, cut);
  for (const { id: s, v: r } of vracks as Array<{ id: string; v: Json }>) {
    const id = `${ensureServices()}/vrack:${s}`;
    const flags: Flag[] = r.servers.length + r.clouds.length === 0 ? [info("vrack_empty", "No server or cloud project is connected to this vRack.")] : [];
    nodes.push({ id, kind: "vrack", label: r.v?.name || s, parent: servicesP, project: SERVICES_PROJECT, account: acct, monthly: priced("vrack", s)?.monthly ?? 0, flags, details: { service_name: s, dedicated_servers: r.servers.length, cloud_projects: r.clouds.length } });
    for (const d of r.servers) {
      const to = routable.get(d);
      if (to) edges.push({ from: id, to, kind: "member" });
    }
  }
  const domains = await each(cfg, "/domain", (d) => get(cfg, `/domain/${seg(d)}`), cut);
  for (const { id: d, v: r } of domains as Array<{ id: string; v: Json }>) {
    const bill = priced("domain", d);
    const flags = billingFlags(d, bill, now);
    if (typeof r.transferLockStatus === "string" && !LOCK_OK.has(r.transferLockStatus)) flags.push(risk("domain_transfer_open", "Transfer lock is off, so the domain can be moved to another registrar."));
    nodes.push({ id: `${ensureServices()}/dom:${d}`, kind: "domain", label: d, parent: servicesP, project: SERVICES_PROJECT, account: acct, status: r.state ?? undefined, monthly: bill?.monthly ?? null, flags, details: { transfer_locked: typeof r.transferLockStatus === "string" ? LOCK_OK.has(r.transferLockStatus) : null, name_servers: r.nameServerType ?? null, renew: bill?.renew ?? null, next_billing: bill?.next ?? null } });
  }
  const zones = await each(cfg, "/domain/zone", (z) => get(cfg, `/domain/zone/${seg(z)}`), cut);
  for (const { id: z, v: r } of zones as Array<{ id: string; v: Json }>) {
    const bill = priced("zone", z);
    nodes.push({ id: `${ensureServices()}/zone:${z}`, kind: "dns_zone", label: z, parent: servicesP, project: SERVICES_PROJECT, account: acct, monthly: bill?.monthly ?? 0, flags: billingFlags(z, bill, now), details: { dnssec_supported: r.dnssecSupported ?? null, anycast: r.hasDnsAnycast ?? null } });
  }

  // Unpaid orders from the last 30 days and open carts, both on the account.
  const since = new Date(now - 30 * DAY_MS).toISOString().slice(0, 10);
  const orders = ((await maybe(get(cfg, "/me/order", { "date.from": since }))) ?? []) as unknown[];
  const statuses = await Promise.all((Array.isArray(orders) ? orders : []).slice(0, 50).map((o) => maybe(get(cfg, `/me/order/${seg(String(o))}/status`))));
  const unpaid = statuses.filter((s) => s === "notPaid").length;
  if (unpaid) accountNode.flags.push(risk("order_unpaid", `${unpaid} order(s) from the last 30 days are not paid. The services in them are not delivered until they are.`));
  const carts = ((await maybe(get(cfg, "/order/cart"))) ?? []) as unknown[];
  if (Array.isArray(carts) && carts.length) accountNode.flags.push(info("carts_open", `${carts.length} open order cart(s). They expire by themselves; delete them to keep the account tidy.`));
  return { nodes, edges, errors, currency, cut };
}

export async function collectGraph(cfg: OvhConfig, env: NodeJS.ProcessEnv = process.env, opts: { workspace?: string; accounts?: AccountRef[]; now?: number } = {}): Promise<InfraGraph> {
  const all = opts.accounts ?? discoverAccounts(cfg, env, readStored(env));
  const accounts = all.filter((a) => opts.workspace === undefined || a.workspace === opts.workspace).filter((a) => hasCredentials(a.cfg));
  const results = await settleWithLimit(accounts, ACCOUNT_CONCURRENCY, (a) => collectAccount(a, opts.now));
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const errors: Array<{ project: string; account: string; error: string }> = [];
  const cut: string[] = [];
  let currency = "EUR";
  results.forEach((r, i) => {
    const a = accounts[i]!;
    if (r.status === "rejected") {
      nodes.push({ id: `a:${a.name}`, kind: "account", label: a.name, account: a.name, monthly: null, flags: [risk("account_unreadable", "OVHcloud refused or did not answer for this account.")], details: { endpoint: a.cfg.endpoint } });
      errors.push({ project: "(account)", account: a.name, error: r.reason instanceof Error ? r.reason.message : String(r.reason) });
      return;
    }
    nodes.push(...r.value.nodes);
    edges.push(...r.value.edges);
    errors.push(...r.value.errors);
    cut.push(...r.value.cut);
    if (i === 0) currency = r.value.currency;
  });
  const g = finalize({ source: "live", currency, vatNote: "Prices are net of VAT.", nodes, edges, errors, accountCount: accounts.length, cut });
  return opts.workspace === undefined ? g : { ...g, workspace: opts.workspace };
}
