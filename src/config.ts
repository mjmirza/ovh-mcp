// Configuration. Credentials come from env vars or ~/.ovh.conf (env wins) and are never logged.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The OVHcloud API endpoints (verified live 2026-11-29). v2 shares the v1 signature scheme. */
export const ENDPOINTS = {
  "ovh-eu": "https://eu.api.ovh.com",
  "ovh-ca": "https://ca.api.ovh.com",
  "ovh-us": "https://api.us.ovhcloud.com",
} as const;

export type EndpointName = keyof typeof ENDPOINTS;
export type ApiVersion = "v1" | "v2";

export interface OvhConfig {
  endpoint: EndpointName;
  appKey: string | undefined;
  appSecret: string | undefined;
  consumerKey: string | undefined;
  /** Why credentials are unusable, naming only the variable or file, never a value. */
  credentialError?: string;
  /** Where the credentials came from, for diagnostics. */
  source: "env" | "file" | "mixed" | "none";
  /** When true, every write (POST/PUT/DELETE) is refused. */
  readOnly: boolean;
  /** When true (env "1"), billed operations are allowed with per-call confirm. Default off. */
  allowBilled: boolean;
  timeoutMs: number;
  /** Cap on how many items a list tool fetches details for. */
  maxItems: number;
  /** Cap on how many v2 cursor pages the generic tool follows. */
  maxPages: number;
  /** OVH subsidiary for catalogs and carts, for example DE or FR. Empty means read it from /me. */
  subsidiary: string | undefined;
  /** How far back a checkout looks for the same order. Default 24 hours. */
  duplicateWindowHours?: number;
}

function positiveInt(value: string | undefined, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  if (!value) return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : fallback;
}

/** Whole hours, rounded up, so a fraction never becomes a zero window. 0, negative or text keep 24. */
function windowHours(value: string | undefined): number {
  const n = Number(value);
  return value && Number.isFinite(n) && n > 0 ? Math.min(Math.ceil(n), 720) : 24;
}

/** OVH keys are letters and digits. Anything else, such as a pasted newline, is a typo. */
export const isKeyShape = (t: string): boolean => /^[A-Za-z0-9]{8,128}$/.test(t);

/** Minimal INI reader for ~/.ovh.conf. Returns section -> key -> value. */
export function parseIni(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) {
      section = sec[1]!.trim();
      out[section] ??= {};
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    (out[section] ??= {})[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

function readConfFile(env: NodeJS.ProcessEnv): Record<string, Record<string, string>> {
  const path = env.OVH_CONF_FILE || join(homedir(), ".ovh.conf");
  try {
    return parseIni(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

const isEndpoint = (s: string | undefined): s is EndpointName => !!s && s in ENDPOINTS;

export function loadConfig(env: NodeJS.ProcessEnv = process.env, file?: Record<string, Record<string, string>>): OvhConfig {
  const ini = file ?? readConfFile(env);
  const fileEndpoint = ini.default?.endpoint;
  const wanted = env.OVH_ENDPOINT?.trim() || fileEndpoint || "ovh-eu";
  const endpoint: EndpointName = isEndpoint(wanted) ? wanted : "ovh-eu";
  const sec = ini[endpoint] ?? {};
  const pick = (envName: string, fileName: string): { v?: string; from?: "env" | "file" } => {
    const e = env[envName]?.trim();
    if (e) return { v: e, from: "env" };
    const f = sec[fileName]?.trim();
    return f ? { v: f, from: "file" } : {};
  };
  const ak = pick("OVH_APPLICATION_KEY", "application_key");
  const as = pick("OVH_APPLICATION_SECRET", "application_secret");
  const ck = pick("OVH_CONSUMER_KEY", "consumer_key");
  const froms = new Set([ak.from, as.from, ck.from].filter(Boolean));
  const source = froms.size === 0 ? "none" : froms.size > 1 ? "mixed" : (([...froms][0]) as "env" | "file");

  let credentialError: string | undefined;
  const named: Array<[string, string | undefined]> = [["OVH_APPLICATION_KEY", ak.v], ["OVH_APPLICATION_SECRET", as.v], ["OVH_CONSUMER_KEY", ck.v]];
  const bad = named.find(([, v]) => v !== undefined && !isKeyShape(v));
  if (bad) credentialError = `${bad[0]} is malformed. It must be letters and digits only, on one line. Copy it again.`;
  else if (named.some(([, v]) => !v)) credentialError = `Credentials missing. Set OVH_APPLICATION_KEY, OVH_APPLICATION_SECRET and OVH_CONSUMER_KEY, or the [${endpoint}] section of ~/.ovh.conf.`;
  if (env.OVH_ENDPOINT && !isEndpoint(env.OVH_ENDPOINT.trim())) credentialError = "OVH_ENDPOINT must be ovh-eu, ovh-ca or ovh-us.";

  const usable = !credentialError;
  const sub = env.OVH_MCP_SUBSIDIARY?.trim().toUpperCase();
  return {
    endpoint,
    appKey: usable ? ak.v : undefined,
    appSecret: usable ? as.v : undefined,
    consumerKey: usable ? ck.v : undefined,
    ...(credentialError ? { credentialError } : {}),
    source,
    readOnly: env.OVH_MCP_READONLY === "1",
    // Opt-in. Anything other than "1" blocks billed operations even with confirm.
    allowBilled: env.OVH_MCP_ALLOW_BILLED === "1",
    timeoutMs: positiveInt(env.OVH_MCP_TIMEOUT_MS, 30000, 300000),
    maxItems: positiveInt(env.OVH_MCP_MAX_ITEMS, 50, 500),
    maxPages: positiveInt(env.OVH_MCP_MAX_PAGES, 10, 100),
    subsidiary: sub && /^[A-Z]{2,4}$/.test(sub) ? sub : undefined,
    duplicateWindowHours: windowHours(env.OVH_MCP_DUPLICATE_WINDOW_HOURS),
  };
}

export const hasCredentials = (cfg: OvhConfig): boolean => !!(cfg.appKey && cfg.appSecret && cfg.consumerKey);
