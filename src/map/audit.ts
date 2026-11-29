// The OVHcloud audit: what is wrong, why it matters, fix steps in the Control Panel and with
// this MCP, and the money at stake. Pure and cheap, so it runs on every map build.
import type { InfraGraph, MapNode } from "./types.js";
import { code, md } from "../text.js";

export type Severity = "critical" | "high" | "medium" | "low";
export type Category = "security" | "cost" | "reliability" | "hygiene";

export interface AuditFinding {
  code: string;
  severity: Severity;
  category: Category;
  title: string;
  resource: { id: string; kind: MapNode["kind"]; label: string; account: string; project?: string; location?: string };
  what: string;
  why: string;
  console: string[];
  mcp: string[];
  /** Money this fix saves per month, when it is known. */
  monthlySaving: number | null;
}

export interface AuditScope {
  account: string;
  project?: string;
  score: number;
  findings: number;
  monthlySaving: number;
}

export interface AuditReport {
  generatedAt: string;
  score: number;
  grade: "A" | "B" | "C" | "D" | "E";
  monthlySaving: number;
  counts: Record<Severity, number>;
  findings: AuditFinding[];
  scopes: AuditScope[];
  /** Said out loud so nobody reads silence as an all clear. */
  limits: string[];
}

interface Playbook {
  severity: Severity;
  category: Category;
  title: string;
  why: string;
  console: (n: MapNode) => string[];
  mcp: (n: MapNode) => string[];
}

// Names are rendered as code spans, never inside quoted instructions, so they stay data.
const nm = (n: MapNode) => code(n.label);
const svc = (n: MapNode) => code(String(n.details.service_name ?? n.label));
const PANEL = "the OVHcloud Control Panel";
const bareMetal = (n: MapNode, section: string) => `In ${PANEL}, open Bare Metal Cloud, then ${section}, then ${svc(n)}.`;
const cloud = (n: MapNode) => `In ${PANEL}, open Public Cloud, pick project ${code(n.project ?? "")}, then ${n.kind === "volume" ? "Block Storage" : n.kind === "snapshot" ? "Instance Backup" : "Instances"}.`;

