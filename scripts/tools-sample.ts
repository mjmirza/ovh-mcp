// Lists the tools an MCP client receives from the built server, grouped by their safety hints.
// Runs in memory with demo keys and no network, so the picture shows the real tool surface.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config.js";
import { registerAllTools } from "../src/tools/register.js";

const cfg = loadConfig({ OVH_APPLICATION_KEY: "aaaaaaaaaaaaaaaa", OVH_APPLICATION_SECRET: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", OVH_CONSUMER_KEY: "cccccccccccccccccccccccccccccccc" }, {});
const server = new McpServer({ name: "ovh-mcp", version: "demo" });
registerAllTools(server, cfg, {});
const [a, b] = InMemoryTransport.createLinkedPair();
const c = new Client({ name: "demo", version: "1" });
await Promise.all([server.connect(a), c.connect(b)]);
const tools = (await c.listTools()).tools;
const group = (f: (h: Record<string, boolean | undefined>) => boolean) => tools.filter((t) => f((t.annotations ?? {}) as Record<string, boolean>)).map((t) => t.name);
const wrap = (names: string[]) => names.join(", ").replace(/(.{1,100})(, |$)/g, "    $1$2\n").trimEnd();
const lines = [
  `${tools.length} tools, ${(await c.listResources()).resources.length + (await c.listResourceTemplates()).resourceTemplates.length} resources, ${(await c.listPrompts()).prompts.length} prompts`,
  "",
  `Read only (${group((h) => h.readOnlyHint === true).length}):`,
  wrap(group((h) => h.readOnlyHint === true)),
  "",
  `Writes, additive (${group((h) => h.readOnlyHint === false && h.destructiveHint === false).length}):`,
  wrap(group((h) => h.readOnlyHint === false && h.destructiveHint === false)),
  "",
  `Can change or delete, the destructive calls need confirm (${group((h) => h.destructiveHint === true).length}):`,
  wrap(group((h) => h.destructiveHint === true)),
];
process.stdout.write(lines.join("\n") + "\n");
await c.close();
