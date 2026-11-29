// Workspaces and accounts. The credential in the environment or ~/.ovh.conf is the main account;
// more accounts, for example one per client, are saved on this computer only, owner-only file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { ENDPOINTS, hasCredentials, isKeyShape, loadConfig, type EndpointName, type OvhConfig } from "../config.js";
import { oneLine } from "../text.js";

export const DEFAULT_WORKSPACE = "Personal";
const MAX_LABEL = 60;

export interface StoredAccount {
  workspace: string;
  account: string;
  endpoint: EndpointName;
  appKey: string;
  appSecret: string;
  consumerKey: string;
}

export interface AccountRef {
  workspace: string;
  name: string;
  cfg: OvhConfig;
  source: "env" | "stored";
}

export interface WorkspaceSummary {
  name: string;
  accounts: number;
  projects: number;
}

/** Where saved accounts and the spend history live. OVH_MCP_HOME moves it, for tests and CI. */
export function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.OVH_MCP_HOME?.trim() || path.join(os.homedir(), ".ovh-mcp");
}

const storePath = (env: NodeJS.ProcessEnv) => path.join(homeDir(env), "accounts.json");

/** A label as one short printable line. Empty or control-only labels are refused. */
export function cleanLabel(s: unknown): string {
  return oneLine(s, MAX_LABEL);
}

export const defaultWorkspace = (env: NodeJS.ProcessEnv = process.env): string => cleanLabel(env.OVH_WORKSPACE_NAME) || DEFAULT_WORKSPACE;
export const defaultAccount = (env: NodeJS.ProcessEnv = process.env): string => cleanLabel(env.OVH_ACCOUNT_NAME) || "Main account";

function valid(a: unknown): a is StoredAccount {
  if (!a || typeof a !== "object") return false;
  const o = a as Record<string, unknown>;
  return typeof o.workspace === "string" && !!cleanLabel(o.workspace) && typeof o.account === "string" && !!cleanLabel(o.account)
    && typeof o.endpoint === "string" && o.endpoint in ENDPOINTS
    && [o.appKey, o.appSecret, o.consumerKey].every((v) => typeof v === "string" && isKeyShape(v));
}

/** The saved accounts. A missing, unreadable or corrupt file reads as none, never as a crash. */
export function readStored(env: NodeJS.ProcessEnv = process.env): StoredAccount[] {
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(env), "utf8")) as { accounts?: unknown[] };
    return (Array.isArray(raw.accounts) ? raw.accounts : []).filter(valid).map((a) => ({ ...a, workspace: cleanLabel(a.workspace), account: cleanLabel(a.account) }));
  } catch {
    return [];
  }
}

/** Writes the store atomically, owner-only, in an owner-only folder. */
export function writeStored(env: NodeJS.ProcessEnv, accounts: StoredAccount[]): void {
  const dir = homeDir(env);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = storePath(env);
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${file} is a symbolic link. Refusing to write through it.`);
  const tmp = `${file}.tmp-${randomBytes(6).toString("hex")}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, accounts }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, file);
}

/** Adds or replaces one account. Account names are unique across workspaces, so a typo cannot fork one. */
export function upsertStored(env: NodeJS.ProcessEnv, a: StoredAccount): { replaced: boolean } {
  if (!valid(a)) throw new Error("Each account needs a workspace, an account name, an endpoint (ovh-eu, ovh-ca, ovh-us) and three keys of letters and digits.");
  const all = readStored(env);
  const clash = all.find((x) => x.account.toLowerCase() === a.account.toLowerCase() && x.workspace !== a.workspace);
  if (clash) throw new Error(`The account name ${a.account} is already used in workspace ${clash.workspace}. Pick a unique name.`);
  const i = all.findIndex((x) => x.workspace === a.workspace && x.account === a.account);
  if (i >= 0) all[i] = a;
  else all.push(a);
  writeStored(env, all);
  return { replaced: i >= 0 };
}

export function removeStored(env: NodeJS.ProcessEnv, workspace: string, account: string): boolean {
  const all = readStored(env);
  const left = all.filter((x) => !(x.workspace === workspace && x.account === account));
  if (left.length === all.length) return false;
  writeStored(env, left);
  return true;
}

/** Every account to map: the main credential first, then the saved ones. */
export function discoverAccounts(base: OvhConfig, env: NodeJS.ProcessEnv = process.env, stored: StoredAccount[] = readStored(env)): AccountRef[] {
  const out: AccountRef[] = [];
  if (hasCredentials(base)) out.push({ workspace: defaultWorkspace(env), name: defaultAccount(env), cfg: base, source: "env" });
  for (const s of stored) {
    if (out.some((o) => o.name === s.account)) continue;
    const cfg = loadConfig({ ...env, OVH_ENDPOINT: s.endpoint, OVH_APPLICATION_KEY: s.appKey, OVH_APPLICATION_SECRET: s.appSecret, OVH_CONSUMER_KEY: s.consumerKey }, {});
    out.push({ workspace: s.workspace, name: s.account, cfg, source: "stored" });
  }
  return out;
}

export function listWorkspaces(accounts: AccountRef[], env: NodeJS.ProcessEnv = process.env): WorkspaceSummary[] {
  const by = new Map<string, number>();
  for (const a of accounts) by.set(a.workspace, (by.get(a.workspace) ?? 0) + 1);
  if (!by.size) by.set(defaultWorkspace(env), 0);
  const first = defaultWorkspace(env);
  return [...by.entries()]
    .sort(([a], [b]) => (a === first ? -1 : b === first ? 1 : a.localeCompare(b)))
    .map(([name, n]) => ({ name, accounts: n, projects: n }));
}
