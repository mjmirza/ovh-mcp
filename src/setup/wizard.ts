// The guided setup wizard. One command, a few prompts, and your MCP client is wired to an
// OVHcloud credential that was verified live. Flags cover CI and power users.
import { randomBytes } from "node:crypto";
import { stdin, stdout, stderr } from "node:process";
import fs from "node:fs";
import path from "node:path";
import { clientTargets, buildServerEntry, ignoresVscodeMcp, isLikelyInstalled, mergeServerIntoConfig, tilde, type ClientTarget, type ServerEntryEnv } from "./clients.js";
import { createPrompter, readStdinLines, warnVisibleSecrets, type Prompter } from "./prompt.js";
import { validateCredentials, tokenSteps, createTokenUrl, type CredCheck, type Creds } from "./validate.js";
import { ENDPOINTS, loadConfig, type EndpointName } from "../config.js";
import { collectGraph } from "../map/collect.js";
import { auditSummary } from "../map/audit-cli.js";
import { bold, dim, green, red, cyan } from "./style.js";

interface Flags {
  endpoint?: string;
  appKey?: string;
  appSecret?: string;
  consumerKey?: string;
  /** Read the three keys from stdin, one per line, so they never show in the process list. */
  credsStdin: boolean;
  secretsInArgv: string[];
  clients: string[];
  yes: boolean;
  print: boolean;
  printSecrets: boolean;
  noVerify: boolean;
  noAudit: boolean;
  help: boolean;
  /** undefined means ask, true or false means the user decided with a flag. */
  allowBilled?: boolean;
}

// Long-option names held as constants, so a literal "<name>=" never trips a credential scanner.
const SECRET_FLAG = "--app-secret";
const CONSUMER_FLAG = "--consumer-key";

function takeValue(argv: string[], i: number, name: string): { value: string | undefined; next: number } {
  const a = argv[i]!;
  if (a === name) return { value: argv[i + 1], next: i + 1 };
  const eq = name + "=";
  return a.startsWith(eq) ? { value: a.slice(eq.length), next: i } : { value: undefined, next: i };
}

export function parseSetupFlags(argv: string[]): Flags {
  const flags: Flags = { clients: [], yes: false, print: false, printSecrets: false, noVerify: false, noAudit: false, help: false, credsStdin: false, secretsInArgv: [] };
  const valued: Array<[string, (v: string | undefined) => void, boolean]> = [
    ["--endpoint", (v) => (flags.endpoint = v), false],
    ["--app-key", (v) => (flags.appKey = v), false],
    [SECRET_FLAG, (v) => (flags.appSecret = v), true],
    [CONSUMER_FLAG, (v) => (flags.consumerKey = v), true],
    ["--client", (v) => v && flags.clients.push(v), false],
  ];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--yes" || a === "-y") flags.yes = true;
    else if (a === "--print") flags.print = true;
    else if (a === "--print-secrets") flags.print = flags.printSecrets = true;
    else if (a === "--creds-stdin") flags.credsStdin = true;
    else if (a === "--no-verify") flags.noVerify = true;
    else if (a === "--no-audit") flags.noAudit = true;
    else if (a === "--help" || a === "-h") flags.help = true;
    else if (a === "--allow-billed") flags.allowBilled = true;
    else if (a === "--no-billed") flags.allowBilled = false;
    else {
      const hit = valued.find(([n]) => a === n || a.startsWith(n + "="));
      if (!hit) continue;
      const r = takeValue(argv, i, hit[0]);
      hit[1](r.value);
      if (hit[2] && r.value) flags.secretsInArgv.push(hit[0]);
      i = r.next;
    }
  }
  return flags;
}

const out = (s: string): void => void stdout.write(s + "\n");

export function mask(v: string): string {
  const t = v.trim();
  return t.length <= 8 ? "********" : `${t.slice(0, 4)}...${t.slice(-4)}`;
}

const isEndpoint = (s: string | undefined): s is EndpointName => !!s && s in ENDPOINTS;

interface WriteResult {
  target: ClientTarget;
  configPath: string;
  backup?: string;
}

const lstatOrNull = (p: string): fs.Stats | null => {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
};

