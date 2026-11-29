// `ovh-mcp accounts`: save, list and remove the extra OVHcloud accounts the map and audit read,
// grouped in workspaces, for example one per client. Keys are never printed.
import { readFileSync } from "node:fs";
import { ENDPOINTS, type EndpointName } from "../config.js";
import { validateCredentials } from "../setup/validate.js";
import { readStdinLines } from "../setup/prompt.js";
import { cleanLabel, readStored, removeStored, upsertStored, type StoredAccount } from "./accounts.js";

const masked = (k: string) => `****${k.slice(-4)}`;
const value = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const COLUMNS = ["workspace", "account", "endpoint", "application_key", "application_secret", "consumer_key"];

/** Rows from CSV (header line with the column names) or a JSON array of the same fields. */
export function parseAccounts(text: string): StoredAccount[] {
  const t = text.trim();
  let rows: Array<Record<string, string>>;
  if (t.startsWith("[")) rows = JSON.parse(t) as Array<Record<string, string>>;
  else {
    const [head, ...lines] = t.split(/\r?\n/).filter((l) => l.trim());
    const cols = (head ?? "").split(",").map((c) => c.trim().toLowerCase());
    if (!COLUMNS.every((c) => cols.includes(c))) throw new Error(`The CSV header must name ${COLUMNS.join(",")}.`);
    rows = lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i]!, v.trim()])));
  }
  return rows.map((r) => ({
    workspace: cleanLabel(r.workspace),
    account: cleanLabel(r.account),
    endpoint: (r.endpoint && r.endpoint in ENDPOINTS ? r.endpoint : "ovh-eu") as EndpointName,
    appKey: String(r.application_key ?? "").trim(),
    appSecret: String(r.application_secret ?? "").trim(),
    consumerKey: String(r.consumer_key ?? "").trim(),
  }));
}

function usage(): number {
  process.stderr.write(
    "Usage:\n" +
      "  ovh-mcp accounts add --workspace <name> --account <name> [--endpoint ovh-eu] --creds-stdin [--verify]\n" +
      "  ovh-mcp accounts import <file.csv|file.json> [--verify]   columns: " + COLUMNS.join(",") + "\n" +
      "  ovh-mcp accounts list [--json]\n" +
      "  ovh-mcp accounts remove <workspace>/<account>\n",
  );
  return 2;
}

export async function runAccounts(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === "list") {
    const all = readStored(env);
    if (rest.includes("--json")) process.stdout.write(JSON.stringify(all.map((a) => ({ workspace: a.workspace, account: a.account, endpoint: a.endpoint, application_key: masked(a.appKey) }))) + "\n");
    else if (!all.length) process.stdout.write("No saved accounts. The main account comes from OVH_* variables or ~/.ovh.conf.\n");
    else for (const a of all) process.stdout.write(`${a.workspace}/${a.account}  ${a.endpoint}  key ${masked(a.appKey)}\n`);
    return 0;
  }
  if (cmd === "remove") {
    const id = rest[0] ?? "";
    const cut = id.lastIndexOf("/");
    if (cut < 1) return usage();
    const ok = removeStored(env, id.slice(0, cut), id.slice(cut + 1));
    process.stdout.write(ok ? `Removed ${id}.\n` : `No saved account ${id}.\n`);
    return ok ? 0 : 1;
  }
  let rows: StoredAccount[];
  if (cmd === "add") {
    if (!rest.includes("--creds-stdin")) return usage();
    const lines = await readStdinLines();
    if (lines.length < 3) {
      process.stderr.write("Pipe in three lines: application key, application secret, consumer key.\n");
      return 2;
    }
    const endpoint = value(rest, "--endpoint") ?? "ovh-eu";
    if (!(endpoint in ENDPOINTS)) return usage();
    rows = [{ workspace: cleanLabel(value(rest, "--workspace")), account: cleanLabel(value(rest, "--account")), endpoint: endpoint as EndpointName, appKey: lines[0]!, appSecret: lines[1]!, consumerKey: lines[2]! }];
  } else if (cmd === "import" && rest[0]) {
    try {
      rows = parseAccounts(readFileSync(rest[0], "utf8"));
    } catch (err) {
      process.stderr.write(`Could not read ${rest[0]}: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  } else return usage();
  const verify = rest.includes("--verify");
  const checks = verify ? await Promise.all(rows.map((r) => validateCredentials({ endpoint: r.endpoint, appKey: r.appKey, appSecret: r.appSecret, consumerKey: r.consumerKey }))) : [];
  let failed = 0;
  rows.forEach((r, i) => {
    const label = `${r.workspace || "?"}/${r.account || "?"}`;
    const c = checks[i];
    if (c && !c.ok) {
      failed++;
      return void process.stderr.write(`x  ${label}: ${c.message}\n`);
    }
    try {
      const { replaced } = upsertStored(env, r);
      process.stdout.write(`OK ${label} ${replaced ? "replaced" : "saved"}${c ? ", verified with OVHcloud" : ""}.\n`);
      for (const w of c?.warnings ?? []) process.stdout.write(`   ! ${w}\n`);
    } catch (err) {
      failed++;
      process.stderr.write(`x  ${label}: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  });
  return failed ? 1 : 0;
}
