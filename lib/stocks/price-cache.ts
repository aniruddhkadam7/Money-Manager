"use client";

import type { LtpResponse } from "./yahoo";
import { marketOpen } from "./market-hours";
import { closedToday, tradingNow } from "./trading-day";

/**
 * The last prices fetched, kept on this device, so pages don't ask the server again for prices that can't have
 * moved: after hours, at weekends and on exchange holidays, the prices from after the last close are reused until
 * the market next trades. While it trades, prices less than a minute old are reused (moving between pages).
 */
const KEY = "stock-prices:v1";
type Entry = LtpResponse["prices"][string] & { at: number };

/** While trading, how long a price is reused before asking again. */
export const LIVE_EVERY_MS = 60_000;

const IST = 5.5 * 3600_000;
/** The most recent weekday 3:45 pm India time at or before `now`: when the prices last stopped moving. */
export function lastClose(now = Date.now()): number {
  const ist = new Date(now + IST);
  const at = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 15, 45) - IST;
  let day = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
  for (let i = 0; i < 8; i++) {
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6 && at(day) <= now) return at(day);
    day = new Date(day.getTime() - 86_400_000);
  }
  return at(day);
}

const istDay = (t: number) => new Date(t + IST).toISOString().slice(0, 10);

/** Whether a price fetched at `at` is still good to show now, without asking again. */
export function stillFresh(at: number, now = Date.now()): boolean {
  if (tradingNow()) return now - at < LIVE_EVERY_MS - 2_000;
  if (!marketOpen(new Date(now))) return at >= lastClose(now);
  // Market hours on a holiday: nothing trades all day, so today's prices stand.
  if (closedToday()) return istDay(at) === istDay(now);
  // Market hours, not yet known whether today trades: only very recent prices.
  return now - at < LIVE_EVERY_MS - 2_000;
}

const read = (): Record<string, Entry> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Entry>;
  } catch {
    return {};
  }
};

/** These symbols' prices from this device, when every one of them is still fresh; otherwise null (ask the server). */
export function cachedPrices(symbols: string[]): LtpResponse | null {
  const all = read();
  const prices: LtpResponse["prices"] = {};
  let oldest = Infinity;
  for (const s of symbols) {
    const e = all[s];
    if (!e || !stillFresh(e.at)) return null;
    const { at, ...p } = e;
    prices[s] = p;
    oldest = Math.min(oldest, at);
  }
  return symbols.length ? { prices, fetchedAt: oldest } : null;
}

/** Keeps what the server answered, for the next page to reuse. */
export function savePrices(data: LtpResponse) {
  try {
    const all = read();
    for (const [s, p] of Object.entries(data.prices)) all[s] = { ...p, at: data.fetchedAt };
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or blocked: prices are just fetched again next time.
  }
}

/**
 * Prices for these Yahoo symbols: from this device when still fresh, else from the server (and kept). `fetcher`
 * makes the request; null when it fails.
 */
export async function loadPrices(symbols: string[], fetcher: (key: string) => Promise<LtpResponse | null>): Promise<LtpResponse | null> {
  const cached = cachedPrices(symbols);
  if (cached) return cached;
  const data = await fetcher(symbols.join(","));
  if (data) savePrices(data);
  return data;
}