const PLAYBOOK: Record<string, Playbook> = {
  service_unpaid: {
    severity: "critical",
    category: "reliability",
    title: "Service is unpaid or suspended",
    why: "OVHcloud suspends and then deletes services with an open bill. Data on them can be lost.",
    console: () => [`In ${PANEL}, open your account menu, then Billing, then My bills, and pay the open bill.`, "Check the payment method under Payment methods so the next renewal goes through."],
    mcp: (n) => [`Ask: show my unpaid bills (billing with kind bills), then which services they cover. ${nm(n)} is the one flagged here.`],
  },
  account_unreadable: {
    severity: "high",
    category: "reliability",
    title: "Account could not be read",
    why: "Nothing in this account is mapped or audited while OVHcloud refuses the credential.",
    console: () => ["Run npx ovh-mcp doctor to see why OVHcloud refused it.", "Create new keys at the createToken page doctor prints, then run npx ovh-mcp setup again."],
    mcp: () => ["Ask: check my OVHcloud credential (ovh_account)."],
  },
  cred_expiring: {
    severity: "high",
    category: "security",
    title: "API credential expires within a week",
    why: "When it expires every assistant, script and this map stop working at once, often at a bad moment.",
    console: () => ["Create a new credential at the createToken page with Unlimited validity, or a date far enough ahead.", "Run npx ovh-mcp setup with the new keys. It replaces the old ones in every app it wires."],
    mcp: () => ["Ask: show my credential expiry (ovh_account)."],
  },
  cred_delete_rights: {
    severity: "medium",
    category: "security",
    title: "API credential may delete",
    why: "A wrong or injected call can terminate a service for good. Most assistant work needs only GET, POST and PUT.",
    console: () => ["Create a credential with GET, POST and PUT on /* only.", "Run npx ovh-mcp setup with it, then revoke the old credential."],
    mcp: () => ["Ask: list my API credentials (ovh_request GET /me/api/credential), then revoke the old one (ovh_request DELETE /me/api/credential/<id>, needs confirm)."],
  },
  cred_broad: {
    severity: "low",
    category: "security",
    title: "API credential may write anywhere, from any IP",
    why: "A leaked key works from anywhere. Narrow paths or an IP restriction limit what a leak can do.",
    console: () => ["Create a credential limited to the paths you use, for example /vps/* and /cloud/*, or restricted to your IP.", "Run npx ovh-mcp setup with it, then revoke the broad one."],
    mcp: () => ["Ask: show my credential rights (ovh_account)."],
  },
  order_unpaid: {
    severity: "high",
    category: "cost",
    title: "Recent order is not paid",
    why: "OVHcloud does not deliver an unpaid order, and the price can change if it lapses.",
    console: () => [`In ${PANEL}, open Billing, then My orders, and pay or cancel the order.`],
    mcp: () => ["Ask: list my orders from this month (billing with kind orders)."],
  },
  carts_open: {
    severity: "low",
    category: "hygiene",
    title: "Open order carts",
    why: "Carts expire by themselves, but old quotes make it harder to see what was really ordered.",
    console: () => ["Nothing to do in the Control Panel. Carts are an API object and expire after their expiry time."],
    mcp: () => ["Ask: clean up the order carts vps_quote left behind (cart_cleanup)."],
  },
  expiring_soon: {
    severity: "high",
    category: "reliability",
    title: "Service expires soon and is not renewed automatically",
    why: "When it expires OVHcloud suspends the service, then deletes it with its data.",
    console: (n) => [`In ${PANEL}, open your account menu, then Billing, then My services, find ${svc(n)}.`, "Renew it now, or switch it to automatic renewal."],
    mcp: (n) => [`Ask: show the renewal settings of ${svc(n)} (billing with kind services).`],
  },
  renew_manual: {
    severity: "medium",
    category: "reliability",
    title: "Service renews by hand",
    why: "One missed renewal stops the service. Automatic renewal removes the date you have to remember.",
    console: (n) => [`In ${PANEL}, open Billing, then My services, find ${svc(n)}, and choose automatic renewal.`],
    mcp: (n) => [`Ask: show the renewal settings of ${svc(n)} (billing with kind services).`],
  },
  vps_no_backup: {
    severity: "medium",
    category: "reliability",
    title: "VPS has no automated backup",
    why: "Without the backup option a disk failure, a bad upgrade or ransomware leaves no restore point.",
    console: (n) => [bareMetal(n, "Virtual private servers"), "In the Automated backup section, order the option, then check the daily backup time."],
    mcp: (n) => [`Ask: show backup options for ${svc(n)} (vps_backup_info).`],
  },
  vps_no_snapshot: {
    severity: "low",
    category: "reliability",
    title: "VPS has no snapshot",
    why: "A snapshot before an upgrade or a config change gives a rollback in minutes.",
    console: (n) => [bareMetal(n, "Virtual private servers"), "In the Snapshot section, order the option if needed, then take a snapshot."],
    mcp: (n) => [`Ask: take a snapshot of ${svc(n)} (vps_snapshot with action create, needs the snapshot option).`],
  },
  vps_stopped: {
    severity: "high",
    category: "cost",
    title: "Stopped VPS is still billed",
    why: "A VPS is billed whether it runs or not. Only terminating it ends the cost.",
    console: (n) => [bareMetal(n, "Virtual private servers"), "Start it if it is needed, or terminate it at the end of the paid period."],
    mcp: (n) => [`Ask: what would terminating ${svc(n)} lose and keep (termination_preview)?`],
  },
  dedicated_no_monitoring: {
    severity: "low",
    category: "reliability",
    title: "Dedicated server monitoring is off",
    why: "With monitoring on, OVHcloud technicians react to a server that stops answering ping.",
    console: (n) => [bareMetal(n, "Dedicated servers"), "In General information, switch Monitoring on."],
    mcp: (n) => [`Ask: switch on monitoring for ${svc(n)} (ovh_request PUT /dedicated/server/<name> with monitoring true).`],
  },
  instance_no_ssh_key: {
    severity: "medium",
    category: "security",
    title: "Instance has no SSH key",
    why: "Without a key, access depends on a password sent by email or a console session, which is easier to lose or steal.",
    console: (n) => [cloud(n), `Add a key under SSH keys, then rebuild ${nm(n)} with it, or add the key inside the server.`],
    mcp: (n) => [`Ask: list my SSH keys (ssh_keys with this project), then add one to ${nm(n)}.`],
  },
  instance_shutoff: {
    severity: "high",
    category: "cost",
    title: "Shut-off instance is still billed",
    why: "A shut-off instance keeps its resources and is billed. Delete it, or shelve it to stop compute billing.",
    console: (n) => [cloud(n), `Open ${nm(n)}, create a backup if you may need it, then delete or shelve it.`],
    mcp: (n) => [`Ask: what would deleting ${nm(n)} lose (termination_preview), then delete it (cloud_delete_instance with confirm).`],
  },
  volume_unattached: {
    severity: "medium",
    category: "cost",
    title: "Volume is not attached",
    why: "A detached volume is billed per GB every month and serves nothing.",
    console: (n) => [cloud(n), `Attach ${nm(n)} to an instance, or take a backup and delete it.`],
    mcp: (n) => [`Ask: delete volume ${nm(n)} (ovh_request DELETE on the volume, needs confirm).`],
  },
  snapshot_old: {
    severity: "low",
    category: "cost",
    title: "Old snapshot",
    why: "Snapshots older than six months are rarely restored and keep costing per GB.",
    console: (n) => [cloud(n), `Delete ${nm(n)} if nothing depends on it.`],
    mcp: (n) => [`Ask: delete snapshot ${nm(n)} (ovh_request DELETE on the snapshot, needs confirm).`],
  },
  ip_unrouted: {
    severity: "medium",
    category: "cost",
    title: "Failover IP is not routed",
    why: "An unused failover IP is still billed, and an IP with no owner is easy to forget about.",
    console: (n) => [`In ${PANEL}, open Bare Metal Cloud, then Network, then IP, find ${nm(n)}.`, "Move it to a server, or terminate it."],
    mcp: (n) => [`Ask: show IP block ${nm(n)} (ip_list).`],
  },
  domain_transfer_open: {
    severity: "medium",
    category: "security",
    title: "Domain transfer lock is off",
    why: "With the lock off, a stolen account or a social-engineering attack can move the domain to another registrar.",
    console: (n) => [`In ${PANEL}, open Web Cloud, then Domain names, then ${nm(n)}.`, "Switch the transfer protection on."],
    mcp: (n) => [`Ask: show the transfer lock of ${nm(n)} (domains), then switch it on through ovh_request after checking the endpoint in the API console.`],
  },
  vrack_empty: {
    severity: "low",
    category: "hygiene",
    title: "Empty vRack",
    why: "An unused private network is clutter, and makes it harder to see which network is real.",
    console: (n) => [`In ${PANEL}, open Bare Metal Cloud, then Network, then vRack private network, and remove ${nm(n)} if it is not planned.`],
    mcp: (n) => [`Ask: show vRack ${nm(n)} (vrack_list).`],
  },
  single_location: {
    severity: "low",
    category: "reliability",
    title: "All instances in one region",
    why: "An incident in one region takes every instance in this project down together.",
    console: (n) => [`In ${PANEL}, open Public Cloud, project ${code(n.project ?? n.label)}, and add capacity in a second region.`],
    mcp: (n) => [`Ask: which regions can project ${nm(n)} use (cloud_regions)?`],
  },
  fallback: {
    severity: "low",
    category: "hygiene",
    title: "Worth a look",
    why: "Flagged on the map.",
    console: (n) => [`Open ${nm(n)} in ${PANEL}.`],
    mcp: (n) => [`Ask: show me ${nm(n)}.`],
  },
};

