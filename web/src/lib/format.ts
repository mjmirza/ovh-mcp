import type { NodeKind } from "./types";

// Names drop invisible format and bidi characters before display, so they cannot spoof.
export { visible } from "../../../src/text";

const eur = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function money(v: number | null | undefined, currency = "EUR"): string {
  if (v == null) return "n/a";
  if (currency === "EUR") return eur.format(v);
  return new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(v);
}

export const KIND_LABEL: Record<NodeKind, string> = {
  account: "Account",
  project: "Project",
  location: "Location",
  vps: "VPS",
  instance: "Instance",
  dedicated: "Dedicated server",
  volume: "Volume",
  snapshot: "Snapshot",
  ip: "IP block",
  vrack: "vRack",
  domain: "Domain",
  dns_zone: "DNS zone",
};

/** Kinds that sit under the project as its own shelf, not under a location. */
export const SHELF_KINDS = new Set<NodeKind>(["snapshot", "ip", "vrack", "domain", "dns_zone"]);
