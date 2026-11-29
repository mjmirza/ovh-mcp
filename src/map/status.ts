// Live status of VPS, instances and dedicated servers, mapped only from values OVHcloud returns.
// Pure, so the web app and the tests share one mapping. Unknown values never read as live.
import type { MapNode } from "./types.js";

export type LiveState = "live" | "changing" | "off" | "interrupted" | "unknown" | "stale";

export const STATE_LABEL: Record<LiveState, string> = {
  live: "Live",
  changing: "Changing",
  off: "Off",
  interrupted: "Interrupted",
  unknown: "Unknown",
  stale: "Stale",
};

/** One polled value, the raw OVHcloud state. */
export interface LiveEntry {
  status?: string;
}

export interface StatusSnapshot {
  checkedAt: string;
  workspace?: string;
  /** Keyed by graph node id. */
  entries: Record<string, LiveEntry>;
  /** Project node ids OVHcloud could not be read for on this check. */
  failedProjects: string[];
  note?: string;
}

const VPS_CHANGING = new Set(["installing", "rebooting", "upgrading", "backuping", "stopping", "maintenance"]);
const INSTANCE_CHANGING = new Set(["BUILD", "BUILDING", "REBOOT", "HARD_REBOOT", "RESIZE", "VERIFY_RESIZE", "MIGRATING", "REBUILD", "RESCUING", "UNRESCUING", "SHELVING", "UNSHELVING", "SNAPSHOTTING", "RESUMING"]);

export function vpsState(s: string | undefined): LiveState {
  if (s === "running") return "live";
  if (s === "stopped") return "off";
  if (s === "rescued") return "interrupted";
  return s && VPS_CHANGING.has(s) ? "changing" : "unknown";
}

export function instanceState(s: string | undefined): LiveState {
  if (s === "ACTIVE") return "live";
  if (s === "SHUTOFF" || s === "SHELVED" || s === "SHELVED_OFFLOADED" || s === "STOPPED" || s === "SUSPENDED" || s === "PAUSED") return "off";
  if (s === "ERROR" || s === "DELETED" || s === "RESCUE") return "interrupted";
  return s && INSTANCE_CHANGING.has(s) ? "changing" : "unknown";
}

/** Dedicated server state: ok is live, error and hacked states are interrupted. */
export function dedicatedState(s: string | undefined): LiveState {
  if (s === "ok") return "live";
  if (s === "error" || (s ?? "").startsWith("hacked")) return "interrupted";
  return "unknown";
}

const LIVE_KINDS = new Set(["vps", "instance", "dedicated"]);
const stateOf = (kind: string, s: string | undefined): LiveState => (kind === "vps" ? vpsState(s) : kind === "instance" ? instanceState(s) : dedicatedState(s));
const projectOf = (n: MapNode) => (n.project ? n.id.split("/").slice(0, 2).join("/") : "");

export interface LiveView {
  /** What the dot shows. stale when the last check failed. */
  state: LiveState;
  /** The state from the last value OVHcloud returned. */
  known: LiveState;
  /** The exact OVHcloud value, for tooltips and screen readers. */
  raw: string;
  stale: boolean;
}

/** Merges the latest poll over the graph. A failed poll keeps the last known value but marks it stale. */
export function liveOf(n: MapNode, snap: StatusSnapshot | null, failed: boolean): LiveView | null {
  if (!LIVE_KINDS.has(n.kind)) return null;
  const projectFailed = !!snap?.failedProjects.includes(projectOf(n));
  const entry = snap && !projectFailed && snap.entries[n.id] ? snap.entries[n.id]! : { status: n.status };
  const known = stateOf(n.kind, entry.status);
  const raw = entry.status ? `state ${entry.status}` : "no state";
  const stale = failed || projectFailed;
  return { state: stale ? "stale" : known, known, raw: snap && !projectFailed && !snap.entries[n.id] ? `${raw}, not returned on the last check` : raw, stale };
}

export interface Rollup {
  tone: LiveState;
  text: string;
  title: string;
}

/** One line for a project card, from its servers only. null when the project has none. */
export function rollup(views: LiveView[]): Rollup | null {
  if (!views.length) return null;
  const total = views.length;
  const count = (...s: LiveState[]) => views.filter((v) => s.includes(v.known)).length;
  const live = count("live");
  const bad = count("interrupted", "unknown");
  const changing = count("changing");
  const off = count("off");
  const parts = live === total ? ["Live"] : [bad ? `${bad} of ${total} interrupted` : `${live} of ${total} live`];
  if (changing) parts.push(`${changing} changing`);
  if (off) parts.push(`${off} off`);
  const tone: LiveState = bad ? "interrupted" : changing ? "changing" : live ? "live" : "off";
  const tally = new Map<string, number>();
  for (const v of views) tally.set(v.raw, (tally.get(v.raw) ?? 0) + 1);
  const title = `Servers by OVHcloud state: ${[...tally].map(([k, c]) => `${c} ${k.replace(/^state /, "")}`).join(", ")}`;
  const text = parts.join(" · ");
  return views.some((v) => v.stale) ? { tone: "stale", text: `Last known: ${text}`, title: `Last check failed. ${title}` } : { tone, text, title };
}

/** Every card's live view plus a roll-up per project node id. */
export function liveLookup(nodes: MapNode[], snap: StatusSnapshot | null, failed: boolean) {
  const views = new Map<string, LiveView>();
  const byProject = new Map<string, LiveView[]>();
  for (const n of nodes) {
    const v = liveOf(n, snap, failed);
    if (!v) continue;
    views.set(n.id, v);
    byProject.set(projectOf(n), [...(byProject.get(projectOf(n)) ?? []), v]);
  }
  const rollups = new Map<string, Rollup>();
  for (const [p, vs] of byProject) {
    const r = rollup(vs);
    if (r) rollups.set(p, r);
  }
  return { views, rollups };
}
