// Onboarding: flag parsing, live credential checks, safe config writes, and the doctor verdict.
// Covers the human cases: pasted newlines, wrong keys, offline, corrupt config, rotation, no TTY.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseSetupFlags, writeClientConfig, projectLocalWarning, mask } from "../src/setup/wizard.js";
import { buildServerEntry, clientTargets, launcherFor, mergeServerIntoConfig, readWiredCredentials, ignoresVscodeMcp } from "../src/setup/clients.js";
import { createTokenUrl, credentialWarnings, tokenSteps, validateCredentials } from "../src/setup/validate.js";
import { checkConnectedApps, doctorVerdict } from "../src/setup/doctor.js";
import { assert, done, KEYS, mockFetch, on } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const creds = { endpoint: "ovh-eu" as const, appKey: KEYS.ak, appSecret: KEYS.as, consumerKey: KEYS.ck };
const DAY = 86_400_000;

// Flags.
const f = parseSetupFlags(["--endpoint", "ovh-ca", "--app-key=AK123456789", "--app-secret", "S", "--consumer-key=C", "--client", "cursor", "--client=vscode", "--yes", "--no-audit", "--allow-billed"]);
assert("flags: endpoint, keys and clients parse in both forms", f.endpoint === "ovh-ca" && f.appKey === "AK123456789" && f.appSecret === "S" && f.consumerKey === "C" && f.clients.join() === "cursor,vscode");
assert("flags: secrets on the command line are noted for a warning", f.secretsInArgv.join() === "--app-secret,--consumer-key");
assert("flags: yes, no-audit and allow-billed", f.yes && f.noAudit && f.allowBilled === true);
assert("flags: --no-billed records an explicit no", parseSetupFlags(["--no-billed"]).allowBilled === false && parseSetupFlags([]).allowBilled === undefined);
assert("flags: --print-secrets implies print", parseSetupFlags(["--print-secrets"]).print);

// The token page and steps.
assert("token page: eu link prefills GET, POST and PUT on /*", createTokenUrl("ovh-eu") === "https://eu.api.ovh.com/createToken/?GET=/*&POST=/*&PUT=/*");
assert("token page: ca and us use their own endpoint", createTokenUrl("ovh-ca").startsWith("https://ca.api.ovh.com/createToken/") && createTokenUrl("ovh-us").startsWith("https://api.us.ovhcloud.com/createToken/"));
assert("token steps: four plain steps, the first links the page", tokenSteps("ovh-eu").length === 4 && tokenSteps("ovh-eu")[0]!.includes(createTokenUrl("ovh-eu")));
assert("mask: shows only the ends of a key", mask(KEYS.ak) === "AppK...4567" && mask("short") === "********");

// Warnings about a working credential.
const now = Date.parse("2026-11-29T12:00:00Z");
const all = [{ method: "GET", path: "/*" }, { method: "POST", path: "/*" }, { method: "PUT", path: "/*" }];
assert("warnings: none for a long-lived GET /* credential", credentialWarnings(all, "2027-06-01T00:00:00Z", now).length === 0);
assert("warnings: none when it never expires", credentialWarnings(all, null, now).length === 0);
assert("warnings: expiry under a week is called out with the date", credentialWarnings(all, new Date(now + 3 * DAY).toISOString(), now)[0]!.includes("expires in 3 day(s)"));
assert("warnings: expiry under a day counts hours", credentialWarnings(all, new Date(now + 5 * 3_600_000).toISOString(), now)[0]!.includes("5 hour(s)"));
assert("warnings: an expired credential says so", credentialWarnings(all, new Date(now - DAY).toISOString(), now)[0]!.includes("has expired"));
assert("warnings: missing GET rights are listed", credentialWarnings([{ method: "GET", path: "/vps*" }], null, now)[0]!.includes("/cloud/project"));
assert("warnings: DELETE rights are flagged", credentialWarnings([...all, { method: "DELETE", path: "/*" }], null, now).some((w) => w.includes("DELETE")));

// Live verification, with OVHcloud mocked.
mockFetch([on("GET", "/auth/currentCredential", { status: "validated", expiration: "2027-06-01T00:00:00+01:00", rules: all })]);
const good = await validateCredentials(creds);
assert("verify: accepted keys report OK with rights and expiry", good.ok && good.status === 200 && good.rules?.length === 3 && good.expiration === "2027-06-01T00:00:00+01:00");
const trailing = await validateCredentials({ ...creds, appKey: KEYS.ak + "\n", consumerKey: "  " + KEYS.ck + "\r\n" });
assert("verify: a pasted trailing newline or spaces still works", trailing.ok);
assert("verify: a key with a stray character is refused before any request", !(await validateCredentials({ ...creds, appSecret: "abc$def123" })).ok);
mockFetch([on("GET", "/auth/currentCredential", { status: 403, body: { class: "Client::Forbidden", message: "This credential does not exist" } })]);
const wrong = await validateCredentials(creds);
assert("verify: wrong keys fail with the status and the token page", !wrong.ok && wrong.status === 403 && wrong.message.includes("createToken"));
mockFetch([on("GET", "/auth/currentCredential", { status: "pendingValidation", expiration: null, rules: all })]);
const pending = await validateCredentials(creds);
assert("verify: a credential nobody validated yet is not OK", !pending.ok && pending.message.includes("pendingValidation"));
globalThis.fetch = (async () => {
  throw new TypeError("fetch failed");
}) as typeof fetch;
const offline = await validateCredentials(creds);
assert("verify: offline gives no status, so setup can offer to save anyway", !offline.ok && offline.status === undefined && offline.message.includes("internet"));
mockFetch([on("GET", "/auth/currentCredential", { status: "validated", expiration: new Date(Date.now() + 2 * DAY).toISOString(), rules: all })]);
assert("verify: a credential expiring in two days passes with a warning", (await validateCredentials(creds)).warnings.some((w) => w.includes("expires in")));

