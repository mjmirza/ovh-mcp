// Plain-language names for the short OVHcloud location and plan codes. Locations checked against
// the v2 /location list on 2026-11-29; plan families from the public cloud catalog.
import type { MapNode } from "./types";

interface Place {
  city: string;
  country: string;
  zone: string;
}

const LOCATIONS: Record<string, Place> = {
  gra: { city: "Gravelines", country: "France", zone: "Europe" },
  sbg: { city: "Strasbourg", country: "France", zone: "Europe" },
  rbx: { city: "Roubaix", country: "France", zone: "Europe" },
  par: { city: "Paris", country: "France", zone: "Europe" },
  lim: { city: "Limburg", country: "Germany", zone: "Europe" },
  de: { city: "Frankfurt", country: "Germany", zone: "Europe" },
  uk: { city: "London", country: "United Kingdom", zone: "Europe" },
  waw: { city: "Warsaw", country: "Poland", zone: "Europe" },
  eri: { city: "London", country: "United Kingdom", zone: "Europe" },
  bhs: { city: "Beauharnois", country: "Canada", zone: "North America" },
  tor: { city: "Toronto", country: "Canada", zone: "North America" },
  vin: { city: "Vint Hill, Virginia", country: "USA", zone: "North America" },
  hil: { city: "Hillsboro, Oregon", country: "USA", zone: "North America" },
  sgp: { city: "Singapore", country: "Singapore", zone: "Asia Pacific" },
  syd: { city: "Sydney", country: "Australia", zone: "Asia Pacific" },
  mum: { city: "Mumbai", country: "India", zone: "Asia Pacific" },
};

// Plan prefix to what it is. Longest prefix first.
const FAMILIES: [string, string][] = [
  ["vps-", "a VPS plan"],
  ["b3", "General purpose instance"],
  ["c3", "CPU optimised instance"],
  ["r3", "RAM optimised instance"],
  ["d2", "Discovery instance, for tests"],
];

/** "gra" from "GRA11", "rbx" from "rbx8": the city code without the room number. */
const cityCode = (code: string) => code.toLowerCase().replace(/[-_]?\d+[a-z]?$/, "");

/** "Gravelines, France" for "GRA11", or null when it is not a known location. */
export function placeName(code: string | undefined | null): string | null {
  if (!code) return null;
  const p = LOCATIONS[cityCode(code)];
  return p ? `${p.city}, ${p.country}` : null;
}

/** Short city for tight spots, like "Gravelines". */
export function cityName(code: string | undefined | null): string | null {
  if (!code) return null;
  return LOCATIONS[cityCode(code)]?.city ?? null;
}

/** One line explaining a location code, for tooltips and the inspector. */
export function explainLocation(code: string | undefined | null): string | null {
  if (!code) return null;
  const p = LOCATIONS[cityCode(code)];
  return p ? `${code} is an OVHcloud data center in ${p.city}, ${p.country} (${p.zone}).` : null;
}

export function familyOf(type: string | undefined | null): string | null {
  if (!type) return null;
  const hit = FAMILIES.find(([prefix]) => type.toLowerCase().startsWith(prefix));
  return hit ? hit[1] : null;
}

/** "2 vCPU · 4 GB RAM · 40 GB disk" from a server node's details, or null when unknown. */
export function specLine(n: MapNode): string | null {
  const d = n.details;
  const bits: string[] = [];
  if (typeof d.cores === "number") bits.push(`${d.cores} vCPU`);
  if (typeof d.memory_gb === "number") bits.push(`${d.memory_gb} GB RAM`);
  if (typeof d.disk_gb === "number") bits.push(`${d.disk_gb} GB disk`);
  return bits.length ? bits.join(" · ") : null;
}

/** One line explaining a server type code, for tooltips and the inspector. */
export function explainType(n: MapNode): string | null {
  if (n.kind !== "vps" && n.kind !== "instance" && n.kind !== "dedicated") return null;
  const type = typeof n.details.type === "string" ? n.details.type : null;
  if (!type) return null;
  const fam = familyOf(type);
  const spec = specLine(n);
  return `${type} is ${[fam, spec].filter(Boolean).join(", ") || "an OVHcloud plan"}.`;
}
