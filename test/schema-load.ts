// Loads OVHcloud's official v1 and v2 schemas live, and checks values against their type names.
// Shared by the schema check and the live sweep.
import { isIP, isIPv4, isIPv6 } from "node:net";

export type ApiName = "v1" | "v2";
export type Param = { name?: string; paramType: string; required?: boolean; fullType?: string; dataType?: string };
export type Op = { httpMethod: string; parameters?: Param[]; apiStatus?: { value?: string }; noAuthentication?: boolean };
type Prop = { type: string; fullType?: string; required?: boolean; readOnly?: boolean; canBeNull?: boolean };
export type Model = { properties?: Record<string, Prop>; enum?: string[]; enumType?: string };
type Section = { apis: Array<{ path: string; operations: Op[] }>; models?: Record<string, Model> };
export type Route = { api: ApiName; section: string; method: string; template: string; re: RegExp; specificity: number; op: Op; models: Record<string, Model> };


async function getJson(url: string): Promise<unknown> {
  const r = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(30000) });
  if (r.status !== 200) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.json();
}

/** Schemas of one OVHcloud API, by its origin. The EU API is the default. */
export async function loadSchemas(origin = "https://eu.api.ovh.com"): Promise<{ ops: Route[]; sections: Set<string> }> {
  const ROOTS: Record<ApiName, string> = { v1: `${origin}/1.0`, v2: `${origin}/v2` };
  const ops: Route[] = [];
  const indexes = await Promise.all((["v1", "v2"] as const).map(async (api) => ({ api, idx: (await getJson(ROOTS[api] + "/")) as { apis: Array<{ path: string }> } })));
  const sections = await Promise.all(indexes.flatMap(({ api, idx }) => idx.apis.map(async (s) => ({ api, name: s.path, sec: (await getJson(`${ROOTS[api]}${s.path}.json`)) as Section }))));
  for (const { api, name, sec } of sections) {
    // Each section ships its own models, and the same name can differ between sections.
    const models = sec.models ?? {};
    for (const a of sec.apis) {
      const re = new RegExp("^" + a.path.replace(/[.+?^$()[\]\\|]/g, "\\$&").replace(/\{[^}]+\}/g, "[^/]+") + "$");
      const specificity = (a.path.match(/\{/g) ?? []).length;
      for (const op of a.operations) ops.push({ api, section: name, method: op.httpMethod, template: a.path, re, specificity, op, models });
    }
  }
  return { ops, sections: new Set(sections.map((s) => `${s.api} ${s.name}`)) };
}

const DATETIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?$/;
const realDate = (s: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};
const realTime = (s: string): boolean => {
  const m = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(s);
  return !!m && +m[1] < 24 && +m[2] < 60 && (m[3] === undefined || +m[3] < 60);
};
// A UTC offset lies between -12:00 and +14:00 with minutes under 60.
const realOffset = (o: string | undefined): boolean => {
  if (o === undefined || o === "Z") return true;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(o);
  if (!m || +m[3] >= 60) return false;
  const minutes = +m[2] * 60 + +m[3];
  return m[1] === "+" ? minutes <= 14 * 60 : minutes <= 12 * 60;
};
const realDatetime = (s: string): boolean => {
  const m = DATETIME.exec(s);
  return !!m && realDate(m[1]) && realTime(m[2]) && realOffset(m[3]);
};
const DURATION = /^P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const block = (ok: (a: string) => boolean, max: number) => (s: string): boolean => {
  const [a, p, extra] = s.split("/");
  return extra === undefined && ok(a) && (p === undefined || (/^\d{1,3}$/.test(p) && Number(p) <= max));
};
// String forms of every non-model type name in OVHcloud's schema on 30 Nov 2026.
const FORMAT: Record<string, (s: string) => boolean> = {
  string: () => true, password: () => true, text: () => true, phoneNumber: () => true, internationalPhoneNumber: () => true,
  // OVHcloud also accepts a bare date where the schema says datetime (checked live on /me/bill, 30 Nov 2026).
  datetime: (s) => realDatetime(s) || realDate(s), date: realDate, time: realTime,
  duration: (s) => DURATION.test(s), uuid: (s) => UUID.test(s), macAddress: (s) => /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(s),
  ip: (s) => isIP(s) !== 0, ipv4: isIPv4, ipv6: isIPv6,
  ipBlock: (s) => block(isIPv4, 32)(s) || block(isIPv6, 128)(s), ipv4Block: block(isIPv4, 32), ipv6Block: block(isIPv6, 128),
};
const NUMERIC: Record<string, (v: number) => boolean> = { long: Number.isSafeInteger, int: (v) => Number.isInteger(v) && v >= -(2 ** 31) && v < 2 ** 31, double: Number.isFinite };
// Integer strings are range-checked exactly, without going through a float.
const INT_RANGE: Record<string, [bigint, bigint]> = { long: [-(2n ** 63n), 2n ** 63n - 1n], int: [-(2n ** 31n), 2n ** 31n - 1n] };

