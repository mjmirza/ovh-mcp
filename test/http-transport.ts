// The Streamable HTTP transport: a real client over a real socket, the bearer token, the
// loopback bind, DNS rebinding protection and session handling. No OVHcloud call is made.
import { request } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { allowedHostsFor, startHttp } from "../src/http-server.js";
import { assert, cfgWith, done } from "./helpers.js";

const h = await startHttp(cfgWith(), { port: 0, token: "t".repeat(32), env: {} });
assert("the server binds to loopback only", (h.server.address() as { address: string }).address === "127.0.0.1");
let shortErr = "";
try {
  await startHttp(cfgWith(), { port: 0, token: "short", env: {} });
} catch (e) {
  shortErr = String(e);
}
assert("a configured token under 24 characters refuses to start, never silently replaced", shortErr.includes("at least 24"));
const random = await startHttp(cfgWith(), { port: 0, env: {} });
assert("with no token a strong random one is generated", random.token.length === 48);
await random.close();

const connect = async (token: string) => {
  const c = new Client({ name: "http-test", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(h.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return c;
};
const c = await connect(h.token);
const tools = (await c.listTools()).tools;
assert(`a real HTTP client lists every tool (${tools.length})`, tools.length > 50 && tools.every((t) => t.annotations));
const r = (await c.callTool({ name: "tool_search", arguments: { query: "dns" } })) as { content: Array<{ text: string }> };
assert("a tool call works over HTTP", r.content[0]!.text.includes("dns_plan"));
const res = await c.listResources();
assert("resources work over HTTP", res.resources.some((x) => x.uri === "ovh://guide/safety"));
const second = await connect(h.token);
assert("two clients get two sessions and both work", (await second.listPrompts()).prompts.length === 3 && (await c.listPrompts()).prompts.length === 3);
const sidA = (c.transport as unknown as { sessionId?: string }).sessionId;
const sidB = (second.transport as unknown as { sessionId?: string }).sessionId;
assert("each client gets its own session id", !!sidA && !!sidB && sidA !== sidB);
await second.close();

let refused = "";
try {
  await connect("x".repeat(32));
} catch (e) {
  refused = String(e);
}
assert("a wrong token is refused", refused.includes("401") || refused.toLowerCase().includes("unauthorized"));

const raw = (path: string, headers: Record<string, string>, body = "") => new Promise<{ status: number; text: string }>((resolve, reject) => {
  const u = new URL(h.url);
  const q = request({ host: "127.0.0.1", port: u.port, path, method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }, (s) => {
    let t = "";
    s.on("data", (d) => (t += d));
    s.on("end", () => resolve({ status: s.statusCode ?? 0, text: t }));
  });
  q.on("error", reject);
  q.end(body);
});
const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
assert("no token, 401", (await raw("/mcp", {}, init)).status === 401);
assert("a foreign Host header is refused (DNS rebinding)", (await raw("/mcp", { authorization: `Bearer ${h.token}`, host: "evil.example" }, init)).status === 403);
assert("only /mcp is served", (await raw("/other", { authorization: `Bearer ${h.token}` }, init)).status === 404);
assert("a request without a session that is not initialize is refused", (await raw("/mcp", { authorization: `Bearer ${h.token}` }, JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }))).status === 400);
assert("an unknown or expired session id gets 404, so the client initializes again", (await raw("/mcp", { authorization: `Bearer ${h.token}`, "mcp-session-id": "nope" }, JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }))).status === 404);
assert("on port 80 the bare host is accepted, since clients drop :80", allowedHostsFor(80).includes("127.0.0.1") && !allowedHostsFor(43411).includes("127.0.0.1"));
assert("malformed JSON is refused cleanly", (await raw("/mcp", { authorization: `Bearer ${h.token}` }, "{not json")).status === 400);

await c.close();
await h.close();
done("http-transport");
