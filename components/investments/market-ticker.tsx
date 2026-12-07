"use client";

import { useEffect, useState } from "react";
import type { LtpResponse } from "@/lib/stocks/yahoo";
import { authFetch } from "@/lib/cloud/client";
import { refreshTradingDay } from "@/lib/stocks/trading-day";
import { LIVE_EVERY_MS, loadPrices } from "@/lib/stocks/price-cache";
import { cn } from "@/lib/utils";

/** The market's headline indices, by their Yahoo symbols. Any Yahoo doesn't answer for is left out of the strip. */
const INDICES: { symbol: string; name: string }[] = [
  { symbol: "^NSEI", name: "NIFTY 50" },
  { symbol: "^NSEBANK", name: "BANK NIFTY" },
  { symbol: "^BSESN", name: "SENSEX" },
];
const KEY = INDICES.map((i) => i.symbol).sort().join(",");

const fmt = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Index prices: on opening (from this device when the market is closed and they can't have moved), then once a
 * minute while the market is trading and the page is on screen.
 */
function useIndices() {
  const [data, setData] = useState<LtpResponse | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async (force = false) => {
      if (document.visibilityState !== "visible") return;
      const trading = await refreshTradingDay();
      if (!force && !trading) return;
      try {
        const body = await loadPrices(KEY.split(","), async (symbols) => {
          const res = await authFetch(`/api/stocks/ltp?symbols=${encodeURIComponent(symbols)}`);
          return res.ok ? ((await res.json()) as LtpResponse) : null;
        });
        if (alive && body) setData(body);
      } catch {
        // Kept as it was: the strip shows the last prices it had.
      }
    };
    void load(true);
    const timer = setInterval(() => void load(), LIVE_EVERY_MS);
    const onShow = () => void load();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);
  return data;
}

/** A row across the top of Investments with Nifty 50, Bank Nifty and Sensex side by side, with today's move. */
export function MarketTicker() {
  const data = useIndices();
  const items = INDICES.flatMap((i) => {
    const p = data?.prices[i.symbol];
    if (!p) return [];
    const change = p.prevClose ? p.price - p.prevClose : null;
    const pct = change !== null && p.prevClose ? (change / p.prevClose) * 100 : null;
    return [{ ...i, price: p.price, change, pct }];
  });

  if (!data) return <div className="h-16 animate-pulse rounded-2xl bg-muted" aria-hidden />;
  if (items.length === 0) return null;

  return (
    <section aria-label="Market indices" className="overflow-hidden rounded-2xl border glass">
      <ul className="grid grid-cols-3 divide-x">
        {items.map((i) => {
          const up = (i.change ?? 0) > 0;
          const down = (i.change ?? 0) < 0;
          const color = up ? "text-emerald-700 dark:text-emerald-400" : down ? "text-red-700 dark:text-red-400" : "text-muted-foreground";
          return (
            <li key={i.symbol} className="min-w-0 px-3 py-2.5 tabular-nums sm:px-5">
              <p className="truncate text-[11px] font-semibold tracking-wide text-muted-foreground">{i.name}</p>
              <p className="truncate text-sm font-semibold sm:text-base">{fmt(i.price)}</p>
              {i.change !== null && (
                <p className={cn("truncate text-[11px] font-medium sm:text-xs", color)}>
                  {up ? "▲" : down ? "▼" : ""} {fmt(Math.abs(i.change))}
                  {i.pct !== null && ` (${up ? "+" : down ? "−" : ""}${Math.abs(i.pct).toFixed(2)}%)`}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