// Info notes worth acting on. Other info notes stay on the map only.
const ACTIONABLE_INFO = new Set(["carts_open", "vrack_empty"]);
const SEVERITY_WEIGHT: Record<Severity, number> = { critical: 25, high: 12, medium: 6, low: 2 };
const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

const round = (n: number) => Math.round(n * 100) / 100;

export function playbookCodes(): string[] {
  return Object.keys(PLAYBOOK).filter((c) => c !== "fallback");
}

function finding(code: string, n: MapNode, what: string, saving: number | null): AuditFinding {
  const pb = PLAYBOOK[code] ?? PLAYBOOK.fallback!;
  return {
    code,
    severity: pb.severity,
    category: pb.category,
    title: pb.title,
    resource: { id: n.id, kind: n.kind, label: n.label, account: n.account, project: n.project, location: n.location },
    what,
    why: pb.why,
    console: pb.console(n),
    mcp: pb.mcp(n),
    monthlySaving: saving,
  };
}

const score = (fs: AuditFinding[]): number => Math.max(0, 100 - fs.reduce((s, f) => s + SEVERITY_WEIGHT[f.severity], 0));
const grade = (s: number): AuditReport["grade"] => (s >= 90 ? "A" : s >= 75 ? "B" : s >= 60 ? "C" : s >= 40 ? "D" : "E");

