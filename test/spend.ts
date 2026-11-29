// Spend history: bills fold into months, duplicates count once, the local history keeps only
// totals and grows over time, and reading bills sends GETs only and keeps no PDF link or password.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fetchBills, spendReport, type BillSummary } from "../src/map/spend.js";
import { mergeHistory, readHistory } from "../src/map/spend-store.js";
import { sampleSpend } from "../src/map/spend-live.js";
import { sampleGraph } from "../src/map/sample.js";
import { assert, cfgWith, done, mockFetch, on, sent } from "./helpers.js";

const g = sampleGraph(Date.parse("2026-11-29T12:00:00Z"));
const bill = (id: string, date: string, net: number): BillSummary => ({ account: "Main", billId: id, date, net, tax: Math.round(net * 19) / 100, gross: Math.round(net * 119) / 100, currency: "EUR" });
const now = new Date("2026-11-29T12:00:00Z");
const bills = [bill("FR1", "2026-09-02T00:00:00Z", 100), bill("FR2", "2026-10-02T00:00:00Z", 120), bill("FR3", "2026-10-20T00:00:00Z", 30), bill("FR4", "2026-11-02T00:00:00Z", 90), bill("FR2", "2026-10-02T00:00:00Z", 120)];
const r = spendReport(g, bills, now);
assert("months: bills fold into months, newest first", r.months.map((m) => m.month).join() === "2026-11,2026-10,2026-09");
assert("months: a duplicate bill counts once", r.months.find((m) => m.month === "2026-10")!.net === 150 && r.months.find((m) => m.month === "2026-10")!.bills === 2);
assert("average: finished months only, the current one is left out", r.recentAverage === 125);
assert("change: last finished month against the one before", r.lastChange === 50);
assert("run rate: the map estimate rides along", r.runRate === g.totals.monthly && r.summary.includes("The map estimates"));
assert("biggest: the largest bills are listed", r.biggestBills[0]!.billId === "FR2");
assert("empty: no bills says so plainly", spendReport(g, [], now).summary.startsWith("No bills"));
assert("sample: twelve months, labelled as sample", sampleSpend(g, now).months.length === 12 && sampleSpend(g, now).source === "sample");

// The local history.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ovh-spend-"));
const env = { OVH_MCP_HOME: home };
mergeHistory(env, bills.slice(0, 2));
mergeHistory(env, bills.slice(1));
assert("history: merged by bill id, no duplicates", readHistory(env).length === 4);
assert("history: owner-only file", (fs.statSync(path.join(home, "spend-history.json")).mode & 0o777) === 0o600);
fs.writeFileSync(path.join(home, "spend-history.json"), "nope");
assert("history: a corrupt file reads as empty", readHistory(env).length === 0);
fs.rmSync(home, { recursive: true, force: true });

// Reading bills from OVHcloud.
mockFetch([
  on("GET", "/me/bill", ["FR10", "FR9"]),
  on("GET", /^\/me\/bill\/FR\d+$/, (q) => ({ billId: q.path.split("/")[3], date: "2026-10-02T10:00:00+02:00", priceWithoutTax: { value: 10.5, currencyCode: "EUR" }, tax: { value: 2 }, priceWithTax: { value: 12.5 }, pdfUrl: "https://example.invalid/secret.pdf", password: "pw123" })),
]);
const fetched = await fetchBills(cfgWith(), "Main", 24, now.getTime());
assert("fetch: every bill is read, GET only", fetched.length === 2 && sent.every((s) => s.method === "GET"));
assert("fetch: the date window is sent", sent[0]!.url.includes("date.from=2024-11-29"));
assert("fetch: totals kept, no PDF link or password", fetched[0]!.net === 10.5 && fetched[0]!.gross === 12.5 && !JSON.stringify(fetched).includes("pdf") && !JSON.stringify(fetched).includes("pw123"));
done("spend");
