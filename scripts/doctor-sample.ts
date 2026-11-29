// Runs the real doctor against a mocked OVHcloud and a throwaway home with one connected app,
// so the README picture shows true output with demo keys and dates, never a real account.
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const home = mkdtempSync(path.join(os.tmpdir(), "ovh-doctor-demo-"));
process.env.HOME = home;
process.env.OVH_CONF_FILE = path.join(home, "none.conf");
process.chdir(home);
const keys = { OVH_ENDPOINT: "ovh-eu", OVH_APPLICATION_KEY: "aaaaaaaaaaaaaaaa", OVH_APPLICATION_SECRET: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", OVH_CONSUMER_KEY: "cccccccccccccccccccccccccccccccc" };
writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { ovh: { command: "npx", args: ["-y", "ovh-mcp"], env: keys } } }));
const reply = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.endsWith("/auth/time")) return reply(Math.floor(Date.now() / 1000));
  if (url.includes("/auth/currentCredential")) return reply({ status: "validated", expiration: "2027-02-28T12:00:00+01:00", rules: [{ method: "GET", path: "/*" }, { method: "PUT", path: "/*" }, { method: "POST", path: "/*" }] });
  return reply({});
}) as typeof fetch;
process.env.NO_COLOR = "1";
const { runDoctor } = await import("../src/setup/doctor.js");
await runDoctor([]);
