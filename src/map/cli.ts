// `ovh-mcp map` starts the local map and keeps it running until Ctrl+C.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { hasCredentials, loadConfig } from "../config.js";
import { discoverAccounts, readStored } from "./accounts.js";
import { startMapServer } from "./server.js";
import { clientTargets, readWiredCredentials, tilde, type ClientTarget } from "../setup/clients.js";

export interface Opener {
  cmd: string;
  args: string[];
}

/** An absolute path to the system opener, so a hostile PATH cannot swap in its own program. */
export function openerFor(url: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): Opener | undefined {
  if (platform === "darwin") return { cmd: "/usr/bin/open", args: [url] };
  if (platform === "win32") return { cmd: win32.join(env.SystemRoot || "C:" + win32.sep + "Windows", "System32", "cmd.exe"), args: ["/c", "start", "", url] };
  return exists("/usr/bin/xdg-open") ? { cmd: "/usr/bin/xdg-open", args: [url] } : undefined;
}

function openBrowser(url: string, opener: Opener | undefined = openerFor(url)): void {
  if (!opener) return;
  try {
    const child = spawn(opener.cmd, opener.args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Opening is a convenience; the URL is printed either way.
  }
}

// Setup saves the keys inside each app's config, not the shell, so borrow them when the shell
// has none. Without this, `map` run straight after setup would find nothing.
export function mapEnvironment(env: NodeJS.ProcessEnv = process.env, targets: ClientTarget[] = clientTargets(), file?: Record<string, Record<string, string>>): { env: NodeJS.ProcessEnv; from?: ClientTarget } {
  if (hasCredentials(loadConfig(env, file))) return { env };
  const wired = readWiredCredentials(targets).find((w) => w.appKey && w.appSecret && w.consumerKey);
  if (!wired) return { env };
  return { env: { ...env, OVH_ENDPOINT: wired.endpoint ?? "ovh-eu", OVH_APPLICATION_KEY: wired.appKey, OVH_APPLICATION_SECRET: wired.appSecret, OVH_CONSUMER_KEY: wired.consumerKey }, from: wired.target };
}

export async function runMap(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write("Usage: ovh-mcp map [--open] [--demo] [--port N]\n  Local, read-only map of every service and its monthly cost. Default http://127.0.0.1:43410\n");
    return 0;
  }
  const demo = argv.includes("--demo");
  const portArg = argv[argv.indexOf("--port") + 1];
  const port = argv.includes("--port") && /^\d+$/.test(portArg ?? "") ? Number(portArg) : undefined;
  const { env, from } = demo ? { env: process.env, from: undefined } : mapEnvironment();
  const cfg = loadConfig(env);
  const accounts = discoverAccounts(cfg, env, readStored(env));
  if (!demo && accounts.length === 0) {
    process.stderr.write(
      "\n  No OVHcloud keys found, in this terminal, ~/.ovh.conf, or any connected app.\n" +
        "  Connect your account first:   npx ovh-mcp setup\n" +
        "  Or look around a sample map:  npx ovh-mcp map --demo --open\n\n",
    );
    return 1;
  }
  const handle = await startMapServer(cfg, { port, demo, env });
  const source = from ? `\n  Using the keys saved in ${from.name} (${tilde(from.configPath)}).` : "";
  const next = demo ? "\n  This is made-up data. To map your own account, run: npx ovh-mcp setup" : "";
  process.stdout.write(`\n  OVHcloud estate map ${demo ? "(sample data)" : `for ${accounts.length} account(s)`}\n  ${handle.url}${source}\n\n  Local only and read-only. Press Ctrl+C to stop.${next}\n\n`);
  if (argv.includes("--open")) openBrowser(handle.url);
  await new Promise<void>((resolve) => {
    const stop = () => void handle.close().then(resolve);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
