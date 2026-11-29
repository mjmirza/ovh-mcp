// The README setup walk, step by step: each command runs for real against a throwaway home with
// demo keys and a mocked API where needed, so every picture is true output and no real account.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

export interface Step {
  file: string;
  cmd: string;
  text: string;
}

const repo = new URL("..", import.meta.url).pathname;
const doctorSample = new URL("./doctor-sample.ts", import.meta.url).pathname;
const toolsSample = new URL("./tools-sample.ts", import.meta.url).pathname;

/** Runs every step and returns its command and real output. Throws if a step fails. */
export function runSteps(): Step[] {
  const home = mkdtempSync(path.join(os.tmpdir(), "ovh-steps-"));
  // Installed from the packed tarball into an _npx folder, exactly where npx would put it.
  const npx = path.join(home, ".npm", "_npx", "demo");
  mkdirSync(npx, { recursive: true });
  const tgz = spawnSync("npm", ["pack", "--silent", "--pack-destination", home], { cwd: repo, encoding: "utf8" }).stdout.trim().split("\n").pop()!;
  const inst = spawnSync("npm", ["install", "--silent", "--no-audit", "--no-fund", "--prefix", npx, path.join(home, tgz)], { encoding: "utf8" });
  if (inst.status !== 0) throw new Error(`install failed: ${inst.stderr}`);
  const entry = path.join(npx, "node_modules", "ovh-mcp", "dist", "index.js");
  const csv = path.join(home, "clients.csv");
  writeFileSync(csv, "workspace,account,endpoint,application_key,application_secret,consumer_key\nAcme GmbH,production,ovh-eu,aaaaaaaaaaaaaaaa,bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,cccccccccccccccccccccccccccccccc\nAcme GmbH,staging,ovh-eu,dddddddddddddddd,eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee,ffffffffffffffffffffffffffffffff\nNorth Shop,main,ovh-ca,gggggggggggggggg,hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh,iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii\n");
  const env = { PATH: process.env.PATH ?? "", HOME: home, OVH_CONF_FILE: path.join(home, "none.conf"), NO_COLOR: "1" };
  const run = (args: string[], extra: Record<string, string> = {}, timeout = 60000) => {
    const r = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...env, ...extra }, timeout });
    return (r.stdout ?? "") + (r.stderr ?? "");
  };
  const steps: Step[] = [
    { file: "01-version", cmd: "npx ovh-mcp version", text: run([entry, "version"]) },
    { file: "02-setup-help", cmd: "npx ovh-mcp setup --help", text: run([entry, "setup", "--help"]) },
    { file: "03-setup-print", cmd: "npx ovh-mcp setup --print --client claude-code", text: run([entry, "setup", "--print", "--client", "claude-code"]) },
    { file: "04-doctor", cmd: "npx ovh-mcp doctor", text: run(["--import", "tsx", doctorSample]) },
    { file: "05-audit-demo", cmd: "npx ovh-mcp audit --demo", text: run([entry, "audit", "--demo"]) },
    { file: "06-map-demo", cmd: "npx ovh-mcp map --demo", text: run([entry, "map", "--demo", "--port", "43498"], {}, 5000) },
    { file: "07-accounts-import", cmd: "npx ovh-mcp accounts import clients.csv", text: run([entry, "accounts", "import", csv]) },
    { file: "08-accounts-list", cmd: "npx ovh-mcp accounts list", text: run([entry, "accounts", "list"]) },
    { file: "09-tools-in-client", cmd: "tools your MCP client sees, with their safety hints", text: run(["--import", "tsx", toolsSample]) },
  ];
  for (const s of steps) if (!s.text.trim()) throw new Error(`step ${s.file} printed nothing`);
  return steps;
}
