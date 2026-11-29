// Local web server for the estate map. Loopback only, strict Host and Origin checks, a
// per-launch secret on every API call, a strict CSP, and no OVHcloud key ever sent to the page.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import type { OvhConfig } from "../config.js";
import { collectGraph } from "./collect.js";
import { DEFAULT_WORKSPACE, discoverAccounts, listWorkspaces, readStored, type WorkspaceSummary } from "./accounts.js";
import { sampleGraph } from "./sample.js";
import { collectStatuses, sampleStatuses } from "./live.js";
import { liveSpend, sampleSpend } from "./spend-live.js";
import { onInvalidate } from "./graph-cache.js";
import type { StatusSnapshot } from "./status.js";
import type { SpendReport } from "./spend.js";
import type { InfraGraph } from "./types.js";

/** 43410 is unassigned in the IANA registry and clear of the hetzner-mcp map port. */
export const DEFAULT_MAP_PORT = 43410;
const HOST = "127.0.0.1";
const MIN_REFRESH_MS = 10_000;
const CACHE_MS = 60_000;
const MAX_CACHED_WORKSPACES = 12;
const JOB_DEADLINE_MS = 45_000;
const WEB_DIR = fileURLToPath(new URL("../web/", import.meta.url));
// Running from source (tsx) serves the copy built into dist.
const WEB_FALLBACK = fileURLToPath(new URL("../../dist/web/", import.meta.url));
const ASSET = /^\/assets\/[A-Za-z0-9._-]+\.(js|css|svg|woff2)$/;
const TYPES: Record<string, string> = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".html": "text/html; charset=utf-8" };
export const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const KEY_HEADER = "x-ovhmap";

export interface MapServerHandle {
  /** Opens the map. Carries the per-launch key in the fragment, which is never sent to the server. */
  url: string;
  token: string;
  port: number;
  close: () => Promise<void>;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

let running: MapServerHandle | undefined;

export function mapPortFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.OVH_MCP_MAP_PORT);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : DEFAULT_MAP_PORT;
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, HOST);
  });
}

interface Options {
  port?: number;
  demo?: boolean;
  env?: NodeJS.ProcessEnv;
  collect?: (workspace: string | undefined) => Promise<InfraGraph>;
  statuses?: (workspace: string | undefined) => Promise<StatusSnapshot>;
  spend?: (workspace: string | undefined, graph: InfraGraph) => Promise<SpendReport>;
  deadlineMs?: number;
}

