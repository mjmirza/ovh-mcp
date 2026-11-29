// The local spend history: bill totals merged by account and bill id, owner-only file.
// Keeps months visible after the OVHcloud bill list moves on. A corrupt file reads as empty.
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { homeDir } from "./accounts.js";
import type { BillSummary } from "./spend.js";

const MAX_KEPT = 5000;
const file = (env: NodeJS.ProcessEnv) => path.join(homeDir(env), "spend-history.json");

const isBill = (b: unknown): b is BillSummary => {
  const o = b as Record<string, unknown> | null;
  return !!o && typeof o.account === "string" && typeof o.billId === "string" && typeof o.date === "string" && [o.net, o.tax, o.gross].every((v) => typeof v === "number") && typeof o.currency === "string";
};

export function readHistory(env: NodeJS.ProcessEnv = process.env): BillSummary[] {
  try {
    const raw = JSON.parse(fs.readFileSync(file(env), "utf8")) as { bills?: unknown[] };
    return (Array.isArray(raw.bills) ? raw.bills : []).filter(isBill);
  } catch {
    return [];
  }
}

/** Adds new bills, replaces ones already stored, and returns the merged list, newest first. */
export function mergeHistory(env: NodeJS.ProcessEnv, fresh: BillSummary[]): BillSummary[] {
  const by = new Map(readHistory(env).map((b) => [`${b.account}\u0000${b.billId}`, b]));
  for (const b of fresh.filter(isBill)) by.set(`${b.account}\u0000${b.billId}`, b);
  const all = [...by.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_KEPT);
  const dir = homeDir(env);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = file(env);
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${target} is a symbolic link. Refusing to write through it.`);
  const tmp = `${target}.tmp-${randomBytes(6).toString("hex")}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, bills: all }) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, target);
  return all;
}
