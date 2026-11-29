// The audit: every flag the collector raises has fix steps, scores and grades add up, names
// cannot inject Markdown, and the CLI's --fail-on and --json work for CI.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { audit, auditMarkdown, findingMarkdown, playbookCodes } from "../src/map/audit.js";
import { auditSummary } from "../src/map/audit-cli.js";
import { sampleGraph } from "../src/map/sample.js";
import type { MapNode } from "../src/map/types.js";
import { assert, done } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const collectSrc = fs.readFileSync(path.join(here, "..", "src", "map", "collect.ts"), "utf8");
const raised = [...collectSrc.matchAll(/(?:risk|waste|info)\("([a-z_]+)"/g)].map((m) => m[1]!);
const codes = new Set(playbookCodes());
assert(`playbook: every code the collector raises has fix steps (${raised.length} raised)`, raised.length > 15 && raised.every((c) => codes.has(c)));

const g = sampleGraph(Date.parse("2026-11-29T12:00:00Z"));
const r = audit(g);
assert("sample: findings exist across severities", r.findings.length >= 10 && r.counts.high > 0 && r.counts.medium > 0 && r.counts.low > 0);
assert("sorted: most severe first", r.findings.every((f, i, a) => i === 0 || ["critical", "high", "medium", "low"].indexOf(a[i - 1]!.severity) <= ["critical", "high", "medium", "low"].indexOf(f.severity)));
assert("savings: only waste findings save money", r.findings.filter((f) => f.monthlySaving).every((f) => ["vps_stopped", "instance_shutoff", "volume_unattached", "snapshot_old", "ip_unrouted"].includes(f.code)));
assert("savings: the stopped VPS and shut-off instance are priced", r.monthlySaving > 100);
assert("scope: one per project, lowest score first", r.scopes.length >= 3 && r.scopes.every((s, i, a) => i === 0 || a[i - 1]!.score <= s.score));
assert("grade: a clean estate scores 100, grade A", audit({ nodes: [] }).score === 100 && audit({ nodes: [] }).grade === "A");
assert("limits: says what it cannot see", r.limits.some((l) => l.includes("does not log in")));
assert("single region: two instances in one region are flagged", r.findings.some((f) => f.code === "single_location"));
const info: MapNode = { id: "x", kind: "vrack", label: "n", account: "a", monthly: 0, details: {}, flags: [{ kind: "info", code: "something_else", text: "t", monthly: null }] };
assert("info notes that are not actionable stay off the report", audit({ nodes: [info] }).findings.length === 0);

const md = auditMarkdown(r);
assert("markdown: headline, project table, findings and limits", md.startsWith("# OVHcloud audit") && md.includes("| Account | Project |") && md.includes("Fix in the OVHcloud Control Panel") && md.includes("What this audit cannot see"));
const evil: MapNode = { id: "e", kind: "domain", label: "[click](https://evil.example) | <img>", account: "a", project: "Services", monthly: 1, details: {}, flags: [{ kind: "risk", code: "domain_transfer_open", text: "t", monthly: null }] };
const em = findingMarkdown(audit({ nodes: [evil] }).findings[0]!, 1);
const resLine = em.split("\n").find((l) => l.startsWith("**Resource"))!;
assert("markdown: a hostile name is escaped where it is prose", !resLine.includes("](https://") && !resLine.includes("<img>") && !/[^\\]\|/.test(resLine));
assert("markdown: inside fix steps the name is a code span, never live Markdown", em.includes("`[click](https://evil.example) | <img>`"));
const sum = auditSummary(r, "EUR", 3);
assert("summary: score, counts, three findings and a pointer to the rest", sum.startsWith("Audit score") && sum.includes("1. [") && sum.includes("more in the full report"));

// The CLI, with the sample estate.
const cli = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", path.join(here, "..", "src", "index.ts"), "audit", ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: os.tmpdir() } });
const json = cli(["--demo", "--json"]);
assert("cli: --json prints the report", json.status === 0 && (JSON.parse(json.stdout) as { score: number }).score > 0);
assert("cli: --fail-on high exits 1 when high findings exist", cli(["--demo", "--fail-on", "high"]).status === 1);
assert("cli: --fail-on critical exits 0 with no critical finding", cli(["--demo", "--fail-on", "critical"]).status === 0);
assert("cli: --fail-on with a wrong value is a usage error", cli(["--demo", "--fail-on", "low"]).status === 2);
const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ovh-audit-")), "a.md");
const written = cli(["--demo", "--out", outFile]);
assert("cli: --out writes the full Markdown report", written.status === 0 && fs.readFileSync(outFile, "utf8").includes("# OVHcloud audit"));
const nokeys = spawnSync(process.execPath, ["--import", "tsx", path.join(here, "..", "src", "index.ts"), "audit"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: os.tmpdir(), OVH_CONF_FILE: "/nonexistent", OVH_MCP_HOME: path.dirname(outFile) } });
assert("cli: without keys it says how to set up, exit 1", nokeys.status === 1 && nokeys.stderr.includes("npx ovh-mcp setup"));
done("audit");