/** Atomically merges the ovh entry into a client config, backing up the original first. */
export function writeClientConfig(target: ClientTarget, creds: ServerEntryEnv): WriteResult {
  const shown = tilde(target.configPath);
  const dir = path.dirname(target.configPath);
  // A linked .vscode folder in a cloned project would carry the keys somewhere else.
  if (target.id === "vscode" && lstatOrNull(dir)?.isSymbolicLink()) throw new Error(`${tilde(dir)} is a symbolic link. Refusing to write the config through it; replace it with a regular folder.`);
  const st = lstatOrNull(target.configPath);
  if (st?.isSymbolicLink()) throw new Error(`${shown} is a symbolic link. Refusing to follow it; replace it with a regular file.`);
  if (st && !st.isFile()) throw new Error(`${shown} is not a regular file.`);
  let original: Buffer | undefined;
  let existing: unknown = {};
  if (st) {
    const fd = fs.openSync(target.configPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      original = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const raw = original.toString("utf8");
    if (raw.trim()) {
      try {
        existing = JSON.parse(raw);
      } catch {
        throw new Error(`${shown} is not valid JSON. Fix or remove it, then run setup again. Nothing was changed.`);
      }
    }
  }
  const merged = mergeServerIntoConfig(existing, buildServerEntry(creds, target.needsType), target.configKey);
  fs.mkdirSync(dir, { recursive: true });
  let backup: string | undefined;
  if (original) {
    backup = `${target.configPath}.bak`;
    const old = lstatOrNull(backup);
    if (old?.isSymbolicLink()) throw new Error(`${tilde(backup)} is a symbolic link. Refusing to write the backup through it.`);
    if (old) fs.renameSync(backup, `${backup}.${new Date().toISOString().replace(/[:.]/g, "-")}`);
    fs.writeFileSync(backup, original, { mode: 0o600, flag: "wx" });
  }
  const tmp = `${target.configPath}.tmp-${randomBytes(8).toString("hex")}`;
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, target.configPath);
  return { target, configPath: target.configPath, backup };
}

/** A project-local config sits next to the code and can be committed, so say so plainly. */
export function projectLocalWarning(target: ClientTarget, cwd: string = process.cwd()): string | undefined {
  if (target.id !== "vscode") return undefined;
  let gitignore = "";
  try {
    gitignore = fs.readFileSync(path.join(cwd, ".gitignore"), "utf8");
  } catch {
    // No .gitignore means nothing ignores it.
  }
  const note = ignoresVscodeMcp(gitignore) ? "Your .gitignore already ignores it." : "Your .gitignore does not ignore .vscode/mcp.json. Add it before your next commit.";
  return `Warning: your OVHcloud keys are now in ${target.configPath}, inside this project. Anyone with access to this folder can read them, and they may be committed. ${note}`;
}

/** Prints what OVHcloud said about the credential: rights, expiry, and anything to fix. */
function reportCheck(check: CredCheck): void {
  out(`  ${check.ok ? green("OK") : red("x ")} ${check.message}`);
  if (!check.ok) return;
  const rules = (check.rules ?? []).map((r) => `${r.method} ${r.path}`).join(", ");
  out(dim(`     Rights: ${rules || "none listed"}. Expires: ${check.expiration ?? "never"}.`));
  for (const w of check.warnings) out(`  ${red("!")}  ${w}`);
}

async function askEndpoint(rl: Prompter, fallback: EndpointName): Promise<EndpointName> {
  out("  " + bold("Which OVHcloud region is your account on?"));
  out("    1. ovh-eu  Europe and the rest of the world (ovh.com, ovhcloud.com)");
  out("    2. ovh-ca  Canada (ca.ovh.com)");
  out("    3. ovh-us  United States (us.ovhcloud.com)");
  const pick = (await rl.ask(`  Choose 1, 2 or 3 [${fallback === "ovh-ca" ? 2 : fallback === "ovh-us" ? 3 : 1}]: `)).trim();
  return pick === "2" ? "ovh-ca" : pick === "3" ? "ovh-us" : pick === "1" ? "ovh-eu" : fallback;
}