const baseOf = (type: string): string => (type.includes(":") ? (type.split(":").pop() as string) : type);

/** Problems with a JSON value against an OVHcloud type. Unknown or generic types are reported, never passed. */
export function checkValue(value: unknown, type: string, where: string, out: string[], models: Record<string, Model>, nullable = false): void {
  if (value === null) { if (!nullable) out.push(`${where} is null, which ${type} does not allow`); return; }
  if (type.endsWith("[]")) {
    if (!Array.isArray(value)) { out.push(`${where} must be an array of ${type.slice(0, -2)}`); return; }
    value.forEach((v, i) => checkValue(v, type.slice(0, -2), `${where}[${i}]`, out, models));
    return;
  }
  const map = /^map\[[^\]]+\](.+)$/.exec(type);
  if (map) {
    if (typeof value !== "object" || Array.isArray(value)) { out.push(`${where} must be an object (${type})`); return; }
    for (const [k, v] of Object.entries(value as object)) checkValue(v, map[1], `${where}.${k}`, out, models);
    return;
  }
  const base = baseOf(type);
  if (base === "any") return;
  if (base === "boolean") { if (typeof value !== "boolean") out.push(`${where} must be boolean`); return; }
  if (NUMERIC[base]) { if (typeof value !== "number" || !NUMERIC[base](value)) out.push(`${where} must be ${base}`); return; }
  if (FORMAT[base]) { if (typeof value !== "string" || !FORMAT[base](value)) out.push(`${where}=${JSON.stringify(value)} is not a valid ${base}`); return; }
  const model = models[base];
  if (!model || base.includes("<")) { out.push(`${where} has type ${type}, which this check cannot resolve`); return; }
  if (model.enum) {
    // An enum of longs, such as freefax.QuantityEnum, lists its values as strings but takes numbers.
    const numeric = !!model.enumType && !!NUMERIC[model.enumType];
    const ok = numeric ? typeof value === "number" && NUMERIC[model.enumType as string](value) : typeof value === "string";
    if (!ok || !model.enum.includes(String(value))) out.push(`${where}=${JSON.stringify(value)} is not in ${base}`);
    return;
  }
  if (!model.properties) { out.push(`${where} has model ${base} with no properties to check`); return; }
  if (typeof value !== "object" || Array.isArray(value)) { out.push(`${where} must be an object (${base})`); return; }
  const obj = value as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    const prop = Object.hasOwn(model.properties, k) ? model.properties[k] : undefined;
    if (!prop) out.push(`${where}.${k} is not a field of ${base}`);
    else if (prop.readOnly) out.push(`${where}.${k} is read-only in ${base}`);
    else checkValue(obj[k], prop.fullType ?? prop.type, `${where}.${k}`, out, models, prop.canBeNull === true);
  }
  for (const [k, prop] of Object.entries(model.properties)) if (prop.required && !Object.hasOwn(obj, k)) out.push(`${where}.${k} is required by ${base}`);
}

/** Problems with a path or query string value against an OVHcloud type. */
export function checkText(text: string, type: string, where: string, out: string[], models: Record<string, Model>): void {
  const base = baseOf(type.replace(/\[\]$/, ""));
  if (base === "boolean") { if (text !== "true" && text !== "false") out.push(`${where}=${text} must be true or false`); return; }
  if (INT_RANGE[base]) {
    const [lo, hi] = INT_RANGE[base];
    if (!/^-?\d+$/.test(text) || BigInt(text) < lo || BigInt(text) > hi) out.push(`${where}=${text} must be ${base}`);
    return;
  }
  if (NUMERIC[base]) { if (!/^-?\d+(\.\d+)?$/.test(text) || !NUMERIC[base](Number(text))) out.push(`${where}=${text} must be ${base}`); return; }
  if (FORMAT[base]) { if (!FORMAT[base](text)) out.push(`${where}=${text} is not a valid ${base}`); return; }
  const model = models[base];
  if (model?.enum) { if (!model.enum.includes(text)) out.push(`${where}=${text} is not in ${base}`); return; }
  out.push(`${where} has type ${type}, which this check cannot resolve as text`);
}

/** A value of the right type for a path or query parameter, so the API judges the route, not a malformed id. */
export function probeFor(type: string, models: Record<string, Model>): string {
  const base = baseOf(type.replace(/\[\]$/, ""));
  const fixed: Record<string, string> = {
    long: "0", int: "0", double: "0", boolean: "false", uuid: "00000000-0000-0000-0000-000000000000",
    ip: "192.0.2.1", ipv4: "192.0.2.1", ipv6: "2001:db8::1", ipBlock: "192.0.2.1/32", ipv4Block: "192.0.2.1/32", ipv6Block: "2001:db8::1/128",
    date: "2000-01-01", datetime: "2000-01-01T00:00:00Z", time: "00:00", duration: "P1M", macAddress: "00:00:5e:00:53:01",
  };
  return fixed[base] ?? models[base]?.enum?.[0] ?? "ovhmcp-probe";
}
