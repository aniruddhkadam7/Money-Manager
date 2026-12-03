"use client";

import { useMemo } from "react";
import { cardStatementBills, cardUsage, DEFAULT_CARD_LIMIT_MINOR, type CardUsage } from "@/lib/finance/card-bill-status";
import type { FinancialState } from "@/lib/finance/state";
import type { Account } from "@/lib/finance/types";
import { useKotakFunds } from "@/lib/brokers/kotak-store";
import { isBrokerAccount } from "@/lib/brokers/broker-account";
import { useMarketMarks } from "../investments/market-value";
import { anchorGaps, applyAnchorGaps, statementBalanceAt, statementClosing, type AnchorGap } from "@/lib/finance/statement-anchor";
import { useFinance } from "../finance-provider";
import { useStatements } from "./statements-provider";
import { availableNow, useBankAvailable, type BankAvailable } from "@/lib/card-mail/available";

/** An account's latest statement, and what the app says the account held on its last day. */
export interface StatementCheck {
  /** Last day the statement covers (`YYYY-MM-DD`). */
  date: string;
  closingMinor: number;
  /** What the app's entries say the statement should show that day (entries marked not in a statement left out). */
  appMinor: number;
  /** Bank and last four digits as the statement prints them. */
  bankHint?: string;
  accountMask?: string;
  /** Where the figure came from: a statement (default) or a Kotak Neo sync. */
  source?: "kotak";
}

/** Under a rupee apart counts as matching: statements round, and a paisa off isn't worth a warning. */
export const statementMatches = (c: StatementCheck) => Math.abs(c.appMinor - c.closingMinor) < 100;

