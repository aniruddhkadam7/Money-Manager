"use client";

import { useEffect, useState } from "react";
import type { LtpResponse } from "@/lib/stocks/yahoo";
import { authFetch } from "@/lib/cloud/client";
import { refreshTradingDay } from "@/lib/stocks/trading-day";
import { LIVE_EVERY_MS, loadPrices } from "@/lib/stocks/price-cache";

/** Yahoo's symbol for an Indian share: RELIANCE on NSE is RELIANCE.NS, on BSE RELIANCE.BO. */
export const yahooSymbol = (symbol: string, exchange: "NSE" | "BSE" = "NSE") => `${symbol.toUpperCase()}.${exchange === "BSE" ? "BO" : "NS"}`;

/**
 * Last traded prices for these stock symbols (in paise), refreshed every `everyMs` while the market trades and the
 * app is on screen. Not live to the second: once a minute is plenty, and it spares the server. After hours, at
 * weekends and on holidays the prices kept on this device from after the last close are shown, with no request.
 * Prices from Yahoo can lag the exchange by a little; the time of each is returned with it.
 */
export function useLtp(symbols: string[], everyMs = LIVE_EVERY_MS) {
  const key = [...new Set(symbols.map((s) => yahooSymbol(s)))].sort().join(",");
  const [state, setState] = useState<{ key: string; data: LtpResponse | null; error: boolean }>({ key: "", data: null, error: false });

  useEffect(() => {
    if (!key) return;
    let alive = true;
    // Once on opening (the last prices, to show values), then at `everyMs` only while the market is trading: not
    // after hours, at weekends or on exchange holidays, when prices don't move.
    const load = async (force = false) => {
      if (document.visibilityState !== "visible") return;
      const trading = await refreshTradingDay();
      if (!force && !trading) return;
      try {
        // From this device when still good (closed market, or under a minute old); else asked for as you (signed
        // in), so prices come from your Kotak Neo account.
        const data = await loadPrices(key.split(","), async (symbols) => {
          const res = await authFetch(`/api/stocks/ltp?symbols=${encodeURIComponent(symbols)}`);
          if (!res.ok) throw new Error(`Status ${res.status}`);
          return (await res.json()) as LtpResponse;
        });
        if (alive && data) setState({ key, data, error: false });
      } catch {
        if (alive) setState((s) => (s.key === key ? { ...s, error: true } : { key, data: null, error: true }));
      }
    };
    void load(true);
    const timer = setInterval(() => void load(), everyMs);
    const onShow = () => void load();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [key, everyMs]);

  const data = state.key === key ? state.data : null;
  /** A symbol's last price in paise, or null when it isn't known. */
  const ltp = (symbol: string): number | null => {
    const p = data?.prices[yahooSymbol(symbol)];
    return p ? Math.round(p.price * 100) : null;
  };
  /** A symbol's previous close in paise (for today's move), or null when it isn't known. */
  const prev = (symbol: string): number | null => {
    const p = data?.prices[yahooSymbol(symbol)];
    return p?.prevClose ? Math.round(p.prevClose * 100) : null;
  };
  return { ltp, prev, at: data?.fetchedAt ?? null, error: state.key === key && state.error };
}