// Config shaping and safe writes, in a throwaway home.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ovh-setup-"));
const targets = clientTargets("darwin", home, path.join(home, "proj"));
const byId = (id: string) => targets.find((t) => t.id === id)!;
assert("clients: five known apps with their config paths", targets.length === 5 && byId("cursor").configPath === path.join(home, ".cursor", "mcp.json"));
const env = { OVH_ENDPOINT: "ovh-eu", OVH_APPLICATION_KEY: KEYS.ak, OVH_APPLICATION_SECRET: KEYS.as, OVH_CONSUMER_KEY: KEYS.ck };
const entry = buildServerEntry(env, false, { command: "/usr/bin/node", args: ["/x/index.js"] });
assert("entry: carries the endpoint and three keys, no billed flag by default", entry.env.OVH_CONSUMER_KEY === KEYS.ck && !("OVH_MCP_ALLOW_BILLED" in entry.env) && entry.command === "/usr/bin/node");
assert("entry: VS Code gets an explicit stdio type", buildServerEntry(env, true).type === "stdio");
assert("entry: billed flag only when chosen", buildServerEntry({ ...env, OVH_MCP_ALLOW_BILLED: "1" }).env.OVH_MCP_ALLOW_BILLED === "1");
assert("launcher: an npx cache pins the exact version", launcherFor("/x/_npx/1/node_modules/ovh-mcp/dist/index.js").args[1]!.startsWith("ovh-mcp@"));
const merged = mergeServerIntoConfig({ theme: "dark", mcpServers: { other: { command: "x" } } }, entry);
assert("merge: other keys and other servers survive", (merged as any).theme === "dark" && (merged as any).mcpServers.other.command === "x" && (merged as any).mcpServers.ovh); // eslint-disable-line @typescript-eslint/no-explicit-any

const cursor = byId("cursor");
fs.mkdirSync(path.dirname(cursor.configPath), { recursive: true });
fs.writeFileSync(cursor.configPath, JSON.stringify({ mcpServers: { github: { command: "gh" } } }));
const w1 = writeClientConfig(cursor, env);
const after = JSON.parse(fs.readFileSync(cursor.configPath, "utf8"));
assert("write: merges into an existing config and keeps the other server", after.mcpServers.github.command === "gh" && after.mcpServers.ovh.env.OVH_APPLICATION_KEY === KEYS.ak);
assert("write: the original is backed up first", !!w1.backup && JSON.parse(fs.readFileSync(w1.backup, "utf8")).mcpServers.github.command === "gh");
assert("write: the config is owner-only (0600)", (fs.statSync(cursor.configPath).mode & 0o777) === 0o600);
writeClientConfig(cursor, { ...env, OVH_CONSUMER_KEY: "RotatedCCCCCCCCCCCCCCCCCCCCCCCC" });
assert("rotate: running setup again replaces the keys and keeps an older backup", JSON.parse(fs.readFileSync(cursor.configPath, "utf8")).mcpServers.ovh.env.OVH_CONSUMER_KEY.startsWith("Rotated") && fs.readdirSync(path.dirname(cursor.configPath)).some((n) => /mcp\.json\.bak\.\d/.test(n)));
assert("doctor input: wired keys are read back from the app config", readWiredCredentials([cursor])[0]?.consumerKey?.startsWith("Rotated") === true);
const windsurf = byId("windsurf");
fs.mkdirSync(path.dirname(windsurf.configPath), { recursive: true });
fs.writeFileSync(windsurf.configPath, "{ not json");
let corrupt = "";
try {
  writeClientConfig(windsurf, env);
} catch (err) {
  corrupt = (err as Error).message;
}
assert("corrupt: an invalid JSON config is refused and left as it was", corrupt.includes("not valid JSON") && fs.readFileSync(windsurf.configPath, "utf8") === "{ not json");
const linkTarget = path.join(home, "elsewhere.json");
fs.writeFileSync(linkTarget, "{}");
const desk = byId("claude-desktop");
fs.mkdirSync(path.dirname(desk.configPath), { recursive: true });
fs.symlinkSync(linkTarget, desk.configPath);
let linked = "";
try {
  writeClientConfig(desk, env);
} catch (err) {
  linked = (err as Error).message;
}
assert("symlink: a linked config is refused, the link target is untouched", linked.includes("symbolic link") && fs.readFileSync(linkTarget, "utf8") === "{}");
assert("vscode: a project config warns that the keys sit in the project", (projectLocalWarning(byId("vscode"), home) ?? "").includes("does not ignore"));
assert("vscode: a .gitignore that ignores .vscode is recognised", ignoresVscodeMcp(".vscode/\n") && !ignoresVscodeMcp(".vscode/\n!.vscode/mcp.json\n"));

