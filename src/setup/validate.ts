// Live credential check. Setup never saves keys OVHcloud has not accepted, so a typo shows
// up in seconds, with the credential's rights and expiry, not after a failed session.
import { ENDPOINTS, isKeyShape, loadConfig, type EndpointName } from "../config.js";
import { ovhRequest } from "../http.js";
import { OvhApiError } from "../errors.js";

export interface Creds {
  endpoint: EndpointName;
  appKey: string;
  appSecret: string;
  consumerKey: string;
}

export interface Rule {
  method: string;
  path: string;
}

export interface CredCheck {
  ok: boolean;
  /** undefined means OVHcloud could not be reached, so the keys are neither good nor bad yet. */
  status?: number;
  message: string;
  expiration?: string | null;
  rules?: Rule[];
  warnings: string[];
}

/** The page that creates an application key, secret and consumer key, with rights prefilled. */
export function createTokenUrl(endpoint: EndpointName = "ovh-eu"): string {
  return `${ENDPOINTS[endpoint]}/createToken/?GET=/*&POST=/*&PUT=/*`;
}

/** The exact steps that create the three keys, for someone who has never made one. */
export function tokenSteps(endpoint: EndpointName = "ovh-eu"): string[] {
  return [
    `Open ${createTokenUrl(endpoint)} and log in with your OVHcloud account.`,
    "Name the application, for example ovh-mcp, and pick a validity. Unlimited avoids a silent expiry.",
    "Keep the rights GET, POST and PUT on /*. Add DELETE only if your assistant should remove things.",
    "Press Create keys and copy all three values. OVHcloud shows the secret only once.",
  ];
}

const DAY = 86_400_000;
/** Reads the map, audit and spend need. A credential missing one of them sees part of the account. */
const NEEDED_READS = ["/me", "/vps", "/cloud/project", "/dedicated/server", "/ip", "/services", "/me/bill"];

export function ruleMatches(rules: Rule[], method: string, path: string): boolean {
  return rules.some((r) => {
    if (r.method.toUpperCase() !== method) return false;
    const re = new RegExp("^" + r.path.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
    return re.test(path);
  });
}

/** Plain warnings about a credential that works today but will cause trouble. */
export function credentialWarnings(rules: Rule[], expiration: string | null | undefined, now = Date.now()): string[] {
  const out: string[] = [];
  if (expiration) {
    const left = new Date(expiration).getTime() - now;
    if (Number.isFinite(left) && left < 7 * DAY) {
      const when = left <= 0 ? "has expired" : `expires in ${left < DAY ? `${Math.max(1, Math.round(left / 3_600_000))} hour(s)` : `${Math.round(left / DAY)} day(s)`}`;
      out.push(`This credential ${when} (${expiration}). Create a new one before then and run setup again.`);
    }
  }
  const missing = NEEDED_READS.filter((p) => !ruleMatches(rules, "GET", p));
  if (missing.length) out.push(`This credential cannot read ${missing.join(", ")}. The map, audit and spend will be partial. Grant GET on /*.`);
  if (rules.some((r) => r.method.toUpperCase() === "DELETE")) out.push("This credential may DELETE. Fine if you want that, otherwise make one with GET, POST and PUT only.");
  return out;
}

export async function validateCredentials(creds: Creds, now = Date.now()): Promise<CredCheck> {
  const named: Array<[string, string]> = [["application key", creds.appKey], ["application secret", creds.appSecret], ["consumer key", creds.consumerKey]];
  const bad = named.find(([, v]) => !isKeyShape(v.trim()));
  if (bad) return { ok: false, status: 0, message: `The ${bad[0]} is not a valid OVHcloud key. Keys are letters and digits only, on one line. Copy it again.`, warnings: [] };
  const cfg = loadConfig({ OVH_ENDPOINT: creds.endpoint, OVH_APPLICATION_KEY: creds.appKey.trim(), OVH_APPLICATION_SECRET: creds.appSecret.trim(), OVH_CONSUMER_KEY: creds.consumerKey.trim(), OVH_MCP_TIMEOUT_MS: "12000" }, {});
  try {
    const c = (await ovhRequest(cfg, { path: "/auth/currentCredential" })) as { status?: string; expiration?: string | null; rules?: Rule[] };
    const rules = Array.isArray(c.rules) ? c.rules : [];
    if (c.status && c.status !== "validated") {
      return { ok: false, status: 403, message: `OVHcloud says this credential is ${c.status}. Open the validation link OVHcloud gave you, or create a new one at ${createTokenUrl(creds.endpoint)}.`, rules, expiration: c.expiration, warnings: [] };
    }
    return { ok: true, status: 200, message: `Credential verified against OVHcloud (${creds.endpoint}).`, rules, expiration: c.expiration ?? null, warnings: credentialWarnings(rules, c.expiration, now) };
  } catch (err) {
    if (err instanceof OvhApiError && err.status === 0 && (err.errorClass === "network_error" || err.errorClass === "timeout" || err.errorClass === "clock_error")) {
      return { ok: false, message: "Could not reach OVHcloud. Check your internet connection, then try again.", warnings: [] };
    }
    if (err instanceof OvhApiError && (err.status === 400 || err.status === 401 || err.status === 403)) {
      return { ok: false, status: err.status, message: `OVHcloud did not accept these keys (${err.status}, ${err.message}). One is mistyped, cut short, revoked, or from another region. Create new keys at ${createTokenUrl(creds.endpoint)}.`, warnings: [] };
    }
    const status = err instanceof OvhApiError ? err.status : undefined;
    return { ok: false, status, message: `Unexpected answer from OVHcloud${status ? ` (${status})` : ""}. Try again in a moment.`, warnings: [] };
  }
}
