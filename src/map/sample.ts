// A made-up estate for `map --demo` and `audit --demo`. Labelled as a sample everywhere.
// Made-up names on documentation IP ranges; plan prices are the DE catalog of 2026-11-29.
import { finalize } from "./totals.js";
import { billingFlags } from "./collect.js";
import type { Flag, InfraGraph, MapEdge, MapNode } from "./types.js";

const DAY = 86_400_000;
const risk = (code: string, text: string): Flag => ({ kind: "risk", code, text, monthly: null });
const waste = (code: string, text: string, monthly: number | null): Flag => ({ kind: "waste", code, text, monthly });

export function sampleGraph(now = Date.now()): InfraGraph {
  const acct = "Acme GmbH";
  const A = `a:${acct}`;
  const S = `p:${acct}/services`;
  const W = `p:${acct}/9f2c1d7e0b4a4c58a1e3d6f0c2b8e7a1`;
  const D = `p:${acct}/4b7e2a9c1d3f4e6a8b0c2d4e6f8a0b1c`;
  const iso = (days: number) => new Date(now + days * DAY).toISOString();
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const add = (n: Omit<MapNode, "account" | "flags" | "details"> & Partial<Pick<MapNode, "flags" | "details">>) => nodes.push({ account: acct, flags: [], details: {}, ...n });

  add({ id: A, kind: "account", label: acct, monthly: null, flags: [risk("cred_expiring", `This credential expires in 4 day(s) (${iso(4).slice(0, 10)}). Create a new one before then and run setup again.`), risk("cred_broad", "The API credential may write anywhere (/*) from any IP address.")], details: { nichandle: "ab12345-ovh", subsidiary: "DE", endpoint: "ovh-eu", credential_expires: iso(4) } });
  add({ id: S, kind: "project", label: "Services", parent: A, project: "Services", monthly: null, details: { holds: "VPS, dedicated servers, IPs, vRacks, domains and DNS zones" } });
  const loc = (p: string, project: string, code: string) => {
    const id = `${p}/loc:${code}`;
    add({ id, kind: "location", label: code, parent: p, project, location: code, monthly: null });
    return id;
  };
  const sbg = loc(S, "Services", "sbg");
  const gra = loc(S, "Services", "gra");
  const vps = (name: string, display: string, parent: string, code: string, state: string, monthly: number, model: string, cores: number, mem: number, disk: number, ip: string, opts: { backup?: boolean; snapshot?: boolean; renew?: string; next?: number } = {}) => {
    const flags: Flag[] = billingFlags(display, { monthly, renew: opts.renew ?? "automatic", next: iso(opts.next ?? 20) }, now);
    if (!opts.backup) flags.push(risk("vps_no_backup", "No automated backup is ordered. A disk failure or a bad change has no restore point."));
    if (!opts.snapshot) flags.push(risk("vps_no_snapshot", "No snapshot exists, so there is no quick rollback before risky changes."));
    if (state === "stopped") flags.push(waste("vps_stopped", "Stopped, but a VPS is billed whether it runs or not.", monthly));
    add({ id: `${S}/vps:${name}`, kind: "vps", label: display, parent, project: "Services", location: code, status: state, monthly, flags, details: { service_name: name, type: model, cores, memory_gb: mem, disk_gb: disk, backup: !!opts.backup, ip, renew: opts.renew ?? "automatic", next_billing: iso(opts.next ?? 20) } });
    return `${S}/vps:${name}`;
  };
  const web = vps("vps-3f9a21c4.vps.ovh.net", "web-prod", sbg, "sbg", "running", 23.49, "vps-2027-model4", 8, 24, 200, "203.0.113.10", { backup: true, snapshot: true });
  vps("vps-7b2e44d1.vps.ovh.net", "api-staging", sbg, "sbg", "running", 8.49, "vps-2027-model2", 4, 8, 75, "203.0.113.11");
  vps("vps-c81d09ef.vps.ovh.net", "old-wordpress", gra, "gra", "stopped", 4.49, "vps-2027-model1", 2, 4, 40, "203.0.113.12", { renew: "manual", next: 9 });
  const rbx = loc(S, "Services", "rbx");
  const ded = `${S}/ded:ns3012345.ip-198-51-100.eu`;
  add({ id: ded, kind: "dedicated", label: "db-primary", parent: rbx, project: "Services", location: "rbx", status: "ok", monthly: 74.99, flags: [risk("dedicated_no_monitoring", "OVHcloud monitoring is off, so a hardware failure is not picked up for you.")], details: { service_name: "ns3012345.ip-198-51-100.eu", type: "Advance-1", os: "ubuntu2404-server_64", ip: "198.51.100.20", power: "poweron", monitoring: false, renew: "automatic", next_billing: iso(14) } });

  const fip = `${S}/ip:198.51.100.64/30`;
  add({ id: fip, kind: "ip", label: "198.51.100.64/30", parent: S, project: "Services", monthly: 3, flags: [waste("ip_unrouted", "A failover IP that is not routed to any server.", 3)], details: { ip: "198.51.100.64/30", type: "failover", routed_to: null } });
  const wip = `${S}/ip:203.0.113.10/32`;
  add({ id: wip, kind: "ip", label: "203.0.113.10/32", parent: S, project: "Services", monthly: 0, details: { ip: "203.0.113.10/32", type: "vps", routed_to: "vps-3f9a21c4.vps.ovh.net" } });
  edges.push({ from: wip, to: web, kind: "routes" });
  const vrack = `${S}/vrack:pn-123456`;
  add({ id: vrack, kind: "vrack", label: "backend-net", parent: S, project: "Services", monthly: 0, details: { service_name: "pn-123456", dedicated_servers: 1, cloud_projects: 1 } });
  edges.push({ from: vrack, to: ded, kind: "member" });
  add({ id: `${S}/dom:acme-example.com`, kind: "domain", label: "acme-example.com", parent: S, project: "Services", status: "ok", monthly: 0.99, flags: billingFlags("acme-example.com", { monthly: 0.99, renew: "manual", next: iso(12) }, now), details: { transfer_locked: true, renew: "manual", next_billing: iso(12) } });
  add({ id: `${S}/dom:acme-example.org`, kind: "domain", label: "acme-example.org", parent: S, project: "Services", status: "ok", monthly: 0.99, flags: [risk("domain_transfer_open", "Transfer lock is off, so the domain can be moved to another registrar.")], details: { transfer_locked: false, renew: "automatic", next_billing: iso(160) } });
  add({ id: `${S}/zone:acme-example.com`, kind: "dns_zone", label: "acme-example.com", parent: S, project: "Services", monthly: 0, details: { dnssec_supported: true, anycast: false } });

  // Two Public Cloud projects.
  add({ id: W, kind: "project", label: "web-prod", parent: A, project: "web-prod", status: "ok", monthly: null, details: { project_id: W.split("/")[1]!, plan: "project.2018" } });
  const gra11 = loc(W, "web-prod", "GRA11");
  const inst = (P: string, project: string, parent: string, id: string, name: string, region: string, status: string, flavor: string, cores: number, mem: number, disk: number, hourly: number, ip: string, ssh = true) => {
    const monthly = Math.round(hourly * 730 * 100) / 100;
    const flags: Flag[] = [];
    if (!ssh) flags.push(risk("instance_no_ssh_key", "Created without an SSH key, so access relies on a password or nothing you control."));
    if (status === "SHUTOFF") flags.push(waste("instance_shutoff", "Shut off, but an instance is billed until it is deleted or shelved.", monthly));
    const nid = `${P}/inst:${id}`;
    add({ id: nid, kind: "instance", label: name, parent, project, location: region, status, monthly, costNote: "Hourly billing, catalog price times 730 hours.", flags, details: { type: flavor, cores, memory_gb: mem, disk_gb: disk, ip, ssh_key: ssh } });
    return nid;
  };
  const app1 = inst(W, "web-prod", gra11, "a1f0c2e4-0001", "app-1", "GRA11", "ACTIVE", "b3-8", 2, 8, 50, 0.0512, "203.0.113.30");
  inst(W, "web-prod", gra11, "a1f0c2e4-0002", "app-2", "GRA11", "ACTIVE", "b3-8", 2, 8, 50, 0.0512, "203.0.113.31");
  const vol = `${W}/vol:v-0001`;
  add({ id: vol, kind: "volume", label: "uploads", parent: app1, project: "web-prod", location: "GRA11", status: "in-use", monthly: 4.2, costNote: "Catalog price per GB-month.", details: { size_gb: 100, type: "classic" } });
  edges.push({ from: vol, to: app1, kind: "attached" });
  add({ id: `${W}/snap:s-0001`, kind: "snapshot", label: "app-1 before upgrade", parent: W, project: "web-prod", location: "GRA11", status: "active", monthly: 0.55, costNote: "Catalog price per GB-month.", flags: [waste("snapshot_old", "Taken 240 days ago. Old snapshots are rarely restored and keep costing per GB.", 0.55)], details: { size_gb: 50, created: iso(-240) } });

  add({ id: D, kind: "project", label: "data-lab", parent: A, project: "data-lab", status: "ok", monthly: null, details: { project_id: D.split("/")[1]!, plan: "project.2018" } });
  const de1 = loc(D, "data-lab", "DE1");
  inst(D, "data-lab", de1, "b2e1d3f5-0001", "notebook", "DE1", "SHUTOFF", "r3-32", 4, 32, 100, 0.1324, "203.0.113.40", false);
  add({ id: `${D}/vol:v-0002`, kind: "volume", label: "scratch", parent: de1, project: "data-lab", location: "DE1", status: "available", monthly: 2.1, costNote: "Catalog price per GB-month.", flags: [waste("volume_unattached", "Not attached to any instance, still billed per GB.", 2.1)], details: { size_gb: 50, type: "classic" } });

  const g = finalize({ source: "sample", currency: "EUR", vatNote: "Prices are net of VAT.", nodes, edges, errors: [], accountCount: 1 });
  return { ...g, caveats: ["SAMPLE DATA. Made-up names, documentation IP ranges, nothing from a real account.", ...g.caveats] };
}
