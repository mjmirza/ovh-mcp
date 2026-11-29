// Workspaces and saved accounts: the store's safety, discovery order, CSV and JSON import,
// unique names, corrupt files, and the accounts CLI never printing a key.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverAccounts, listWorkspaces, readStored, removeStored, upsertStored, writeStored, DEFAULT_WORKSPACE } from "../src/map/accounts.js";
import { parseAccounts, runAccounts } from "../src/map/accounts-cli.js";
import { loadConfig } from "../src/config.js";
import { assert, cfgWith, done, KEYS } from "./helpers.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ovh-ws-"));
const env = { OVH_MCP_HOME: home };
const acc = (workspace: string, account: string) => ({ workspace, account, endpoint: "ovh-eu" as const, appKey: KEYS.ak, appSecret: KEYS.as, consumerKey: KEYS.ck });

assert("store: empty when nothing is saved", readStored(env).length === 0);
upsertStored(env, acc("Client A", "Client A GmbH"));
upsertStored(env, acc("Client B", "Client B AG"));
assert("store: saved accounts read back", readStored(env).length === 2);
assert("store: file and folder are owner-only", (fs.statSync(path.join(home, "accounts.json")).mode & 0o777) === 0o600 && (fs.statSync(home).mode & 0o777) === 0o700);
assert("store: saving the same account again replaces it", upsertStored(env, acc("Client A", "Client A GmbH")).replaced && readStored(env).length === 2);
let clash = "";
try {
  upsertStored(env, acc("Client B", "Client A GmbH"));
} catch (err) {
  clash = (err as Error).message;
}
assert("store: an account name used in another workspace is refused", clash.includes("already used"));
let bad = "";
try {
  upsertStored(env, { ...acc("X", "Y"), appSecret: "has space" });
} catch (err) {
  bad = (err as Error).message;
}
assert("store: a malformed key is refused before writing", bad.includes("three keys"));

const main = cfgWith();
const found = discoverAccounts(main, env);
assert("discover: the main credential comes first, in the default workspace", found[0]?.source === "env" && found[0]?.workspace === DEFAULT_WORKSPACE && found.length === 3);
assert("discover: names can be set from the environment", discoverAccounts(main, { ...env, OVH_ACCOUNT_NAME: "Me", OVH_WORKSPACE_NAME: "Mine" })[0]?.name === "Me");
assert("discover: without a main credential only saved accounts show", discoverAccounts(loadConfig({}, {}), env).length === 2);
const ws = listWorkspaces(found, env);
assert("workspaces: the default one is listed first, others by name", ws.map((w) => w.name).join("|") === `${DEFAULT_WORKSPACE}|Client A|Client B`);
assert("workspaces: one default workspace even with no accounts", listWorkspaces([], env)[0]?.name === DEFAULT_WORKSPACE);

fs.writeFileSync(path.join(home, "accounts.json"), "{ broken");
assert("corrupt: a broken store reads as empty, never throws", readStored(env).length === 0);
writeStored(env, [acc("Client A", "Client A GmbH")]);
const raw = JSON.parse(fs.readFileSync(path.join(home, "accounts.json"), "utf8"));
raw.accounts.push({ workspace: "\u0000", account: "x" });
fs.writeFileSync(path.join(home, "accounts.json"), JSON.stringify(raw));
assert("corrupt: an invalid row is skipped, valid ones stay", readStored(env).length === 1);
assert("remove: by workspace and account", removeStored(env, "Client A", "Client A GmbH") && readStored(env).length === 0 && !removeStored(env, "Client A", "Client A GmbH"));

const csv = `workspace,account,endpoint,application_key,application_secret,consumer_key\nClient C,Client C SA,ovh-ca,${KEYS.ak},${KEYS.as},${KEYS.ck}\n`;
const rows = parseAccounts(csv);
assert("import: CSV rows parse with their endpoint", rows.length === 1 && rows[0]!.endpoint === "ovh-ca" && rows[0]!.consumerKey === KEYS.ck);
assert("import: a JSON array parses the same way", parseAccounts(JSON.stringify([{ workspace: "W", account: "A", application_key: KEYS.ak, application_secret: KEYS.as, consumer_key: KEYS.ck }]))[0]!.endpoint === "ovh-eu");
let header = "";
try {
  parseAccounts("a,b\n1,2");
} catch (err) {
  header = (err as Error).message;
}
assert("import: a CSV without the right header is refused", header.includes("header"));

const file = path.join(home, "clients.csv");
fs.writeFileSync(file, csv);
const captured: string[] = [];
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = ((s: string) => (captured.push(String(s)), true)) as typeof process.stdout.write;
const imported = await runAccounts(["import", file], env);
const listed = await runAccounts(["list"], env);
const asJson = await runAccounts(["list", "--json"], env);
process.stdout.write = write;
const out = captured.join("");
assert("cli: import saves, list shows the account", imported === 0 && listed === 0 && asJson === 0 && out.includes("Client C/Client C SA"));
assert("cli: no secret or full key is ever printed", !out.includes(KEYS.as) && !out.includes(KEYS.ck) && !out.includes(KEYS.ak) && out.includes("****"));
assert("cli: unknown subcommands print usage and exit 2", (await runAccounts(["frobnicate"], env)) === 2);

fs.rmSync(home, { recursive: true, force: true });
done("workspaces");
