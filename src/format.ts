// Token-efficiency layer. OVH responses can be large, so lists return a compact projection
// capped in size by default. Callers pass verbose for the full payload when they need it.
import { DATA_FENCE, oneLine } from "./text.js";

const MAX_CHARS = 24000;
// Free text people type into OVHcloud. Kept as JSON, but flattened to one bounded line.
const TEXT_FIELDS = new Set(["name", "displayName", "description", "comment", "reverse", "target"]);

/** Fields worth keeping in a compact list view across VPS, Public Cloud, IPs, DNS and billing. */
const COMPACT_FIELDS = [
  "id", "name", "displayName", "serviceName", "state", "status", "model", "offerType", "zone",
  "region", "flavor", "flavorId", "image", "ipAddresses", "ip", "type", "fieldType", "subDomain",
  "target", "ttl", "date", "orderId", "billId", "priceWithTax", "priceWithoutTax", "expiration",
  "creation", "renew", "resource", "route", "datacenter", "commercialRange", "os", "planCode",
  "vcpus", "ram", "disk", "available", "description", "url", "pdfUrl", "monthlyBilling",
];

/** Nested objects collapse to the few fields a model needs, never their full detail. */
const KEEP_NESTED: Record<string, string[]> = {
  model: ["name", "vcore", "memory", "disk", "offer"],
  flavor: ["name", "vcpus", "ram", "disk"],
  image: ["name", "type"],
  priceWithTax: ["text"],
  priceWithoutTax: ["text"],
  resource: ["name", "displayName", "state"],
  route: ["path", "url"],
  renew: ["automatic", "period"],
};

function flatten(v: unknown, key: string): unknown {
  if (v === null || v === undefined || v === "") return undefined;
  if (Array.isArray(v)) return v.length ? v.map((x) => (x && typeof x === "object" ? flatten(x, key) : x)) : undefined;
  if (typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).length === 0) return undefined;
  const keep = KEEP_NESTED[key];
  if (keep) {
    const picked = Object.fromEntries(keep.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));
    if (Object.keys(picked).length === 1 && "text" in picked) return picked.text;
    if (Object.keys(picked).length) return picked;
  }
  if (key === "ipAddresses") return o.ip ?? o;
  for (const k of ["name", "ip", "id"]) if (typeof o[k] === "string" || typeof o[k] === "number") return o[k];
  return o;
}

function projectItem(item: unknown): unknown {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item;
  const obj = item as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const f of COMPACT_FIELDS) {
    if (!(f in obj)) continue;
    const v = flatten(obj[f], f);
    if (v !== undefined) picked[f] = v;
  }
  if (Object.keys(picked).length > 0) return picked;
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined && v !== ""));
}

/** Compact view: lists become count plus projected items, objects lose empty fields. */
export function compact(value: unknown): unknown {
  if (Array.isArray(value)) {
    const scalars = value.every((x) => x === null || typeof x !== "object");
    return scalars ? { count: value.length, items: value } : { count: value.length, items: value.map(projectItem), hint: "verbose:true for all fields" };
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== null && v !== undefined && v !== ""));
  }
  return value;
}

function clean(v: unknown, key = ""): unknown {
  if (typeof v === "string") return TEXT_FIELDS.has(key) ? oneLine(v, 200) : v;
  if (Array.isArray(v)) return v.map((x) => clean(x, key));
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [oneLine(k, 120), clean(x, k)]));
}

/** Cuts text to the shared tool-result cap, saying how to get the rest. */
export function capText(text: string, hint: string): string {
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n... [truncated at ${MAX_CHARS} characters. ${hint}]` : text;
}

/** Render a value as text for a tool result, compacting and capping unless verbose. */
export function formatResult(value: unknown, verbose: boolean): string {
  const shaped = clean(verbose ? value : compact(value));
  const text = typeof shaped === "string" ? oneLine(shaped, 2000) : JSON.stringify(shaped);
  return capText(text, "Narrow with an id or a query, and use verbose only when needed.");
}

/** Content blocks for a tool result: the JSON, then the data fence when names are present. */
export function resultBlocks(value: unknown, verbose: boolean): Array<{ type: "text"; text: string }> {
  const text = formatResult(value, verbose);
  const fenced = /"(name|displayName|description|comment|subDomain|target)":/.test(text);
  return fenced ? [{ type: "text", text }, { type: "text", text: DATA_FENCE }] : [{ type: "text", text }];
}