// Doctor: each distinct set of keys is checked once, and the verdict says what to do.
let calls = 0;
const apps = await checkConnectedApps([cursor, byId("claude-code")], async () => {
  calls++;
  return { ok: true, status: 200, message: "ok", warnings: [] };
});
assert("doctor: only apps with an ovh entry are checked", apps.length === 1 && calls === 1);
assert("doctor: no app yet points at setup", doctorVerdict([]).line.includes("npx ovh-mcp setup") && !doctorVerdict([]).ok);
assert("doctor: rejected keys name the app", doctorVerdict([{ target: cursor, check: { ok: false, status: 403, message: "x", warnings: [] } }]).line.includes("Cursor"));
assert("doctor: offline is said plainly", doctorVerdict([{ target: cursor, check: { ok: false, message: "x", warnings: [] } }]).line.includes("internet"));
assert("doctor: a warning keeps it working but points to it", doctorVerdict([{ target: cursor, check: { ok: true, status: 200, message: "x", warnings: ["expires"] } }]).line.startsWith("Working"));
assert("doctor: all good says so", doctorVerdict(apps).line.startsWith("All good"));

// The real CLI, with no TTY and no keys anywhere: it must stop cleanly and change nothing.
const cli = (args: string[], input?: string) => spawnSync(process.execPath, ["--import", "tsx", path.join(here, "..", "src", "index.ts"), ...args], { input, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: home, OVH_CONF_FILE: path.join(home, "none.conf") } });
const bare = cli(["setup", "--yes"]);
assert("no TTY, no keys: setup exits 1 with the stdin recipe and writes nothing", bare.status === 1 && bare.stderr.includes("--creds-stdin") && JSON.parse(fs.readFileSync(cursor.configPath, "utf8")).mcpServers.ovh.env.OVH_CONSUMER_KEY.startsWith("Rotated"));
const printed = cli(["setup", "--print", "--client", "cursor"]);
assert("print: the copy block uses placeholders, never real keys", printed.status === 0 && printed.stdout.includes("<your-consumer-key>") && printed.stdout.includes('"ovh"'));
const short = cli(["setup", "--creds-stdin", "--yes"], `${KEYS.ak}\n`);
assert("stdin with fewer than three lines changes nothing", short.status === 1);
assert("bad endpoint flag is refused", cli(["setup", "--endpoint", "ovh-mars"]).status === 2);
assert("setup --help exits 0 and names the flags", cli(["setup", "--help"]).stdout.includes("--creds-stdin"));

// Ctrl+C and a closed terminal at the first prompt, through a real pseudo-terminal (macOS script).
if (process.platform === "darwin" && fs.existsSync("/usr/bin/script")) {
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "ovh-pty-"));
  const feedDir = fs.mkdtempSync(path.join(os.tmpdir(), "ovh-feed-"));
  const ctrl = path.join(feedDir, "ctrl-c");
  fs.writeFileSync(ctrl, String.fromCharCode(3));
  // A shell pipe, not a socket, because script needs a real stdin; the sleep lets the prompt appear first.
  const pty = (feed: string) => spawnSync("/bin/sh", ["-c", `(${feed}) | /usr/bin/script -q /dev/null "$NODE" --import tsx "$ENTRY" setup`], { encoding: "utf8", timeout: 30000, env: { PATH: process.env.PATH ?? "", HOME: fresh, OVH_CONF_FILE: path.join(fresh, "none.conf"), NODE: process.execPath, ENTRY: path.join(here, "..", "src", "index.ts"), CTRL: ctrl } });
  const ctrlC = pty('sleep 6; cat "$CTRL"; sleep 3');
  assert("Ctrl+C at a prompt cancels cleanly and writes nothing", ctrlC.stdout.includes("Setup cancelled. Nothing was changed.") && fs.readdirSync(fresh).length === 0);
  fs.rmSync(feedDir, { recursive: true, force: true });
  const closed = pty(":");
  assert("a closed terminal at a prompt cancels cleanly and writes nothing", closed.stdout.includes("Setup cancelled") && fs.readdirSync(fresh).length === 0);
  fs.rmSync(fresh, { recursive: true, force: true });
}

fs.rmSync(home, { recursive: true, force: true });
done("setup");