/** When the bank made the file, from names like "2026-12-01-08-48-57-Account_…" (Kotak's); "" when it doesn't say. */
export function madeAt(filename?: string): string {
  const m = filename?.match(/(20\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : "";
}

type Ordered = { periodEnd?: string | null; uploadedAt?: string; filename?: string };

/**
 * Statements in the order they count, so the last one for an account and day is the one whose closing balance is
 * used. By the day they end; for two ending the same day (one downloaded in the morning, one in the evening), the
 * later snapshot, whatever order they were uploaded in: first the one with more transactions on that day (a later
 * download has everything the earlier one had, and more), then the time the bank made the file, then upload time.
 */
export function inOrder<T extends Ordered>(imports: T[], endDayRows: (i: T) => number = () => 0): T[] {
  const key = new Map(imports.map((i) => [i, { n: endDayRows(i), made: madeAt(i.filename) }]));
  return [...imports].sort((a, b) => {
    const ka = key.get(a)!;
    const kb = key.get(b)!;
    return (
      (a.periodEnd ?? "").localeCompare(b.periodEnd ?? "") ||
      ka.n - kb.n ||
      (ka.made && kb.made ? ka.made.localeCompare(kb.made) : 0) ||
      (a.uploadedAt ?? "").localeCompare(b.uploadedAt ?? "")
    );
  });
}

/**
 * Each account's latest statement with a closing balance. A difference between its closing balance and
 * the app's balance on that same day means an entry up to that date doesn't match the bank.
 */
export function useStatementChecks(): Map<string, StatementCheck> {
  const { book, ledger } = useFinance();
  const { imports, rowsOf } = useStatements();
  // How many of a statement's transactions fall on its last day (a later download that day has more).
  const endDayRows = (i: { id: string; periodEnd?: string | null }) => rowsOf(i.id).filter((r) => r.transactionDate === i.periodEnd).length;
  const kotak = useKotakFunds();
  return useMemo(() => {
    const out = new Map<string, StatementCheck>();
    // A Kotak Neo sync counts like a statement for the account it's shown as: the latest day synced.
    if (kotak && book.accounts.some((a) => a.id === kotak.accountId)) {
      const last = Object.keys(kotak.byDate).sort().at(-1);
      if (last) out.set(kotak.accountId, { date: last, closingMinor: kotak.byDate[last], appMinor: 0, source: "kotak" });
    }
    for (const i of inOrder(imports, endDayRows)) {
      const account = book.accounts.find((a) => a.id === i.accountId);
      const closing = statementClosing(i, account?.type);
      // The trading account's balance is the broker's, never a bank statement's.
      if (i.status === "FAILED" || closing == null || !i.periodEnd || (account && isBrokerAccount(account))) continue;
      const prev = out.get(i.accountId);
      if (!prev || i.periodEnd >= prev.date) {
        out.set(i.accountId, { date: i.periodEnd, closingMinor: closing, appMinor: 0, bankHint: i.bankHint, accountMask: i.accountMask });
      }
    }
    for (const [accountId, check] of out) {
      check.appMinor = statementBalanceAt(book, ledger, accountId, check.date);
    }
    return out;
  }, [imports, book, ledger, kotak, rowsOf]);
}

/**
 * For every bank statement imported, the gap between its closing balance and the app's entries on its last day.
 * Every statement counts, not only the latest, so an earlier day goes by the statement nearest it (see gapAt).
 */
export function useStatementGaps(): AnchorGap[] {
  const { book, ledger, today } = useFinance();
  const { imports, rowsOf } = useStatements();
  // How many of a statement's transactions fall on its last day (a later download that day has more).
  const endDayRows = (i: { id: string; periodEnd?: string | null }) => rowsOf(i.id).filter((r) => r.transactionDate === i.periodEnd).length;
  const kotak = useKotakFunds();
  // Shares at their market value, on the same footing (see MarketValueProvider).
  const marks = useMarketMarks();
  return useMemo(() => {
    // One per account and day (a statement imported twice counts once).
    const anchors = new Map<string, { accountId: string; date: string; closingMinor: number }>();
    // Later ones replace earlier ones for the same day (see inOrder).
    for (const i of inOrder(imports, endDayRows)) {
      const closing = statementClosing(i, book.accounts.find((a) => a.id === i.accountId)?.type);
      const account = book.accounts.find((a) => a.id === i.accountId);
      if (i.status === "FAILED" || closing == null || !i.periodEnd || !i.accountId || (account && isBrokerAccount(account))) continue;
      anchors.set(`${i.accountId}|${i.periodEnd}`, { accountId: i.accountId, date: i.periodEnd, closingMinor: closing });
    }
    if (kotak && book.accounts.some((a) => a.id === kotak.accountId)) {
      for (const [date, closingMinor] of Object.entries(kotak.byDate)) anchors.set(`${kotak.accountId}|${date}`, { accountId: kotak.accountId, date, closingMinor });
      // The trading account holds what Kotak last said, until the next sync says otherwise: nothing recorded since
      // is added on top (money moves there only through Kotak, so its figure is the whole truth).
      const last = Object.keys(kotak.byDate).sort().at(-1);
      if (last && last < today) anchors.set(`${kotak.accountId}|${today}`, { accountId: kotak.accountId, date: today, closingMinor: kotak.byDate[last] });
    }
    return [...anchorGaps(book, ledger, [...anchors.values()], true), ...marks];
  }, [imports, book, ledger, kotak, marks, today, rowsOf]);
}

/**
 * Today's state with bank balances taken from the latest statements (closing balance plus what's recorded
 * since). Every page showing a balance or a total uses this, so Home and Money always agree.
 */
export function useBalances(): { state: FinancialState; gaps: AnchorGap[] } {
  const { state } = useFinance();
  const gaps = useStatementGaps();
  return useMemo(() => ({ state: applyAnchorGaps(state, gaps), gaps }), [state, gaps]);
}

/**
 * A card's place against its limit, from its statements: `availableMinor` is what's left to spend. When the bank's
 * alert emails have said it ("available credit limit"), that's the figure, as of `bank.at` (with anything you've
 * recorded since); otherwise the limit, ₹60,000 unless set, less the unpaid bill and what's been spent since.
 */
export function useCardUsage(): (account: Account, balanceMinor: number) => CardUsage & { limitMinor: number; availableMinor: number; bank?: BankAvailable } {
  const { book, ledger } = useFinance();
  const { imports } = useStatements();
  const fromBank = useBankAvailable();
  return useMemo(
    () => (account: Account, balanceMinor: number) => {
      const usage = cardUsage(book, account.id, cardStatementBills(imports, account.id), balanceMinor);
      const limitMinor = account.creditLimitMinor ?? DEFAULT_CARD_LIMIT_MINOR;
      const bank = fromBank[account.id];
      if (bank) return { ...usage, limitMinor, availableMinor: availableNow(bank, book, ledger, account.id), bank };
      return { ...usage, limitMinor, availableMinor: limitMinor - usage.usedMinor };
    },
    [book, ledger, imports, fromBank],
  );
}

/**
 * Each account's last four digits, from its latest statement that prints them ("••2018"), to tell apart two accounts
 * at the same bank. Alert-email imports carry none.
 */
export function useAccountMasks(): Map<string, string> {
  const { imports } = useStatements();
  return useMemo(() => {
    const latest = new Map<string, { mask: string; at: string }>();
    for (const i of imports) {
      if (i.status === "FAILED" || !i.accountMask) continue;
      const at = i.periodEnd ?? i.uploadedAt;
      const prev = latest.get(i.accountId);
      if (!prev || at >= prev.at) latest.set(i.accountId, { mask: i.accountMask, at });
    }
    return new Map([...latest].map(([id, v]) => [id, v.mask]));
  }, [imports]);
}
