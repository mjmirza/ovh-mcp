// SSRF-safe path handling and method gating. The generic tool takes only a relative API path,
// never a full URL, so a caller can never point this server at another host.

const READ_METHODS = new Set(["GET"]);
const WRITE_METHODS = new Set(["POST", "PUT", "DELETE"]);

/**
 * Normalize and validate a relative API path. Rejects full URLs, protocol-relative URLs,
 * traversal, version prefixes, control characters and encoded query or fragment markers.
 */
export function normalizePath(path: string): string {
  if (typeof path !== "string" || path.trim().length === 0) throw new Error("path is required");
  const raw = path.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//") || raw.includes("@")) {
    throw new Error("path must be a relative API path like /vps, not a full URL");
  }
  let unescaped: string;
  try {
    unescaped = decodeURIComponent(raw);
  } catch {
    throw new Error("path contains malformed percent-encoding");
  }
  if (raw.includes("..") || unescaped.includes("..")) throw new Error("path must not contain '..'");
  // An encoded ?, # or % would let the guard and the sent request read the path differently.
  if (/%(3f|23|25)/i.test(raw)) throw new Error("path must not contain an encoded '?', '#' or '%'. Put query values in the query field");
  if (raw.includes("?") || raw.includes("#")) throw new Error("path must not contain '?' or '#'. Put query values in the query field");
  if (/(^|\/)\.(\/|$)/.test(raw) || /(^|\/)\.(\/|$)/.test(unescaped)) throw new Error("path must not contain '.' segments");
  if (raw.includes("\\") || unescaped.includes("\\")) throw new Error("path must not contain '\\'");
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) throw new Error("path must not contain spaces or control characters");
  }
  const withSlash = raw.startsWith("/") ? raw : "/" + raw;
  // The API version is chosen by the api argument, so a path may not carry its own.
  if (/^\/(1\.0|v\d+)(\/|$)/i.test(withSlash)) throw new Error("path must not start with /1.0 or /v2. Choose the version with api");
  return withSlash;
}

export function normalizeMethod(method: string | undefined): string {
  const m = (method || "GET").toUpperCase();
  if (!READ_METHODS.has(m) && !WRITE_METHODS.has(m)) throw new Error(`unsupported HTTP method: ${m}`);
  return m;
}

export const isWrite = (method: string): boolean => WRITE_METHODS.has(method.toUpperCase());

/** Encode one value as a single path segment, so an id can never add segments. */
export const seg = (v: string | number): string => encodeURIComponent(String(v));
