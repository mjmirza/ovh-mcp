// The signed OVHcloud API client for v1 and v2.
// This module is the only place that touches credentials or the network.
import { createHash } from "node:crypto";
import { ENDPOINTS, hasCredentials, isKeyShape, type ApiVersion, type OvhConfig } from "./config.js";
import { OvhApiError, redactSecrets, registerSecret } from "./errors.js";
import { normalizeMethod, normalizePath } from "./security.js";
import { USER_AGENT } from "./version.js";

export type Query = Record<string, string | number | boolean | undefined>;

export interface RequestOpts {
  api?: ApiVersion;
  method?: string;
  path: string;
  query?: Query | undefined;
  body?: unknown;
  /** false sends an unsigned request. Only allowed for GET, used for the public catalogs. */
  auth?: boolean;
  /** v2 cursor pagination. */
  cursor?: string;
  pageSize?: number;
}

export interface FullResponse {
  status: number;
  data: unknown;
  queryId?: string;
  nextCursor?: string;
}

/** OVH v1 signature: "$1$" + sha1(secret+consumer+METHOD+url+body+timestamp), joined by "+". */
export function signature(appSecret: string, consumerKey: string, method: string, url: string, body: string, timestamp: number | string): string {
  const raw = [appSecret, consumerKey, method, url, body, String(timestamp)].join("+");
  return "$1$" + createHash("sha1").update(raw).digest("hex");
}

/** Requests in flight at once for the whole process, and for one credential. */
export const MAX_IN_FLIGHT = 16;
export const MAX_IN_FLIGHT_PER_KEY = 4;
/** Largest response body read. Bigger answers fail with a clear error instead of filling memory. */
export const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

const active = new Map<string, number>();
let activeTotal = 0;
const waiting: Array<{ key: string; go: () => void }> = [];
const canRun = (key: string): boolean => activeTotal < MAX_IN_FLIGHT && (active.get(key) ?? 0) < MAX_IN_FLIGHT_PER_KEY;
function take(key: string): void {
  activeTotal++;
  active.set(key, (active.get(key) ?? 0) + 1);
}

/** Waits for a free slot. Queued requests start in arrival order once their key has room. */
function acquire(key: string): Promise<() => void> {
  const release = () => {
    activeTotal--;
    const left = (active.get(key) ?? 1) - 1;
    if (left > 0) active.set(key, left);
    else active.delete(key);
    for (let i = 0; i < waiting.length && activeTotal < MAX_IN_FLIGHT; ) {
      const w = waiting[i]!;
      if (!canRun(w.key)) {
        i++;
        continue;
      }
      waiting.splice(i, 1);
      take(w.key);
      w.go();
    }
  };
  if (canRun(key) && !waiting.some((w) => canRun(w.key))) {
    take(key);
    return Promise.resolve(release);
  }
  return new Promise((resolve) => waiting.push({ key, go: () => resolve(release) }));
}

async function readCapped(res: Response): Promise<string> {
  const declared = Number(res.headers?.get("content-length") ?? 0);
  if (declared > MAX_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error("too_large");
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) throw new Error("too_large");
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let tooBig = false;
  for (;;) {
    const { done, value } = await reader.read(); // BESTPRACTICE_OK stream chunks arrive in order, each read depends on the last
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      tooBig = true;
      break;
    }
    chunks.push(value);
  }
  if (tooBig) {
    await reader.cancel().catch(() => undefined);
    throw new Error("too_large");
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function rawFetch(cfg: OvhConfig, url: string, init: RequestInit): Promise<{ res: Response; text: string }> {
  try {
    const res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(cfg.timeoutMs) });
    return { res, text: await readCapped(res) };
  } catch (err) {
    if (err instanceof Error && err.message === "too_large") {
      throw new OvhApiError(0, "response_too_large", `OVHcloud sent more than ${MAX_RESPONSE_BYTES / 1024 / 1024} MB in one answer. Narrow the request.`);
    }
    // Fixed text: fetch's own message can quote a header value, and so a credential.
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    throw new OvhApiError(0, timedOut ? "timeout" : "network_error", timedOut ? "OVHcloud did not answer in time." : "Could not reach OVHcloud (network error).");
  }
}

// Server minus local clock, in seconds, per endpoint. Fetched once and reused.
const clockDelta = new Map<string, Promise<number>>();

