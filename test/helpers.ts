// Offline test helpers: a recording fetch mock, an in-memory MCP client, and a tiny assert.
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig, type OvhConfig } from "../src/config.js";
import { registerAllTools } from "../src/tools/register.js";
import { resetClock } from "../src/http.js";
import { resetRights } from "../src/tools/common.js";
import { resetCatalogs } from "../src/catalog.js";
import { resetOrderGuard } from "../src/order-guard.js";

// Order reservations and saved accounts always go to a fresh throwaway home, even when one is inherited.
process.env.OVH_MCP_HOME = mkdtempSync(join(tmpdir(), "ovh-mcp-test-"));

export const KEYS = { ak: "AppKeyAAAA1234567", as: "AppSecretBBBBBBBBBBBBBBBBBBBBBBBBB", ck: "ConsumerCCCCCCCCCCCCCCCCCCCCCCCCC" };

export function cfgWith(env: Record<string, string> = {}): OvhConfig {
  return loadConfig({ OVH_APPLICATION_KEY: KEYS.ak, OVH_APPLICATION_SECRET: KEYS.as, OVH_CONSUMER_KEY: KEYS.ck, ...env }, {});
}

export interface Sent {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

type Reply = unknown | { status: number; body: unknown; headers?: Record<string, string> };
export type Route = (req: Sent) => Reply | undefined;

export const sent: Sent[] = [];
let inFlight = 0;
export let peakInFlight = 0;

/** Replace fetch. Each route returns a JSON body, or {status, body}, or undefined to pass. */
export function mockFetch(routes: Route[], delayMs = 0): void {
  sent.length = 0;
  peakInFlight = 0;
  inFlight = 0;
  resetClock();
  resetRights();
  resetCatalogs();
  resetOrderGuard();
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const u = new URL(url);
    const req: Sent = { method: init.method ?? "GET", url, path: u.pathname.replace(/^\/(1\.0|v2)/, ""), headers: (init.headers ?? {}) as Record<string, string>, body: typeof init.body === "string" ? init.body : "" };
    if (u.pathname === "/1.0/auth/time") return new Response(String(Math.floor(Date.now() / 1000) + 5), { status: 200 });
    sent.push(req);
    // Set by test/schema-conformance.ts to check every request a tool builds against the live schema.
    if (process.env.OVH_MCP_SCHEMA_LOG) appendFileSync(process.env.OVH_MCP_SCHEMA_LOG, JSON.stringify({ host: u.origin, method: req.method, api: u.pathname.startsWith("/v2") ? "v2" : "v1", path: req.path, query: [...u.searchParams.entries()], body: req.body }) + "\n");
    inFlight++;
    peakInFlight = Math.max(peakInFlight, inFlight);
    try {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      for (const route of routes) {
        const out = route(req);
        if (out === undefined) continue;
        const shaped = out && typeof out === "object" && "status" in (out as object) && "body" in (out as object) ? (out as { status: number; body: unknown; headers?: Record<string, string> }) : { status: 200, body: out };
        return new Response(shaped.body === null ? "" : JSON.stringify(shaped.body), { status: shaped.status, headers: { "x-ovh-queryid": "EU.test.query.1", ...(shaped.headers ?? {}) } });
      }
      return new Response(JSON.stringify({ class: "Client::NotFound", message: "This service does not exist" }), { status: 404, headers: { "x-ovh-queryid": "EU.test.query.404" } });
    } finally {
      inFlight--;
    }
  }) as typeof fetch;
}

/** Route helper: match method and exact path (or a regex), return a body. */
export const on = (method: string, path: string | RegExp, body: Reply | ((r: Sent) => Reply)): Route => (req) =>
  req.method === method && (typeof path === "string" ? req.path === path : path.test(req.path)) ? (typeof body === "function" ? (body as (r: Sent) => Reply)(req) : body) : undefined;

/** What the order guard reads before a checkout. One VPS in DE, in stock, no recent order. */
export const orderGuardReads = (cart: string): Route[] => [
  on("GET", `/order/cart/${cart}/item/7`, { itemId: 7, productId: "vps", settings: { planCode: "vps-2027-model4" }, configurations: [1] }),
  on("GET", `/order/cart/${cart}/item/7/configuration/1`, { id: 1, label: "vps_datacenter", value: "DE" }),
  on("GET", "/vps/order/rule/datacenter", { datacenters: [{ datacenter: "DE", status: "available" }] }),
  on("GET", "/me/order", []),
  on("GET", "/me", { nichandle: "ab12345-ovh", ovhSubsidiary: "DE" }),
];

export async function client(cfg: OvhConfig, env: NodeJS.ProcessEnv = {}): Promise<{ call: (name: string, args?: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>; tools: () => Promise<Array<{ name: string; title?: string; description?: string }>>; close: () => Promise<void> }> {
  const server = new McpServer({ name: "ovh-mcp", version: "test" });
  registerAllTools(server, cfg, env);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), c.connect(b)]);
  return {
    call: async (name, args = {}) => {
      const r = (await c.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
      return { text: r.content.map((x) => x.text).join("\n"), isError: !!r.isError };
    },
    tools: async () => (await c.listTools()).tools,
    close: () => c.close(),
  };
}

let passed = 0;
let total = 0;
export function assert(label: string, cond: boolean): void {
  total++;
  if (cond) passed++;
  process.stdout.write(`${cond ? "OK  " : "FAIL"} ${label}\n`);
}
export function done(suite: string): void {
  process.stdout.write(`\n${passed}/${total} ${suite} checks passed\n`);
  if (passed !== total) process.exitCode = 1;
}