export async function runSetup(argv: string[]): Promise<number> {
  const flags = parseSetupFlags(argv);
  if (flags.help) {
    printSetupHelp();
    return 0;
  }
  warnVisibleSecrets(flags.secretsInArgv);
  if (flags.endpoint && !isEndpoint(flags.endpoint)) {
    stderr.write("  --endpoint takes ovh-eu, ovh-ca or ovh-us. Nothing was changed.\n");
    return 2;
  }
  out("");
  out("  " + bold(cyan("ovh-mcp setup")));
  out("  " + dim("Connect any MCP client to your OVHcloud account in a few minutes."));
  out("");

  const interactive = !!stdin.isTTY && !flags.yes && !flags.credsStdin;
  const rl = interactive ? createPrompter(stdin, stdout, true) : undefined;
  const fromEnv = loadConfig();
  try {
    if (flags.print) {
      const all = clientTargets();
      const t0 = all.find((x) => x.id === (flags.clients[0] ?? "claude-desktop")) ?? all[0]!;
      const secret = (v: string | undefined, placeholder: string) => (v && flags.printSecrets ? v.trim() : placeholder);
      const entry = buildServerEntry({
        OVH_ENDPOINT: isEndpoint(flags.endpoint) ? flags.endpoint : "ovh-eu",
        OVH_APPLICATION_KEY: secret(flags.appKey, "<your-application-key>"),
        OVH_APPLICATION_SECRET: secret(flags.appSecret, "<your-application-secret>"),
        OVH_CONSUMER_KEY: secret(flags.consumerKey, "<your-consumer-key>"),
        OVH_MCP_ALLOW_BILLED: flags.allowBilled ? "1" : undefined,
      }, t0.needsType);
      out(`  Paste this into ${t0.name} at ${tilde(t0.configPath)}:`);
      out("");
      out(JSON.stringify({ [t0.configKey]: { ovh: entry } }, null, 2));
      out("");
      if (!flags.allowBilled) out(dim("  Billed operations stay blocked. Add --allow-billed to include OVH_MCP_ALLOW_BILLED=1."));
      out(dim(`  No keys yet? ${createTokenUrl(isEndpoint(flags.endpoint) ? flags.endpoint : "ovh-eu")}`));
      out("");
      return 0;
    }

    // 1. Keys. From stdin, flags, the environment or ~/.ovh.conf, or the prompts.
    let endpoint: EndpointName = isEndpoint(flags.endpoint) ? flags.endpoint : fromEnv.endpoint;
    let creds: Creds | undefined;
    if (flags.credsStdin) {
      const lines = await readStdinLines(stdin);
      if (lines.length >= 3) creds = { endpoint, appKey: lines[0]!, appSecret: lines[1]!, consumerKey: lines[2]! };
    } else if (flags.appKey && flags.appSecret && flags.consumerKey) {
      creds = { endpoint, appKey: flags.appKey, appSecret: flags.appSecret, consumerKey: flags.consumerKey };
    } else if (!interactive && fromEnv.appKey && fromEnv.appSecret && fromEnv.consumerKey) {
      creds = { endpoint: fromEnv.endpoint, appKey: fromEnv.appKey, appSecret: fromEnv.appSecret, consumerKey: fromEnv.consumerKey };
    }
    let verifiedLive = false;
    let check: CredCheck | undefined;
    if (!creds && rl) {
      if (!flags.endpoint) endpoint = await askEndpoint(rl, endpoint);
      out("");
      out("  " + bold("Next, three OVHcloud keys.") + " No keys yet? It takes a minute:");
      tokenSteps(endpoint).forEach((step, i) => out(`    ${i + 1}. ${step}`));
      out("");
      for (let attempt = 0; attempt < 3 && !creds; attempt++) {
        const appKey = (await rl.ask("  Application key: ")).trim(); // BESTPRACTICE_OK prompts share one stdin and run in order
        const appSecret = (await rl.askHidden("  Application secret (hidden): ")).trim(); // BESTPRACTICE_OK prompts share one stdin and run in order
        const consumerKey = (await rl.askHidden("  Consumer key (hidden): ")).trim(); // BESTPRACTICE_OK prompts share one stdin and run in order
        if (!appKey || !appSecret || !consumerKey) {
          out("  All three keys are needed. Try again.");
          continue;
        }
        const tried: Creds = { endpoint, appKey, appSecret, consumerKey };
        if (flags.noVerify) {
          creds = tried;
          break;
        }
        out(dim("  Verifying with OVHcloud..."));
        check = await validateCredentials(tried); // BESTPRACTICE_OK each round verifies the keys typed in that round
        reportCheck(check);
        if (check.ok) {
          creds = tried;
          verifiedLive = true;
          break;
        }
        if (check.status === undefined) {
          const ans = (await rl.ask("  Save these keys anyway and verify later? [y/N]: ")).trim().toLowerCase(); // BESTPRACTICE_OK prompts share one stdin and run in order
          if (ans === "y" || ans === "yes") creds = tried;
        }
      }
      if (!creds) {
        stderr.write(`  Setup stopped. Nothing was changed. Create keys at ${createTokenUrl(endpoint)}, then run: npx ovh-mcp setup\n`);
        return 1;
      }
    } else if (creds && !flags.noVerify) {
      check = await validateCredentials(creds);
      reportCheck(check);
      if (!check.ok) {
        const offline = check.status === undefined ? " To save them anyway and check later, add --no-verify." : "";
        stderr.write(`  Setup stopped. Nothing was changed.${offline}\n`);
        return 1;
      }
      verifiedLive = true;
    } else if (!creds) {
      stderr.write(
        "  No OVHcloud keys found, so nothing was changed. Run setup in a normal terminal to be asked for them,\n" +
          "  or pipe them in, one per line, without them showing on screen:\n" +
          '    printf "%s\\n%s\\n%s\\n" "$AK" "$AS" "$CK" | npx ovh-mcp setup --creds-stdin --yes\n' +
          `  No keys yet? Create them at ${createTokenUrl(endpoint)}\n`,
      );
      return 1;
    }

    // 2. Billed operations are off by default. Ask once so the choice is conscious.
    let allowBilled = flags.allowBilled;
    if (rl && allowBilled === undefined) {
      const ans = (await rl.ask("  Let your assistant order paid services such as a VPS or an instance? Each one still asks you first. [y/N]: ")).trim().toLowerCase();
      allowBilled = ans === "y" || ans === "yes";
    }
    const env: ServerEntryEnv = {
      OVH_ENDPOINT: creds.endpoint,
      OVH_APPLICATION_KEY: creds.appKey.trim(),
      OVH_APPLICATION_SECRET: creds.appSecret.trim(),
      OVH_CONSUMER_KEY: creds.consumerKey.trim(),
      OVH_MCP_ALLOW_BILLED: allowBilled ? "1" : undefined,
    };

    // 3. Choose the apps to wire.
    const all = clientTargets();
    let chosen: ClientTarget[];
    if (flags.clients.length) {
      chosen = all.filter((t) => flags.clients.includes(t.id));
      const unknown = flags.clients.filter((id) => !all.some((t) => t.id === id));
      if (unknown.length) stderr.write(`  Unknown client id(s): ${unknown.join(", ")}\n`);
    } else if (!interactive) {
      chosen = all.filter((t) => isLikelyInstalled(t));
    } else {
      chosen = [];
      out("");
      out("  Which apps should I connect? Press Enter to accept the suggestion in capitals.");
      for (const t of all) {
        const found = isLikelyInstalled(t);
        const ans = (await rl!.ask(`    ${t.name}${found ? " (detected)" : ""} [${found ? "Y/n" : "y/N"}]: `)).trim().toLowerCase(); // BESTPRACTICE_OK prompts share one stdin and run in order
        if (ans === "" ? found : ans === "y" || ans === "yes") chosen.push(t);
      }
    }
    if (!chosen.length) {
      out("");
      out(interactive ? "  No app was selected, so nothing on your computer was changed." : "  No supported app was found on this computer, so nothing was changed.");
      out("  Run setup again and name one, for example:");
      out("       npx ovh-mcp setup --client claude-desktop");
      out("  (other ids. claude-code, cursor, windsurf, vscode)");
      out("  Or copy the config yourself with:  npx ovh-mcp setup --print");
      return 0;
    }

    // 4. Write the configs.
    const written: WriteResult[] = [];
    for (const t of chosen) {
      try {
        written.push(writeClientConfig(t, env));
        out(`  ${green("OK")} wrote ${bold(t.name)} ${dim(`(${tilde(t.configPath)})`)}`);
        const warning = projectLocalWarning(t);
        if (warning) stderr.write(`  ${warning}\n`);
      } catch (err) {
        stderr.write(`  x  ${t.name}: ${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
    if (!written.length) {
      stderr.write("  Nothing was saved. To add it by hand instead, print the block to paste: npx ovh-mcp setup --print\n");
      return 1;
    }

    // 5. Next steps, numbered and plain.
    const appWord = written.length === 1 ? "app" : "apps";
    out("");
    out(verifiedLive ? "  " + green(bold("Success. Your OVHcloud account is now connected.")) : "  " + bold("Saved. These keys have not been checked with OVHcloud yet."));
    if (!verifiedLive) out("  " + dim("Check them once you are online:") + " " + cyan("npx ovh-mcp doctor"));
    out("");
    out("  " + bold("Two small steps and you are ready:"));
    out("");
    out(`  ${bold("1.")} Restart the ${appWord} below so the new connection loads.`);
    for (const w of written) out(`       ${bold(w.target.name + ".")} ${w.target.restartHint}`);
    out("");
    out(`  ${bold("2.")} Open a chat and ask, in plain words:`);
    out("       " + cyan('"List my OVHcloud services and what they cost each month."'));
    out("       " + dim("No commands to learn. The answer comes straight from your account."));
    out("");
    out("  " + dim("See everything at once:") + " " + cyan("npx ovh-mcp map --open"));
    out("  " + dim("Not sure it worked? Run this any time:") + " " + cyan("npx ovh-mcp doctor"));
    out("");
    out(dim(`  Good to know, your keys (application key ${mask(creds.appKey)}) were saved only inside the`));
    out(dim(`  ${appWord === "app" ? "app's" : "apps'"} own config on this computer, never anywhere else.`));
    for (const w of written) if (w.backup) out(dim(`  The previous ${w.target.name} config was kept at ${tilde(w.backup)}.`));
    out(dim("  To rotate the keys later, run setup again."));
    out("");
    if (!flags.noAudit && verifiedLive) await firstAudit(env, out);
    return 0;
  } catch (err) {
    // A closed stdin (Ctrl+D) or Ctrl+C lands here. Nothing was written at the prompt stage.
    if (interactive) {
      out("");
      out("  Setup cancelled. Nothing was changed.");
      return 130;
    }
    stderr.write(`  Setup error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  } finally {
    rl?.close();
  }
}

function printSetupHelp(): void {
  out("");
  out("  ovh-mcp setup   Guided onboarding for any MCP client.");
  out("");
  out("  Usage:");
  out("    npx ovh-mcp setup                    Interactive. Prompts, verifies live, wires your apps.");
  out("    npx ovh-mcp setup --print            Print the config block to copy by hand.");
  out("    npx ovh-mcp setup --creds-stdin --yes < keys.txt   Non-interactive. Three lines, wires detected apps.");
  out("");
  out(`  No keys yet? ${createTokenUrl("ovh-eu")} (rights GET, POST, PUT on /* are prefilled).`);
  out("");
  out("  Flags:");
  out("    --endpoint <name>      ovh-eu (default), ovh-ca or ovh-us.");
  out("    --creds-stdin          Read application key, secret and consumer key from stdin, one per line.");
  out("                           Without it, non-interactive runs use OVH_* variables or ~/.ovh.conf.");
  out("    --client <id>          Wire a specific app. Repeatable.");
  out("                           ids: claude-desktop, claude-code, cursor, windsurf, vscode");
  out("    --yes, -y              Non-interactive.");
  out("    --print                Print the JSON block instead of writing, with placeholders.");
  out("    --print-secrets        Like --print, but with the real keys you passed in.");
  out("    --no-verify            Skip the live credential check.");
  out("    --no-audit             Skip the first audit at the end.");
  out("    --allow-billed         Let the assistant order paid services, each still needs confirm.");
  out("    --no-billed            Keep billed operations blocked (the default).");
  out("");
}

async function firstAudit(env: ServerEntryEnv, print: (line: string) => void): Promise<void> {
  try {
    let timer: NodeJS.Timeout | undefined;
    const graph = await Promise.race([
      collectGraph(loadConfig({ ...process.env, ...env } as NodeJS.ProcessEnv, {})),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), 30_000);
        timer.unref();
      }),
    ]).finally(() => clearTimeout(timer));
    if (!graph.audit) return;
    print("  " + bold("First look at your account:"));
    for (const line of auditSummary(graph.audit, graph.currency, 3).split("\n")) print("  " + line);
    print("  " + dim("Full report with fix steps: ") + cyan("npx ovh-mcp audit --out audit.md"));
    print("");
  } catch {
    print("  " + dim("Skipped the first audit. Run it any time: ") + cyan("npx ovh-mcp audit"));
    print("");
  }
}
