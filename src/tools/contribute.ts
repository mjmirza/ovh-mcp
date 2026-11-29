// Contribution loop. Turns a gap into a contribution with a prefilled issue link, and the
// steps to open a pull request. Never files anything on its own.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const REPO = "https://github.com/mjmirza/ovh-mcp";

export function issueUrl(title: string, body: string, labels: string): string {
  const url = new URL(`${REPO}/issues/new`);
  url.searchParams.set("title", title);
  url.searchParams.set("body", body);
  url.searchParams.set("labels", labels);
  return url.toString();
}

export function registerContributeTool(server: McpServer): void {
  server.registerTool(
    "contribute_or_report",
    {
      title: "Report a gap or contribute",
      description:
        "When an OVHcloud capability is missing or misbehaving, returns a prefilled GitHub issue link and the steps to open a pull request. It never files the issue itself.",
      inputSchema: {
        what: z.string().min(1).max(2000).describe("What you wanted to do or what went wrong."),
        endpoint: z.string().max(200).optional().describe("Method and path if known, for example POST /vps/{serviceName}/reboot."),
        query_id: z.string().max(120).optional().describe("The OVH query id from the error, if any."),
        kind: z.enum(["missing", "bug"]).optional().describe("missing capability or a bug. Default missing."),
      },
    },
    async (args) => {
      const kind = args.kind ?? "missing";
      const title = `[${kind}] ${args.what.slice(0, 70)}`;
      const body =
        `## What I wanted to do\n${args.what}\n\n` +
        (args.endpoint ? `Endpoint: ${args.endpoint}\n` : "") +
        (args.query_id ? `OVH query id: ${args.query_id}\n` : "") +
        `\n## Notes\nFiled through the ovh-mcp contribute_or_report tool. A workaround may be the generic ovh_request tool.\n`;
      const link = issueUrl(title, body, kind === "bug" ? "bug" : "enhancement,missing-endpoint");
      const out =
        `Two ways to help.\n\n1. Open this prefilled issue, review it and submit:\n${link}\n\n` +
        `2. If you already have the fix, open a pull request:\n   - Fork ${REPO}\n   - Add or update the tool and its test\n` +
        `   - Check it live against your own account and paste the result\n   - Run npm run build and npm run test:offline, then open the PR`;
      return { content: [{ type: "text" as const, text: out }] };
    },
  );
}
