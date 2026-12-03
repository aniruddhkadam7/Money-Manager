import { useSyncExternalStore } from "react";
import { appStorage } from "@/lib/cloud/sync";
import type { Book, Ledger } from "@/lib/finance/types";
import { cashEffects } from "@/lib/statements/match";
import type { CardAvailable } from "./parse";
import { cardAccount } from "./record";

/** The bank's newest "available credit limit" for each card account, from its alert emails. Synced. */
export const AVAILABLE_KEY = "money-manager:v1:card-available";

export interface BankAvailable {
  availableMinor: number;
  /** When the bank said it (the email's time, ISO). */
  at: string;
}

export type AvailableByCard = Record<string, BankAvailable>;

/** India's calendar day of an ISO time. */
const indiaDay = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3600_000).toISOString().slice(0, 10);

/** `known` with the newest figure from `found` for each card (an older email never replaces a newer one). */
export function mergeAvailable(known: AvailableByCard, found: CardAvailable[], book: Book, cards: Record<string, string>): AvailableByCard {
  const next = { ...known };
  for (const f of found) {
    const accountId = cardAccount(book, cards, f.cardLast4);
    if (!accountId) continue;
    if (!next[accountId] || next[accountId].at < f.at) next[accountId] = { availableMinor: f.availableMinor, at: f.at };
  }
  return next;
}

/**
 * What's left to spend now: the bank's figure, less what you've recorded on the card after the day it said so (a
 * spend you typed in) and plus what came back to it (a bill payment). Spends with their own alert are already in it.
 */
export function availableNow(bank: BankAvailable, book: Book, ledger: Ledger, cardId: string): number {
  const day = indiaDay(bank.at);
  const effects = cashEffects(ledger);
  let change = 0;
  for (const e of book.events) if (e.date > day) change += effects.get(e.id)?.get(cardId) ?? 0;
  return bank.availableMinor + change;
}

/* ---------- In the browser ---------- */

const EMPTY: AvailableByCard = {};
const listeners = new Set<() => void>();
let cached: { raw: string | null; value: AvailableByCard } | null = null;

function read(): AvailableByCard {
  const raw = typeof window === "undefined" ? null : window.localStorage.getItem(AVAILABLE_KEY);
  if (cached?.raw === raw) return cached.value;
  let value: AvailableByCard = EMPTY;
  try {
    const p = raw ? JSON.parse(raw) : null;
    if (p && typeof p === "object") {
      value = Object.fromEntries(
        Object.entries(p as Record<string, BankAvailable>).filter(([, v]) => v && Number.isInteger(v.availableMinor) && typeof v.at === "string"),
      );
    }
  } catch {
    // Unreadable: as if none yet.
  }
  cached = { raw, value };
  return value;
}

export function recordAvailable(found: CardAvailable[], book: Book, cards: Record<string, string>) {
  if (!found.length) return;
  const before = read();
  const next = mergeAvailable(before, found, book, cards);
  if (JSON.stringify(next) === JSON.stringify(before)) return;
  appStorage.setItem(AVAILABLE_KEY, JSON.stringify(next));
  for (const l of listeners) l();
}

export function useBankAvailable(): AvailableByCard {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      const onStorage = () => l();
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(l);
        window.removeEventListener("storage", onStorage);
      };
    },
    read,
    () => EMPTY,
  );
}

/** "1 Dec, 6:44 pm": when the bank's figure is from, shown beside it. */
export const bankAsOf = (at: string) =>
  new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
