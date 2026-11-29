// The command line and the insight tools: help, version, map without keys, map borrowing the
// keys setup saved, and infra_map, infra_audit and spend_history over MCP.
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mapEnvironment, openerFor } from "../src/map/cli.js";
import type { ClientTarget } from "../src/setup/clients.js";
import { assert, cfgWith, client, done, KEYS } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ovh-cli-"));
const run = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", path.join(here, "..", "src", "index.ts"), ...args], { encoding: "utf8", timeout: 30000, env: { PATH: process.env.PATH ?? "", HOME: home, OVH_CONF_FILE: path.join(home, "none.conf"), OVH_MCP_HOME: path.join(home, ".ovh-mcp") } });

const help = run(["help"]);
assert("help: lists setup, doctor, map, audit and accounts", help.status === 0 && ["setup", "doctor", "map", "audit", "accounts"].every((c) => help.stdout.includes(`    ${c}`)));
assert("version: prints the package version", /^\d+\.\d+\.\d+\n$/.test(run(["--version"]).stdout));
assert("map --help and audit --help print usage, start nothing", run(["map", "--help"]).stdout.startsWith("Usage: ovh-mcp map") && run(["audit", "--help"]).stdout.startsWith("Usage: ovh-mcp audit"));
const map = run(["map"]);
assert("map: with no keys anywhere it explains setup and the demo, exit 1", map.status === 1 && map.stderr.includes("npx ovh-mcp setup") && map.stderr.includes("--demo"));
const doc = run(["doctor"]);
assert("doctor: with nothing set up it says so and exits 0", doc.status === 0 && doc.stdout.includes("No app is connected yet"));
assert("accounts: list with nothing saved", run(["accounts", "list"]).stdout.includes("No saved accounts"));

// map borrows the keys setup saved in an app when the shell has none.
const cfgFile = path.join(home, "mcp.json");
fs.writeFileSync(cfgFile, JSON.stringify({ mcpServers: { ovh: { env: { OVH_ENDPOINT: "ovh-ca", OVH_APPLICATION_KEY: KEYS.ak, OVH_APPLICATION_SECRET: KEYS.as, OVH_CONSUMER_KEY: KEYS.ck } } } }));
const target: ClientTarget = { id: "cursor", name: "Cursor", configPath: cfgFile, configKey: "mcpServers", needsType: false, restartHint: "" };
const borrowed = mapEnvironment({}, [target], {});
assert("map: keys saved in an app are used when the shell has none", borrowed.from?.id === "cursor" && borrowed.env.OVH_ENDPOINT === "ovh-ca" && borrowed.env.OVH_CONSUMER_KEY === KEYS.ck);
assert("map: keys in the shell always win", mapEnvironment({ OVH_APPLICATION_KEY: KEYS.ak, OVH_APPLICATION_SECRET: KEYS.as, OVH_CONSUMER_KEY: KEYS.ck }, [target], {}).from === undefined);
assert("open: absolute system openers only", openerFor("http://x", "darwin")?.cmd === "/usr/bin/open" && openerFor("http://x", "linux", {}, () => false) === undefined);

// The insight tools, on the sample estate, over MCP.
const c = await client(cfgWith());
const m = await c.call("infra_map", { demo: true, serve: false, mermaid: true });
assert("infra_map: sample summary with a Mermaid diagram", !m.isError && m.text.startsWith("SAMPLE DATA") && m.text.includes("```mermaid"));
const a = await c.call("infra_audit", { demo: true });
assert("infra_audit: score and top findings", !a.isError && a.text.includes("Audit score"));
const one = await c.call("infra_audit", { demo: true, finding: 1 });
assert("infra_audit: one finding with its fix steps", one.text.includes("Fix in the OVHcloud Control Panel") && one.text.includes("Fix with this MCP"));
assert("infra_audit: a finding number past the end is an error", (await c.call("infra_audit", { demo: true, finding: 999 })).isError);
const full = await c.call("infra_audit", { demo: true, full: true });
assert("infra_audit: the full report pages at ten", full.text.includes("Page 1 of"));
const sp = await c.call("spend_history", { demo: true, months: 3 });
assert("spend_history: sample months, net and gross", !sp.isError && sp.text.includes("SAMPLE DATA") && (sp.text.match(/\n {2}\d{4}-\d{2} /g) ?? []).length === 3);
assert("workspace: an unknown name is a clear error", (await c.call("infra_map", { workspace: "Nope", serve: false })).text.includes("Unknown workspace"));
await c.close();

fs.rmSync(home, { recursive: true, force: true });
done("cli");
