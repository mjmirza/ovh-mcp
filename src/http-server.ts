// Streamable HTTP transport, beside stdio, for clients that connect over a URL. Loopback only,
// a bearer token on every request, DNS rebinding protection, one MCP session per client.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { OvhConfig } from "./config.js";
import { registerAllTools } from "./tools/register.js";
import { VERSION } from "./version.js";

export interface HttpHandle {
  url: string;
  token: string;
  server: Server;
  close: () => Promise<void>;
}

const MAX_BODY = 4 * 1024 * 1024;

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) reject(new Error("body too large"));
      else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined);
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

const sameToken = (given: string, want: string) => given.length === want.length && timingSafeEqual(Buffer.from(given), Buffer.from(want));

/** Starts the HTTP transport on 127.0.0.1. The token is OVH_MCP_HTTP_TOKEN (24+ characters) or random. */
/** Host headers accepted on the loopback port. Clients drop ":80", so the bare host counts there. */
export const allowedHostsFor = (port: number): string[] => [`127.0.0.1:${port}`, `localhost:${port}`, ...(port === 80 ? ["127.0.0.1", "localhost"] : [])];

export async function startHttp(cfg: OvhConfig, opts: { port: number; token?: string; env?: NodeJS.ProcessEnv }): Promise<HttpHandle> {
  if (opts.token !== undefined && opts.token.length < 24) throw new Error("OVH_MCP_HTTP_TOKEN must be at least 24 characters. Unset it to get a random one.");
  const token = opts.token ?? randomBytes(24).toString("hex");
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  let port = opts.port;
  const reply = (res: ServerResponse, status: number, message: string) => {
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
  };
  const server = createServer(async (req, res) => {
    try {
      if ((req.url ?? "").split("?")[0] !== "/mcp") return reply(res, 404, "Not found. The endpoint is /mcp.");
      const auth = String(req.headers.authorization ?? "");
      if (!auth.startsWith("Bearer ") || !sameToken(auth.slice(7), token)) return reply(res, 401, "Unauthorized. Send Authorization: Bearer <token>.");
      const sid = req.headers["mcp-session-id"];
      const body = req.method === "POST" ? await readBody(req) : undefined;
      let transport = typeof sid === "string" ? sessions.get(sid) : undefined;
      // The spec asks for 404 on an unknown session, so a client knows to initialize again.
      if (!transport && typeof sid === "string") return reply(res, 404, "Session not found. Initialize again.");
      if (!transport) {
        if (req.method !== "POST" || !isInitializeRequest(body)) return reply(res, 400, "No valid session. Start with an initialize request.");
        const t = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          enableDnsRebindingProtection: true,
          allowedHosts: allowedHostsFor(port),
          onsessioninitialized: (id) => void sessions.set(id, t),
        });
        t.onclose = () => {
          if (t.sessionId) sessions.delete(t.sessionId);
        };
        const mcp = new McpServer({ name: "ovh-mcp", version: VERSION });
        registerAllTools(mcp, cfg, opts.env);
        await mcp.connect(t);
        transport = t;
      }
      await transport.handleRequest(req, res, body);
    } catch (err) {
      if (!res.headersSent) reply(res, 400, err instanceof Error ? err.message : "bad request");
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (addr && typeof addr === "object") port = addr.port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    server,
    close: async () => {
      await Promise.all([...sessions.values()].map((t) => t.close().catch(() => undefined)));
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
