#!/usr/bin/env node
// ovh-mcp. Model Context Protocol server for OVHcloud, over stdio, with a cost guard and
// token-efficient responses. Subcommands give guided setup, a health check, a map and an audit.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { hasCredentials, loadConfig } from "./config.js";
import { isLean, registerAllTools } from "./tools/register.js";
import { VERSION } from "./version.js";
import { runSetup } from "./setup/wizard.js";
import { runDoctor } from "./setup/doctor.js";
import { runMap } from "./map/cli.js";
import { runAudit } from "./map/audit-cli.js";
import { runAccounts } from "./map/accounts-cli.js";
import { startHttp } from "./http-server.js";

function printHelp(): void {
  process.stdout.write(
    [
      "",
      `  ovh-mcp ${VERSION}`,
      "  Model Context Protocol server for OVHcloud.",
      "",
      "  Commands:",
      "    (no args)   Run the MCP server over stdio. This is how MCP clients launch it.",
      "    setup       Guided onboarding. Asks for your keys, verifies them live, wires your apps.",
      "    doctor      Read-only check. Keys, rights, expiry, endpoint, which apps are wired.",
      "    map         Local map of every service and its monthly cost.",
      "                Flags. --port N, --open, --demo. Default http://127.0.0.1:43410",
      "    audit       Security, cost and reliability audit with fix steps.",
      "                Flags. --out report.md, --json, --demo, --fail-on critical|high",
      "    accounts    Save more OVHcloud accounts in workspaces, for example one per client.",
      "                add, import <file> [--verify], list [--json], remove <workspace>/<account>",
      "    serve       Run the MCP server over Streamable HTTP on 127.0.0.1, for URL-based clients.",
      "                Flags. --port N (default 43411). Token from OVH_MCP_HTTP_TOKEN, or a fresh one.",
      "    help        Show this help.",
      "    version     Print the version.",
      "",
      "  Credentials come from OVH_APPLICATION_KEY, OVH_APPLICATION_SECRET and OVH_CONSUMER_KEY,",
      "  or from ~/.ovh.conf. Billed operations stay off until OVH_MCP_ALLOW_BILLED=1.",
      "",
      "  Quick start:",
      "    npx ovh-mcp setup",
      "",
    ].join("\n") + "\n",
  );
}

async function runServer(): Promise<void> {
  const cfg = loadConfig();
  const server = new McpServer({ name: "ovh-mcp", version: VERSION });
  registerAllTools(server, cfg);
  // Diagnostics go to stderr so they never corrupt the stdio protocol on stdout.
  process.stderr.write(
    `ovh-mcp ${VERSION} ready on ${cfg.endpoint}. ` +
      `${hasCredentials(cfg) ? `Credentials from ${cfg.source}.` : `No credentials: ${cfg.credentialError ?? "missing"} Public catalogs still work.`}` +
      `${cfg.readOnly ? " Read-only mode." : ""}${cfg.allowBilled ? " Billed operations allowed with confirm." : ""}${isLean() ? " Lean tool set." : ""}\n`,
  );
  await server.connect(new StdioServerTransport());
}

async function runHttp(argv: string[]): Promise<number> {
  const i = argv.indexOf("--port");
  const port = i >= 0 ? Number(argv[i + 1]) : 43411;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write("ovh-mcp serve: --port needs a number from 0 to 65535.\n");
    return 2;
  }
  const cfg = loadConfig();
  const h = await startHttp(cfg, { port, token: process.env.OVH_MCP_HTTP_TOKEN || undefined });
  process.stderr.write(`ovh-mcp ${VERSION} on ${h.url}\nSend Authorization: Bearer ${process.env.OVH_MCP_HTTP_TOKEN ? "<your OVH_MCP_HTTP_TOKEN>" : h.token}\nLoopback only. Press Ctrl+C to stop.\n`);
  await new Promise<void>((resolve) => process.once("SIGINT", () => void h.close().then(resolve)));
  return 0;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (cmd === "setup" || cmd === "init") return void (process.exitCode = await runSetup(argv.slice(1)));
  if (cmd === "doctor") return void (process.exitCode = await runDoctor(argv.slice(1)));
  if (cmd === "map") return void (process.exitCode = await runMap(argv.slice(1)));
  if (cmd === "audit") return void (process.exitCode = await runAudit(argv.slice(1)));
  if (cmd === "serve") return void (process.exitCode = await runHttp(argv.slice(1)));
  if (cmd === "accounts") return void (process.exitCode = await runAccounts(argv.slice(1)));
  if (cmd === "version" || cmd === "--version" || cmd === "-v") return void process.stdout.write(`${VERSION}\n`);
  if (cmd === "help" || cmd === "--help" || cmd === "-h") return printHelp();
  await runServer();
}

main().catch((err) => {
  process.stderr.write(`ovh-mcp failed to start: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