/** Builds the audit from a finished map. */
export function audit(graph: Pick<InfraGraph, "nodes">, now = new Date()): AuditReport {
  const out: AuditFinding[] = [];
  const { nodes } = graph;
  for (const n of nodes) {
    for (const f of n.flags) {
      if (f.kind === "info" && !ACTIONABLE_INFO.has(f.code ?? "")) continue;
      out.push(finding(f.code ?? "fallback", n, f.text, f.kind === "waste" ? f.monthly : null));
    }
  }

  // Checks that need the whole project. Nodes are grouped once, so this stays linear.
  const keyOf = (account: string, project?: string) => `${account}|${project ?? ""}`;
  const instancesOf = new Map<string, MapNode[]>();
  const sizeOf = new Map<string, number>();
  for (const n of nodes) {
    const k = keyOf(n.account, n.project);
    if (n.kind === "instance") instancesOf.set(k, [...(instancesOf.get(k) ?? []), n]);
    if (!["account", "project", "location"].includes(n.kind)) sizeOf.set(k, (sizeOf.get(k) ?? 0) + 1);
  }
  const projects = nodes.filter((n) => n.kind === "project");
  for (const p of projects) {
    const inst = instancesOf.get(keyOf(p.account, p.project)) ?? [];
    const regions = new Set(inst.map((i) => i.location).filter(Boolean));
    if (inst.length >= 2 && regions.size === 1) out.push(finding("single_location", p, `All ${inst.length} instances in ${p.label} run in ${[...regions][0]}.`, null));
  }
  out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (b.monthlySaving ?? 0) - (a.monthlySaving ?? 0));

  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of out) counts[f.severity]++;

  // One scope per project, plus account-level scopes for account findings.
  const keys = new Map<string, { account: string; project?: string }>();
  for (const p of projects) keys.set(keyOf(p.account, p.project), { account: p.account, project: p.project });
  for (const f of out) keys.set(keyOf(f.resource.account, f.resource.project), { account: f.resource.account, project: f.resource.project });
  const byScope = new Map<string, AuditFinding[]>();
  for (const f of out) {
    const k = keyOf(f.resource.account, f.resource.project);
    byScope.set(k, [...(byScope.get(k) ?? []), f]);
  }
  const scopes = [...keys.values()]
    .map((sc) => {
      const mine = byScope.get(keyOf(sc.account, sc.project)) ?? [];
      return { ...sc, score: score(mine), findings: mine.length, monthlySaving: round(mine.reduce((s, f) => s + (f.monthlySaving ?? 0), 0)) };
    })
    .sort((a, b) => a.score - b.score);
  // Weighted by size, so one bad project cannot zero a healthy estate.
  const size = (sc: { account: string; project?: string }) => Math.max(1, sizeOf.get(keyOf(sc.account, sc.project)) ?? 0);
  const weight = scopes.reduce((s, sc) => s + size(sc), 0);
  const total = scopes.length ? Math.round(scopes.reduce((s, sc) => s + sc.score * size(sc), 0) / weight) : 100;
  return {
    generatedAt: now.toISOString(),
    score: total,
    grade: grade(total),
    monthlySaving: round(out.reduce((s, f) => s + (f.monthlySaving ?? 0), 0)),
    counts,
    findings: out,
    scopes,
    limits: [
      "Reads configuration through the OVHcloud API. It does not log in to servers, so it cannot see open ports, patch levels or application settings inside them.",
      "Savings use renewal and catalog prices, not your bills.",
      "Products this map does not read yet, such as web hosting, databases, Kubernetes and object storage, are not audited.",
    ],
  };
}

