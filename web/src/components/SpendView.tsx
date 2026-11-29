import { useEffect, useState } from "react";
import { Alert02Icon, Coins02Icon, Loading03Icon, Refresh03Icon } from "hugeicons-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { money, visible } from "@/lib/format";
import { api } from "@/lib/api";
import type { SpendReport } from "../../../src/map/spend-types";

// Spend history from OVHcloud's own bills, month by month, next to the map's estimate of today.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthName = (key: string) => {
  const [y, m] = key.split("-");
  return `${MONTHS[Number(m) - 1]} ${y}`;
};

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="rounded-2xl">
      <CardContent className="flex flex-col gap-1 p-4">
        <span className="text-[12px] text-muted-foreground">{label}</span>
        <span className="text-[22px] leading-7 font-semibold tabular-nums">{value}</span>
        {hint && <span className="text-[12px] text-muted-foreground">{hint}</span>}
      </CardContent>
    </Card>
  );
}

export function SpendView({ workspace, generatedAt, demo }: { workspace?: string; generatedAt: string; demo: boolean }) {
  const [report, setReport] = useState<SpendReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setError(null);
    api
      .spend(workspace)
      .then((r) => live && setReport(r))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [workspace, generatedAt, tick]);

  if (error)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <Alert02Icon size={20} className="text-risk" />
        <p className="max-w-md text-[14px]">{error}</p>
        <Button className="rounded-lg" onClick={() => setTick((t) => t + 1)}>
          Try again
        </Button>
      </div>
    );
  if (!report)
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[13px] text-muted-foreground">
        <Loading03Icon size={18} className="animate-spin" /> Reading your bills
      </div>
    );

  const cur = report.currency;
  const max = Math.max(1, ...report.months.map((m) => m.net));
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-4 p-4 sm:p-6">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-[11px] bg-secondary">
            <Coins02Icon size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-[18px] font-semibold">Spend history{demo || report.source === "sample" ? ", sample data" : ""}</h2>
            <p className="text-[13px] text-muted-foreground">{visible(report.summary)}</p>
          </div>
          <Button variant="ghost" size="icon-sm" className="shrink-0 rounded-lg" aria-label="Read the bills again" onClick={() => setTick((t) => t + 1)}>
            <Refresh03Icon size={16} />
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Tile label="Average of the last 3 finished months, net" value={report.recentAverage === null ? "No bills yet" : money(report.recentAverage, cur)} />
          <Tile label="Last finished month against the one before" value={report.lastChange === null ? "Not enough months" : `${report.lastChange > 0 ? "+" : ""}${report.lastChange} %`} />
          <Tile label="The map estimates today, per month" value={money(report.runRate, cur)} hint="An estimate from current prices, not a bill" />
        </div>

        <Card className="rounded-2xl">
          <CardContent className="p-2 sm:p-3">
            <h3 className="px-3 pt-2 pb-1 text-[13px] font-medium">Billed per month, net of VAT</h3>
            {report.months.length === 0 ? (
              <p className="px-3 pb-3 text-[13px] text-muted-foreground">No bills in this window.</p>
            ) : (
              <ul className="flex flex-col" aria-label="Billed per month">
                {report.months.map((m) => (
                  <li key={m.month}>
                    <button
                      type="button"
                      aria-expanded={open === m.month}
                      onClick={() => setOpen(open === m.month ? null : m.month)}
                      className="grid w-full grid-cols-[84px_1fr_auto] items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <span className="text-muted-foreground tabular-nums">{monthName(m.month)}</span>
                      <span className="h-2.5 overflow-hidden rounded-full bg-secondary" aria-hidden>
                        <span className="block h-full rounded-full bg-primary transition-[width]" style={{ width: `${Math.max(2, (m.net / max) * 100)}%` }} />
                      </span>
                      <span className="tabular-nums">{money(m.net, cur)}</span>
                    </button>
                    <div className={cn("px-3 pb-2 text-[12px] text-muted-foreground", open !== m.month && "hidden")}>
                      {m.bills} bill{m.bills === 1 ? "" : "s"}, VAT {money(m.tax, cur)}, gross {money(m.gross, cur)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {report.biggestBills.length > 0 && (
          <Card className="rounded-2xl">
            <CardContent className="p-4">
              <h3 className="mb-2 text-[13px] font-medium">Largest bills</h3>
              <ul className="flex flex-col gap-1 text-[13px]">
                {report.biggestBills.map((b) => (
                  <li key={b.account + b.billId} className="flex justify-between gap-3">
                    <span className="truncate">
                      {visible(b.billId)} <span className="text-muted-foreground">· {b.date.slice(0, 10)} · {visible(b.account)}</span>
                    </span>
                    <span className="shrink-0 tabular-nums">{money(b.net, cur)}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}

        {report.notes.length > 0 && (
          <ul className="flex flex-col gap-1 text-[12px] leading-relaxed text-muted-foreground">
            {report.notes.map((n) => (
              <li key={n}>{visible(n)}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
