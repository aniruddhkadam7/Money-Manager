import type { KotakTrade } from "./kotak-neo";

/**
 * Every trade Kotak Neo reported, kept so none is lost: Kotak only ever lists the day's own trades, so each day's
 * are saved here (by the app while it's open, and by the server after the market closes even when it isn't) and
 * then added to your entries by themselves. Synced (a `kv` row like the rest of the app's data).
 */
export const INBOX_KEY = "money-manager:v1:kotak-trade-inbox";
/** Kotak references already added to your entries once: if you delete one, it isn't added again. */
export const IMPORTED_KEY = "money-manager:v1:kotak-imported";
/** How long trades are kept in the inbox (they're in your entries long before that). */
const KEEP_DAYS = 120;

export interface KotakInbox {
  trades: KotakTrade[];
  at: string;
}

const isTrade = (t: unknown): t is KotakTrade => {
  const x = t as KotakTrade;
  return (
    !!x &&
    typeof x.ref === "string" &&
    typeof x.symbol === "string" &&
    (x.side === "buy" || x.side === "sell") &&
    Number.isInteger(x.quantity) &&
    x.quantity > 0 &&
    Number.isInteger(x.priceMinor) &&
    /^\d{4}-\d{2}-\d{2}$/.test(String(x.date))
  );
};

export function parseInbox(raw: string | null): KotakInbox {
  try {
    const p = raw ? JSON.parse(raw) : null;
    if (p && Array.isArray(p.trades)) return { trades: p.trades.filter(isTrade), at: typeof p.at === "string" ? p.at : "" };
  } catch {
    // Unreadable: start again.
  }
  return { trades: [], at: "" };
}

/** The inbox with `trades` added (each Kotak reference once), oldest first, dropping ones older than KEEP_DAYS. */
export function mergeInbox(inbox: KotakInbox, trades: KotakTrade[], today: string, at = new Date().toISOString()): KotakInbox {
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  const byRef = new Map(inbox.trades.map((t) => [t.ref, t]));
  for (const t of trades) if (isTrade(t)) byRef.set(t.ref, t);
  const kept = [...byRef.values()]
    .filter((t) => t.date >= cutoff)
    .sort((a, b) => (a.date + (a.time ?? "")).localeCompare(b.date + (b.time ?? "")) || a.ref.localeCompare(b.ref));
  return { trades: kept, at };
}

export function parseImported(raw: string | null): Set<string> {
  try {
    const p = raw ? JSON.parse(raw) : null;
    if (Array.isArray(p)) return new Set(p.filter((r): r is string => typeof r === "string"));
  } catch {
    // Unreadable: none yet.
  }
  return new Set();
}
