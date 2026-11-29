#!/usr/bin/env node
// ovh-mcp. Model Context Protocol server for OVHcloud, over stdio, with a cost guard
// and token-efficient responses. Subcommands for setup and doctor arrive in a later phase.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { hasCredentials, loadConfig } from "./config.js";
import { isLean, registerAllTools } from "./tools/register.js";
import { VERSION } from "./version.js";

function printHelp(): void {
  process.stdout.write(
    [
      "",
      `  ovh-mcp ${VERSION}`,
      "  Model Context Protocol server for OVHcloud.",
      "",
      "  Commands:",
      "    (no args)   Run the MCP server over stdio. This is how MCP clients launch it.",
      "    help        Show this help.",
      "    version     Print the version.",
      "",
      "  Credentials come from OVH_APPLICATION_KEY, OVH_APPLICATION_SECRET and OVH_CONSUMER_KEY,",
      "  or from ~/.ovh.conf. Billed operations stay off until OVH_MCP_ALLOW_BILLED=1.",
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

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (cmd === "version" || cmd === "--version" || cmd === "-v") return void process.stdout.write(`${VERSION}\n`);
  if (cmd === "help" || cmd === "--help" || cmd === "-h") return printHelp();
  await runServer();
}

main().catch((err) => {
  process.stderr.write(`ovh-mcp failed to start: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
