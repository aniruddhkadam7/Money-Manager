"use client";

import Link from "next/link";
import { formatPrice } from "@/lib/finance/describe";
import type { Position } from "@/lib/trading/journal";
import { cn } from "@/lib/utils";
import { StockLogo } from "./stock-logo";
import { stockHref } from "./stock-view";

const up = "text-emerald-700 dark:text-emerald-400";
const down = "text-red-700 dark:text-red-400";

/**
 * The shares you hold, sliding past like a stock exchange board: each with its current price and today's move, and
 * under it how many you hold at what average and the profit on them. Tap one to open it. It pauses under the pointer.
 */
export function HoldingsTicker({ open, ltp, prev }: { open: Position[]; ltp: (symbol: string) => number | null; prev: (symbol: string) => number | null }) {
  if (open.length === 0) return null;

  const items = open.map((p) => {
    const last = ltp(p.symbol);
    const close = prev(p.symbol);
    const dayPct = last !== null && close ? ((last - close) / close) * 100 : null;
    const pnl = last !== null ? last * p.quantity - p.openCostMinor : null;
    return { p, last, dayPct, pnl };
  });

  const list = (copy: boolean) => (
    <ul className="flex shrink-0" aria-hidden={copy || undefined}>
      {items.map(({ p, last, dayPct, pnl }) => (
        <li key={`${p.holding.id}-${p.product}`} className="shrink-0 border-r last:border-r-0">
          <Link
            href={stockHref(p.symbol)}
            tabIndex={copy ? -1 : undefined}
            className="flex items-center gap-2.5 px-4 py-2 outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60"
          >
            <StockLogo symbol={p.symbol} size="sm" />
            <span className="grid tabular-nums">
              <span className="flex items-baseline gap-2 whitespace-nowrap">
                <span className="text-xs font-semibold">{p.symbol}</span>
                <span className="text-sm font-semibold">{last !== null ? formatPrice(last) : "—"}</span>
                {dayPct !== null && (
                  <span className={cn("text-[11px] font-medium", dayPct > 0 ? up : dayPct < 0 ? down : "text-muted-foreground")}>
                    {dayPct > 0 ? "▲" : dayPct < 0 ? "▼" : ""}
                    {Math.abs(dayPct).toFixed(2)}%
                  </span>
                )}
              </span>
              <span className="whitespace-nowrap text-[11px] text-muted-foreground">
                {Math.abs(p.quantity)} {p.quantity < 0 ? "short" : "held"} @ {formatPrice(p.avgPriceMinor)}
                {pnl !== null && pnl !== 0 && (
                  <span className={cn("font-medium", pnl > 0 ? up : down)}>
                    {" "}
                    · {pnl > 0 ? "+" : "−"}
                    {formatPrice(Math.abs(pnl))}
                  </span>
                )}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );

  return (
    <section aria-label="Your shares at the current price" className="ticker overflow-hidden rounded-2xl border glass">
      {/* About 6 seconds a share, so a long list doesn't race past. */}
      <div className="ticker-track flex w-max" style={{ "--ticker-duration": `${Math.max(20, items.length * 6)}s` } as React.CSSProperties}>
        {list(false)}
        {list(true)}
      </div>
    </section>
  );
}
