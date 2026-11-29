// The doctor command. A read-only check of the credential, its rights and expiry, the
// endpoint, and which apps are wired. It writes nothing.
import { stdout } from "node:process";
import { ENDPOINTS, loadConfig, type EndpointName } from "../config.js";
import { clientTargets, readWiredCredentials, tilde, type ClientTarget } from "./clients.js";
import { validateCredentials, createTokenUrl, type CredCheck, type Creds } from "./validate.js";
import { bold, dim, green, red, cyan } from "./style.js";
import { readStdinLines } from "./prompt.js";

const out = (s: string): void => void stdout.write(s + "\n");

/** One connected app and what OVHcloud said about the keys saved in it. */
export interface AppCheck {
  target: ClientTarget;
  /** Absent when the app has no complete set of keys saved. */
  check?: CredCheck;
}

const asEndpoint = (s: string | undefined): EndpointName => (s && s in ENDPOINTS ? (s as EndpointName) : "ovh-eu");

/** Checks the keys saved in each connected app. Each distinct set is sent once, as one free read. */
export async function checkConnectedApps(targets: ClientTarget[] = clientTargets(), validate: (c: Creds) => Promise<CredCheck> = validateCredentials): Promise<AppCheck[]> {
  const byKeys = new Map<string, Promise<CredCheck>>();
  return Promise.all(
    readWiredCredentials(targets).map(async (w) => {
      if (!w.appKey || !w.appSecret || !w.consumerKey) return { target: w.target };
      const creds: Creds = { endpoint: asEndpoint(w.endpoint), appKey: w.appKey, appSecret: w.appSecret, consumerKey: w.consumerKey };
      const id = `${creds.endpoint}\u0000${creds.appKey}\u0000${creds.consumerKey}`;
      if (!byKeys.has(id)) byKeys.set(id, validate(creds));
      return { target: w.target, check: await byKeys.get(id)! };
    }),
  );
}

/** The one line that says what to do next. Kept separate so it can be tested. */
export function doctorVerdict(apps: AppCheck[]): { ok: boolean; line: string } {
  if (!apps.length) return { ok: false, line: "No app is connected yet. Set one up in one command: npx ovh-mcp setup" };
  const rejected = apps.filter((a) => a.check && !a.check.ok && a.check.status !== undefined);
  const missing = apps.filter((a) => !a.check);
  const unreached = apps.filter((a) => a.check && a.check.status === undefined);
  if (rejected.length || missing.length) {
    const names = [...rejected, ...missing].map((a) => a.target.name).join(", ");
    return { ok: false, line: `The keys saved in ${names} do not work. Create new ones at ${createTokenUrl("ovh-eu")}, then run: npx ovh-mcp setup` };
  }
  if (unreached.length) return { ok: false, line: "Could not reach OVHcloud to check your keys. Check your internet connection and run doctor again." };
  const warned = apps.filter((a) => a.check?.warnings.length);
  const n = apps.length;
  if (warned.length) return { ok: true, line: `Working, with ${warned[0]!.check!.warnings.length} thing(s) to look at above. ${n} app${n === 1 ? "" : "s"} connected.` };
  return { ok: true, line: `All good. ${n} app${n === 1 ? "" : "s"} connected, and OVHcloud accepts the keys.` };
}

function printCheck(label: string, c: CredCheck): void {
  out(`  ${c.ok ? green("OK ") : c.status === undefined ? dim("?  ") : red("x  ")}${bold(label)}. ${c.message}`);
  if (!c.ok) return;
  out(dim(`     Rights: ${(c.rules ?? []).map((r) => `${r.method} ${r.path}`).join(", ") || "none listed"}. Expires: ${c.expiration ?? "never"}.`));
  for (const w of c.warnings) out(`  ${red("!")}  ${w}`);
}

export async function runDoctor(argv: string[]): Promise<number> {
  const cfg = loadConfig();
  out("");
  out("  " + bold(cyan("ovh-mcp doctor")));
  out("  " + dim("A read-only health check. It looks, and changes nothing."));
  out("");
  let local: Creds | undefined;
  if (argv.includes("--creds-stdin")) {
    const l = await readStdinLines();
    if (l.length >= 3) local = { endpoint: cfg.endpoint, appKey: l[0]!, appSecret: l[1]!, consumerKey: l[2]! };
  } else if (cfg.appKey && cfg.appSecret && cfg.consumerKey) {
    local = { endpoint: cfg.endpoint, appKey: cfg.appKey, appSecret: cfg.appSecret, consumerKey: cfg.consumerKey };
  }
  if (local) {
    out(dim(`  Checking the keys from ${argv.includes("--creds-stdin") ? "stdin" : cfg.source === "file" ? "~/.ovh.conf" : "this terminal"} with OVHcloud...`));
    printCheck("Keys", await validateCredentials(local));
  } else if (cfg.credentialError && cfg.source !== "none") {
    out(`  ${red("x  ")}${bold("Keys")}. ${cfg.credentialError}`);
  } else {
    out(`  ${dim("-")}  ${bold("Keys in this terminal")}. Not set, which is normal. Each app keeps its own, checked below.`);
    out(dim("     To check keys you have not saved yet: npx ovh-mcp doctor --creds-stdin"));
  }
  out("");
  out(`  ${dim("Endpoint.")} ${cfg.endpoint} (${ENDPOINTS[cfg.endpoint]})`);
  out(`  ${dim("Write mode.")} ${cfg.readOnly ? "read-only (OVH_MCP_READONLY=1)" : "read and write"}`);
  out(`  ${dim("Billed operations.")} ${cfg.allowBilled ? "allowed with confirm (OVH_MCP_ALLOW_BILLED=1)" : "blocked (set OVH_MCP_ALLOW_BILLED=1 to enable)"}`);

  const targets = clientTargets();
  const apps = await checkConnectedApps(targets);
  out("");
  out("  " + bold("Your apps:"));
  for (const t of targets) {
    const app = apps.find((a) => a.target.id === t.id);
    let marker = dim("-  ");
    let tail = dim("not connected yet");
    if (app) {
      const c = app.check;
      marker = c?.ok ? green("OK ") : c && c.status === undefined ? dim("?  ") : red("x  ");
      const state = !c ? "keys incomplete" : c.ok ? `keys work${c.warnings.length ? `, ${c.warnings.length} warning(s)` : ""}` : c.status === undefined ? "could not check, offline?" : `keys rejected (${c.status})`;
      tail = `${state} ${dim(tilde(t.configPath))}`;
    }
    out(`    ${marker}${t.name.padEnd(24)} ${tail}`);
  }
  for (const a of apps) for (const w of a.check?.warnings ?? []) out(`  ${red("!")}  ${a.target.name}. ${w}`);
  const verdict = doctorVerdict(apps);
  out("");
  out("  " + (verdict.ok ? green(bold(verdict.line)) : bold(verdict.line)));
  if (verdict.ok) {
    out("  Restart the app if setup ran a moment ago, then open a chat and ask:");
    out("       " + cyan('"List my OVHcloud services and what they cost each month."'));
    out("  " + dim("Or see everything on one page:") + " " + cyan("npx ovh-mcp map --open"));
  }
  out("");
  return verdict.ok || !apps.length ? 0 : 1;
}