export async function startMapServer(cfg: OvhConfig, opts: Options = {}): Promise<MapServerHandle> {
  if (running) return running;
  const env = opts.env ?? process.env;
  const collect = opts.collect ?? ((ws: string | undefined) => collectGraph(cfg, env, { workspace: ws }));
  const spendOf = opts.spend ?? ((ws: string | undefined, g: InfraGraph) => liveSpend(cfg, env, g, { workspace: ws }));
  const deadline = opts.deadlineMs ?? JOB_DEADLINE_MS;
  const withinDeadline = <T>(job: Promise<T>, what: string): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new HttpError(504, `Reading ${what} from OVHcloud is taking longer than ${Math.round(deadline / 1000)} seconds. It carries on in the background, try again shortly.`)), deadline);
    });
    return Promise.race([job, late]).finally(() => clearTimeout(timer));
  };
  const workspaces = (): WorkspaceSummary[] => (opts.demo ? [{ name: DEFAULT_WORKSPACE, accounts: 1, projects: 3 }] : listWorkspaces(discoverAccounts(cfg, env, readStored(env)), env));

  // One cache slot per workspace, refreshed at most every ten seconds, shared by every tab.
  const cache = new Map<string, { graph: InfraGraph; at: number }>();
  const inflight = new Map<string, Promise<InfraGraph>>();
  let generation = 0;
  const load = (workspace: string | undefined, force: boolean): Promise<InfraGraph> => {
    if (opts.demo) return Promise.resolve({ ...sampleGraph(), workspace });
    const key = workspace ?? "";
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < (force ? MIN_REFRESH_MS : CACHE_MS)) return Promise.resolve(hit.graph);
    let job = inflight.get(key);
    if (!job) {
      const startedAt = generation;
      const mine: Promise<InfraGraph> = collect(workspace)
        .then((graph) => {
          if (startedAt === generation) {
            cache.delete(key);
            cache.set(key, { graph, at: Date.now() });
            while (cache.size > MAX_CACHED_WORKSPACES) cache.delete(cache.keys().next().value!);
          }
          return graph;
        })
        .finally(() => {
          if (inflight.get(key) === mine) inflight.delete(key);
        });
      job = mine;
      inflight.set(key, job);
    }
    return withinDeadline(job, "the map");
  };
  const statusCache = new Map<string, { at: number; job: Promise<StatusSnapshot>; done: boolean }>();
  const liveStatus = (workspace: string | undefined): Promise<StatusSnapshot> => {
    if (opts.demo) return Promise.resolve(sampleStatuses(workspace));
    const key = workspace ?? "";
    const hit = statusCache.get(key);
    if (hit && (!hit.done || Date.now() - hit.at < MIN_REFRESH_MS * 2)) return withinDeadline(hit.job, "live status");
    const job = opts.statuses ? opts.statuses(workspace) : collectStatuses(cfg, env, { workspace });
    const entry = { at: Date.now(), job, done: false };
    job.then(() => ((entry.done = true), (entry.at = Date.now())), () => statusCache.get(key) === entry && statusCache.delete(key));
    statusCache.set(key, entry);
    return withinDeadline(job, "live status");
  };
  const stopListening = onInvalidate(() => {
    generation++;
    inflight.clear();
    cache.clear();
    statusCache.clear();
  });

  // A fresh secret each launch, so another local user or a web page cannot call the API.
  const token = randomBytes(32).toString("hex");
  const expected = Buffer.from(token);
  const authorized = (v: unknown): boolean => {
    if (typeof v !== "string") return false;
    const got = Buffer.from(v);
    return got.length === expected.length && timingSafeEqual(got, expected);
  };

  let boundPort = 0;
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, connectionsCheckingInterval: 1_000 }, async (req, res) => {
    const origins = [`${HOST}:${boundPort}`, `localhost:${boundPort}`];
    if (!origins.includes(String(req.headers.host ?? ""))) return void res.writeHead(421, { "Content-Type": "text/plain" }).end("Misdirected request");
    const common = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin" };
    const json = (status: number, body: unknown) => void res.writeHead(status, { ...common, "Content-Type": "application/json" }).end(JSON.stringify(body));
    const url = new URL(req.url ?? "/", `http://${HOST}`);
    const method = req.method ?? "GET";
    try {
      if (!url.pathname.startsWith("/api/")) {
        if (method !== "GET" && method !== "HEAD") return void res.writeHead(405, { ...common, Allow: "GET, HEAD" }).end();
        if (url.pathname === "/healthz") return void res.writeHead(200, { ...common, "Content-Type": "text/plain" }).end("ok");
        const file = url.pathname === "/" || url.pathname === "/index.html" ? "index.html" : ASSET.test(url.pathname) ? url.pathname.slice(1) : null;
        if (!file) return void res.writeHead(404, { ...common, "Content-Type": "text/plain" }).end("Not found");
        let body: Buffer | undefined;
        for (const dir of [WEB_DIR, WEB_FALLBACK]) {
          body = await readFile(join(dir, file)).catch(() => undefined); // BESTPRACTICE_OK first existing folder wins, so the order matters
          if (body) break;
        }
        if (!body) return void res.writeHead(503, { ...common, "Content-Type": "text/plain" }).end("The map app is not built. Run npm run build.");
        res.writeHead(200, { ...common, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Content-Security-Policy": CSP });
        return void res.end(method === "HEAD" ? undefined : body);
      }
      // A cross-site page cannot add this header without a preflight, and cannot know the secret.
      if (!authorized(req.headers[KEY_HEADER])) {
        const sent = req.headers[KEY_HEADER];
        const missing = !sent || sent === "1";
        const why = missing ? "This page was opened without its access key. Open the full link the map printed when it started (it ends in #k=...)." : "This map link is out of date because the map restarted. Open the new link it printed.";
        return void res.writeHead(403, { ...common, "Content-Type": "text/plain", "X-Ovhmap-Key": missing ? "missing" : "stale" }).end(why);
      }
      const origin = req.headers.origin;
      if (origin && !origins.map((o) => `http://${o}`).includes(origin)) return void res.writeHead(403, { ...common, "Content-Type": "text/plain" }).end("Forbidden origin");
      if (method !== "GET") return void res.writeHead(405, { ...common, Allow: "GET" }).end();
      const list = workspaces();
      const asked = url.searchParams.get("workspace");
      if (asked !== null && !list.some((w) => w.name === asked)) throw new HttpError(400, "Unknown workspace. GET /api/workspaces lists the valid names.");
      const ws = asked ?? list[0]?.name;
      switch (url.pathname) {
        case "/api/workspaces":
          return json(200, { default: list[0]?.name ?? DEFAULT_WORKSPACE, workspaces: list });
        case "/api/graph":
          return json(200, await load(ws, url.searchParams.get("refresh") === "1"));
        case "/api/status":
          return json(200, await liveStatus(ws));
        case "/api/spend": {
          const graph = await load(ws, false);
          return json(200, opts.demo ? sampleSpend(graph) : await withinDeadline(spendOf(ws, graph), "your bills"));
        }
        case "/api/meta":
          return json(200, { mode: opts.demo ? "demo" : "live", readOnly: true, allowBilled: cfg.allowBilled });
        default:
          return json(404, { error: "Not found" });
      }
    } catch (err) {
      if (err instanceof HttpError) return json(err.status, { error: err.message });
      return json(502, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Try the chosen port, then the next nine, so a busy port never blocks the map.
  const first = opts.port ?? mapPortFromEnv(env);
  let lastErr: unknown;
  for (let p = first; p < first + 10; p++) {
    try {
      boundPort = await listen(server, p); // BESTPRACTICE_OK ports are tried in order, each after the last one failed
      running = {
        url: `http://${HOST}:${boundPort}/#k=${token}`,
        token,
        port: boundPort,
        close: () => new Promise<void>((resolve) => {
          running = undefined;
          stopListening();
          server.close(() => resolve());
        }),
      };
      return running;
    } catch (err) {
      lastErr = err;
      if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") break;
    }
  }
  stopListening();
  throw new Error(`Could not start the map server near port ${first}. ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}