// md() makes names one escaped line, so a pipe, newline, link or tag cannot break the Markdown.
const cell = (v: string) => md(v);
const SEV_LABEL: Record<Severity, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };

/** One finding as Markdown: what, why, and numbered fix steps. */
export function findingMarkdown(f: AuditFinding, n: number, currency = "EUR"): string {
  const money = (v: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(v);
  const where = [f.resource.account, f.resource.project].filter(Boolean).map((s) => md(s)).join(" / ");
  return [
    `## ${n}. ${SEV_LABEL[f.severity]}: ${f.title}`,
    "",
    `**Resource:** ${md(f.resource.label)} (${f.resource.kind.replace("_", " ")}), ${where}${f.resource.location ? `, ${md(f.resource.location)}` : ""}`,
    `**Category:** ${f.category}${f.monthlySaving ? `. **Saves:** ${money(f.monthlySaving)} a month` : ""}`,
    "",
    `**What:** ${md(f.what, 300)}`,
    "",
    `**Why it matters:** ${f.why}`,
    "",
    "**Fix in the OVHcloud Control Panel:**",
    "",
    ...f.console.map((s, j) => `${j + 1}. ${s}`),
    "",
    "**Fix with this MCP:**",
    "",
    ...f.mcp.map((s) => `- ${s}`),
    "",
  ].join("\n");
}

/** The report as Markdown, for the CLI, the MCP tool and the downloadable file. */
export function auditMarkdown(r: AuditReport, currency = "EUR", offset = 0, opts: { maxScopes?: number } = {}): string {
  const money = (v: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(v);
  const lines = [
    "# OVHcloud audit",
    "",
    `Score **${r.score}/100 (grade ${r.grade})**. ${r.findings.length} finding(s): ${r.counts.critical} critical, ${r.counts.high} high, ${r.counts.medium} medium, ${r.counts.low} low.`,
    r.monthlySaving > 0 ? `Fixing the cost findings saves about **${money(r.monthlySaving)} a month**.` : "No direct monthly savings found.",
    "",
    `Generated ${r.generatedAt}.`,
    "",
  ];
  const shown = r.scopes.slice(0, opts.maxScopes ?? r.scopes.length);
  if (shown.length) {
    lines.push("## By project", "", "| Account | Project | Score | Findings | Saving / month |", "| --- | --- | --- | --- | --- |");
    for (const s of shown) lines.push(`| ${cell(s.account)} | ${cell(s.project ?? "(account level)")} | ${s.score} | ${s.findings} | ${s.monthlySaving > 0 ? money(s.monthlySaving) : "-"} |`);
    if (r.scopes.length > shown.length) lines.push("", `${r.scopes.length - shown.length} more project(s) not listed, the lowest scores come first.`);
    lines.push("");
  }
  if (!r.findings.length) lines.push("Nothing to fix right now.", "");
  r.findings.forEach((f, i) => lines.push(findingMarkdown(f, offset + i + 1, currency)));
  lines.push("## What this audit cannot see", "");
  r.limits.forEach((l) => lines.push(`- ${l}`));
  return lines.join("\n") + "\n";
}
