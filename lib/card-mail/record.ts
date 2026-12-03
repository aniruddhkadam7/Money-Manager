import type { Book, FinancialEvent } from "@/lib/finance/types";
import { CARD_ALERT_NOTE, GMAIL_IMPORT_PREFIX, isGmailImport, type CardAlert } from "./parse";
export { CARD_ALERT_NOTE } from "./parse";

/** Shown in place of the last four digits when an email doesn't print them. */
export const NO_DIGITS = "????";

/**
 * The credit card account an alert belongs to: the one you chose for those last four digits, else the only credit
 * card you have, else the one whose name has those digits in it.
 */
export function cardAccount(book: Book, cards: Record<string, string>, last4: string | undefined): string | null {
  const credit = book.accounts.filter((a) => a.type === "credit_card");
  const chosen = cards[last4 ?? NO_DIGITS];
  if (chosen && credit.some((a) => a.id === chosen)) return chosen;
  if (credit.length === 1) return credit[0].id;
  if (last4) {
    const named = credit.filter((a) => a.name.includes(last4));
    if (named.length === 1) return named[0].id;
  }
  return null;
}

const csvCell = (s: string) => `"${s.replace(/"/g, '""')}"`;

/**
 * The spends as a small statement (Date, Narration, Withdrawal, Deposit), oldest first, for the same upload and review
 * a bank statement gets: each line read by the same rules, shown for you to choose what it was, added only on Import.
 */
export function alertsCsv(alerts: CardAlert[]): string {
  const lines = [...alerts]
    .sort((a, b) => (a.date + (a.time ?? "")).localeCompare(b.date + (b.time ?? "")))
    .map((a) => {
      const [y, m, d] = a.date.split("-");
      return [`${d}/${m}/${y}`, csvCell(a.narration), (a.amountMinor / 100).toFixed(2), ""].join(",");
    });
  return ["Date,Narration,Withdrawal,Deposit", ...lines].join("\n");
}

/** "Gmail card alerts 3 Dec 2026, 14:52.csv": marks the import as one from alert emails (see isGmailImport). */
export function gmailImportName(now: Date, cardLast4?: string): string {
  const when = now.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  return `${GMAIL_IMPORT_PREFIX}${cardLast4 && cardLast4 !== NO_DIGITS ? ` x${cardLast4}` : ""} ${when.replace(/[/:]/g, ".")}.csv`;
}

/**
 * An entry made from a card alert email: by a Gmail import (its only statement), or by an earlier version (its note).
 * The month's statement is the final word on these: it confirms, renames or replaces them.
 */
export function isAlertEntry(e: Pick<FinancialEvent, "note" | "sources">): boolean {
  if (e.note?.startsWith(CARD_ALERT_NOTE)) return true;
  const statements = (e.sources ?? []).filter((s) => s.kind === "statement");
  return statements.length > 0 && statements.every((s) => isGmailImport(s.filename));
}

/**
 * Entries from card alerts in a card statement's period that none of its lines confirms: the statement doesn't have
 * them (an amount that changed, a reversal, a misread alert). Shown to keep or remove. `linked` are the entries its
 * lines are (or may be) tied to; `kept` the ones you chose to keep.
 */
export function alertsNotOnStatement(
  book: Book,
  statement: { id: string; accountId: string; periodStart?: string; periodEnd?: string },
  linked: Set<string>,
  kept: Set<string>,
): FinancialEvent[] {
  const { periodStart, periodEnd } = statement;
  if (!periodStart || !periodEnd) return [];
  return book.events
    .filter(
      (e) =>
        "accountId" in e &&
        e.accountId === statement.accountId &&
        e.date >= periodStart &&
        e.date <= periodEnd &&
        isAlertEntry(e) &&
        !linked.has(e.id) &&
        !kept.has(e.id) &&
        !(e.sources ?? []).some((s) => s.kind === "statement" && s.importId === statement.id),
    )
    .sort((a, b) => a.date.localeCompare(b.date));
}
