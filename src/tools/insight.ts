// Read-only insight tools: the estate map with costs, the audit, and the spend history.
// Each reads a shared, short-lived copy of the graph, so asking twice costs one read.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { collectGraph } from "../map/collect.js";
import { cachedGraph } from "../map/graph-cache.js";
import { discoverAccounts, listWorkspaces, readStored } from "../map/accounts.js";
import { sampleGraph } from "../map/sample.js";
import { startMapServer } from "../map/server.js";
import { summarize, toMermaid } from "../map/summary.js";
import { audit, auditMarkdown, findingMarkdown } from "../map/audit.js";
import { auditSummary } from "../map/audit-cli.js";
import { liveSpend, sampleSpend } from "../map/spend-live.js";
import type { SpendReport } from "../map/spend.js";
import { DATA_FENCE } from "../text.js";
import { capText } from "../format.js";
import { text } from "./common.js";

const PAGE_SCOPES = 20;
const demo = z.boolean().optional().describe("Use the labelled sample estate.");
const refresh = z.boolean().optional().describe("Read again, skip the one-minute cache.");
const workspace = z.string().max(200).optional().describe("One workspace.");
const failText = (err: unknown) => text(`Error: ${err instanceof Error ? err.message : String(err)}`, true);

function spendText(r: SpendReport, months = 12): string {
  const m = (v: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: r.currency }).format(v);
  const lines = [r.source === "sample" ? "SAMPLE DATA, not your account." : "", r.summary, "", "Month, net, gross, bills"];
  for (const x of r.months.slice(0, months)) lines.push(`  ${x.month}  ${m(x.net)}  ${m(x.gross)}  ${x.bills}`);
  if (!r.months.length) lines.push("  none");
  lines.push("", ...r.notes);
  return lines.filter((l, i) => l || i > 0).join("\n");
}

export function registerInsightTools(server: McpServer, cfg: OvhConfig): void {
  const scopeOf = (ws: string | undefined): { workspace?: string } | { error: string } => {
    if (!ws) return {};
    const names = listWorkspaces(discoverAccounts(cfg, process.env, readStored())).map((w) => w.name);
    return names.includes(ws) ? { workspace: ws } : { error: `Unknown workspace. Known: ${names.join(", ")}.` };
  };
  const graphFor = (scope: { workspace?: string }, again?: boolean) => cachedGraph(JSON.stringify(scope), () => collectGraph(cfg, process.env, scope), { refresh: again });

  server.registerTool("infra_map", {
    title: "Map services and costs",
    description: "Read-only. Every service in your OVHcloud accounts with its monthly cost, top cost drivers and idle services still billed. Starts a local map and returns its link.",
    inputSchema: { serve: z.boolean().optional().describe("Start the local map. Default true."), mermaid: z.boolean().optional().describe("Add a Mermaid diagram."), demo, refresh, workspace },
  }, async (a) => {
    try {
      const scope = scopeOf(a.workspace);
      if ("error" in scope) return text(`Error: ${scope.error}`, true);
      const read = a.demo ? sampleGraph() : await graphFor(scope, a.refresh);
      const graph = { ...read, caveats: [...read.caveats] };
      let url: string | undefined;
      if (a.serve !== false) {
        try {
          url = (await startMapServer(cfg, { demo: a.demo })).url;
        } catch (err) {
          graph.caveats.push(`Map not started. ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      let out = summarize(graph, url);
      if (a.mermaid) out += "\n\n```mermaid\n" + toMermaid(graph) + "\n```";
      return text(out);
    } catch (err) {
      return failText(err);
    }
  });

  server.registerTool("infra_audit", {
    title: "Audit the account",
    description: "Read-only. Security, cost and reliability audit of your OVHcloud accounts. Score and top findings; finding=N gives fix steps.",
    inputSchema: {
      finding: z.number().int().min(1).optional().describe("One finding, with fix steps."),
      full: z.boolean().optional().describe("Full report, 10 findings per page."),
      page: z.number().int().min(1).optional().describe("Page of the full report."),
      top: z.number().int().min(1).max(50).optional().describe("Summary size. Default 8."),
      demo,
      refresh,
      workspace,
    },
  }, async (a) => {
    try {
      const scope = scopeOf(a.workspace);
      if ("error" in scope) return text(`Error: ${scope.error}`, true);
      const graph = a.demo ? sampleGraph() : await graphFor(scope, a.refresh);
      const report = graph.audit ?? audit(graph);
      let out: string;
      if (a.finding) {
        const f = report.findings[a.finding - 1];
        if (!f) return text(`No finding ${a.finding}. There are ${report.findings.length}.`, true);
        out = `${DATA_FENCE}\n\n${findingMarkdown(f, a.finding, graph.currency)}`;
      } else if (a.full) {
        const per = 10;
        const pages = Math.max(1, Math.ceil(report.findings.length / per));
        const page = Math.min(a.page ?? 1, pages);
        out = `${DATA_FENCE}\n\n${auditMarkdown({ ...report, findings: report.findings.slice((page - 1) * per, page * per) }, graph.currency, (page - 1) * per, { maxScopes: page === 1 ? PAGE_SCOPES : 0 })}`;
        if (page < pages) out += `\nPage ${page} of ${pages}. Call again with page=${page + 1}.`;
      } else {
        out = auditSummary(report, graph.currency, a.top ?? 8);
        if (report.findings.length) out = `${DATA_FENCE}\n${out}`;
      }
      return text(capText(out, "Ask for one finding with finding=N."));
    } catch (err) {
      return failText(err);
    }
  });

  server.registerTool("spend_history", {
    title: "Spend history",
    description: "Read-only. Your real OVHcloud bills month by month, next to the estimated monthly run rate.",
    inputSchema: { months: z.number().int().min(1).max(24).optional().describe("Months to list. Default 12."), demo, refresh, workspace },
  }, async (a) => {
    try {
      const scope = scopeOf(a.workspace);
      if ("error" in scope) return text(`Error: ${scope.error}`, true);
      const graph = a.demo ? sampleGraph() : await graphFor(scope, a.refresh);
      const report = a.demo ? sampleSpend(graph) : await liveSpend(cfg, process.env, graph, { workspace: scope.workspace });
      return text(capText(`${DATA_FENCE}\n${spendText(report, a.months)}`, "Pass fewer months."));
    } catch (err) {
      return failText(err);
    }
  });
}