async function serverTime(cfg: OvhConfig): Promise<number> {
  const base = ENDPOINTS[cfg.endpoint];
  let p = clockDelta.get(base);
  if (!p) {
    p = (async () => {
      const { res, text } = await rawFetch(cfg, `${base}/1.0/auth/time`, { method: "GET", headers: { "User-Agent": USER_AGENT } });
      const t = Number(text.trim());
      if (res.status !== 200 || !Number.isFinite(t)) throw new OvhApiError(res.status, "clock_error", "Could not read the OVHcloud server time.");
      return t - Math.floor(Date.now() / 1000);
    })();
    clockDelta.set(base, p);
    p.catch(() => clockDelta.delete(base));
  }
  return Math.floor(Date.now() / 1000) + (await p);
}

/** Forget the cached clock delta. Used by tests and after a timestamp rejection. */
export function resetClock(): void {
  clockDelta.clear();
}

export function buildUrl(cfg: OvhConfig, api: ApiVersion, path: string, query?: Query): string {
  const prefix = api === "v2" ? "/v2" : "/1.0";
  const url = new URL(ENDPOINTS[cfg.endpoint] + prefix + normalizePath(path));
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
  // The signature must cover exactly the URL fetch sends, so both use the parsed form.
  return url.href;
}

function parseError(status: number, text: string, json: unknown, queryId?: string): OvhApiError {
  const o = json && typeof json === "object" ? (json as Record<string, unknown>) : {};
  const errorClass = typeof o.class === "string" ? o.class : `http_${status}`;
  const message = typeof o.message === "string" ? o.message : text.slice(0, 300) || "no message";
  return new OvhApiError(status, errorClass, redactSecrets(message), queryId);
}

export async function ovhRequestFull(cfg: OvhConfig, opts: RequestOpts, retried = false): Promise<FullResponse> {
  const api = opts.api ?? "v1";
  const method = normalizeMethod(opts.method);
  const signed = opts.auth !== false;
  if (!signed && method !== "GET") throw new OvhApiError(0, "unsigned_write", "Unsigned requests are read only.");
  const url = buildUrl(cfg, api, opts.path, opts.query);
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": USER_AGENT };
  const payload = opts.body !== undefined && method !== "GET" ? JSON.stringify(opts.body) : "";
  if (payload) headers["Content-Type"] = "application/json";
  if (api === "v2" && opts.cursor) headers["X-Pagination-Cursor"] = opts.cursor;
  if (api === "v2" && opts.pageSize) headers["X-Pagination-Size"] = String(opts.pageSize);

  let key = "public";
  if (signed) {
    const { appKey, appSecret, consumerKey } = cfg;
    if (!hasCredentials(cfg) || !appKey || !appSecret || !consumerKey) throw new OvhApiError(0, "missing_credentials", cfg.credentialError ?? "OVHcloud credentials missing. Set OVH_APPLICATION_KEY, OVH_APPLICATION_SECRET and OVH_CONSUMER_KEY.");
    if (![appKey, appSecret, consumerKey].every(isKeyShape)) throw new OvhApiError(0, "malformed_credentials", "An OVHcloud key is malformed. Keys are letters and digits only, on one line.");
    for (const s of [appKey, appSecret, consumerKey]) registerSecret(s);
    const ts = await serverTime(cfg);
    headers["X-Ovh-Application"] = appKey;
    headers["X-Ovh-Consumer"] = consumerKey;
    headers["X-Ovh-Timestamp"] = String(ts);
    headers["X-Ovh-Signature"] = signature(appSecret, consumerKey, method, url, payload, ts);
    key = consumerKey;
  }

  // The timeout starts once a slot is free, so a queued request is never timed out while waiting.
  const release = await acquire(key);
  let out: { res: Response; text: string };
  try {
    out = await rawFetch(cfg, url, { method, headers, body: payload || undefined });
  } finally {
    release();
  }
  const { res, text } = out;
  const queryId = res.headers?.get("x-ovh-queryid") ?? undefined;
  let json: unknown;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
  }
  if (res.status >= 300) {
    const err = parseError(res.status, text, json, queryId);
    // A stale clock shows up as a timestamp rejection. Resync once and try again.
    if (!retried && signed && /out of time|timestamp/i.test(err.message)) {
      resetClock();
      return ovhRequestFull(cfg, opts, true);
    }
    throw err;
  }
  const next = res.headers?.get("x-pagination-cursor-next") ?? undefined;
  return { status: res.status, data: json ?? null, ...(queryId ? { queryId } : {}), ...(next ? { nextCursor: next } : {}) };
}

export async function ovhRequest(cfg: OvhConfig, opts: RequestOpts): Promise<unknown> {
  return (await ovhRequestFull(cfg, opts)).data;
}

/** GET for the public catalogs, which need no credentials. */
export async function publicGet(cfg: OvhConfig, path: string, query?: Query): Promise<unknown> {
  return ovhRequest(cfg, { path, query, auth: false });
}
