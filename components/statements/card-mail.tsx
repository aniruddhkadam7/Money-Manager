"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2, Mail, RefreshCw, TriangleAlert, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { authFetch } from "@/lib/cloud/client";
import { appStorage } from "@/lib/cloud/sync";
import { formatDisplayDate } from "@/lib/domain/dates";
import { isGmailImport, type CardAlert, type CardAvailable, type UnreadAlert } from "@/lib/card-mail/parse";
import { CARD_ALERT_NOTE, NO_DIGITS, alertsCsv, cardAccount, gmailImportName } from "@/lib/card-mail/record";
import { useFinance } from "../finance-provider";
import { recordAvailable } from "@/lib/card-mail/available";
import { useStatements } from "./statements-provider";
import { useToast } from "../toast";
import { AccountLogo } from "../account-logo";
import { needsDecision } from "@/lib/statements/pipeline";

/** Which credit card account each card's last four digits belong to, as you chose. Synced. */
const CARDS_KEY = "money-manager:v1:card-mail-cards";

/** How far back to read when a card has no statement imported yet. */
const NO_STATEMENT_DAYS = 40;
const DAY_MS = 86_400_000;

const readLocal = (key: string) => {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
};
const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = readLocal(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

type Connection = "unknown" | "not_configured" | "not_connected" | "connected" | "signed_out";

interface CardMailState {
  connection: Connection;
  running: boolean;
  /** What the last check found. */
  last?: { at: string; found: number; unread: UnreadAlert[]; unmatchedCards: string[] };
  error?: string;
}

let state: CardMailState = { connection: "unknown", running: false };
const listeners = new Set<() => void>();
const setState = (next: Partial<CardMailState>) => {
  state = { ...state, ...next };
  for (const l of listeners) l();
};
const useCardMail = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );

async function loadConnection(): Promise<Connection> {
  try {
    const res = await authFetch("/api/gmail/card-alerts");
    if (res.status === 401) return "signed_out";
    if (!res.ok) return "unknown";
    const body = (await res.json()) as { configured: boolean; connected: boolean };
    return !body.configured ? "not_configured" : body.connected ? "connected" : "not_connected";
  } catch {
    return "unknown";
  }
}

type Finance = ReturnType<typeof useFinance>;
type Statements = ReturnType<typeof useStatements>;

/**
 * Reads your card alert emails since your card's last statement and puts every spend not yet in one of your Gmail
 * imports into a new import, one per card, exactly like an uploaded statement: the review shows what needs your
 * decision, and what's already in your entries is linked there instead of added twice. Nothing is added until you tap
 * Import. With nothing new, the Gmail import still waiting for you is opened. Returns the imports to open.
 */
async function checkMail(f: Finance, statements: Statements): Promise<string[]> {
  if (state.running) return [];
  setState({ running: true, error: undefined });
  const made: string[] = [];
  try {
    const book = f.getBook();
    const cards = readJson<Record<string, string>>(CARDS_KEY, {});
    const creditIds = new Set(book.accounts.filter((a) => a.type === "credit_card").map((a) => a.id));
    const gmailImports = statements.imports.filter((i) => isGmailImport(i.filename) && i.status !== "FAILED");

    // Each card's last statement: spends after it are what the review shows; the statement has the rest.
    const lastEnd = new Map<string, string>();
    for (const i of statements.imports) {
      if (!creditIds.has(i.accountId) || isGmailImport(i.filename) || i.status === "FAILED" || !i.periodEnd) continue;
      if (i.periodEnd > (lastEnd.get(i.accountId) ?? "")) lastEnd.set(i.accountId, i.periodEnd);
    }
    // Read back far enough for every card: to its last statement (a couple of days more, for late alerts), or 40 days.
    const since = (end: string | undefined) => (end ? Math.ceil((Date.now() - Date.parse(`${end}T00:00:00Z`)) / DAY_MS) + 2 : NO_STATEMENT_DAYS);
    const days = Math.min(120, Math.max(3, ...[...creditIds].map((id) => since(lastEnd.get(id)))));

    const res = await authFetch("/api/gmail/card-alerts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ days }),
    });
    const body = (await res.json().catch(() => ({}))) as { alerts?: CardAlert[]; unread?: UnreadAlert[]; available?: CardAvailable[]; error?: string; message?: string };
    if (!res.ok || !body.alerts) {
      if (body.error === "reconnect") setState({ connection: "not_connected" });
      setState({ error: body.message ?? "Couldn't read your mail." });
      return [];
    }
    recordAvailable(body.available ?? [], book, cards);

    // Lines already in a Gmail import (waiting or imported), counted, so two identical spends on one day stay two.
    const key = (accountId: string, date: string, amountMinor: number, text: string) => `${accountId}|${date}|${amountMinor}|${text.replace(/\s+/g, " ").trim()}`;
    const seen = new Map<string, number>();
    for (const i of gmailImports) for (const r of statements.rowsOf(i.id)) {
      const k = key(r.accountId, r.transactionDate, r.amountMinor, r.rawDescription);
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    const byCard = new Map<string, CardAlert[]>();
    const unmatched = new Set<string>();
    for (const a of body.alerts) {
      const accountId = cardAccount(book, cards, a.cardLast4);
      if (!accountId) {
        unmatched.add(a.cardLast4 ?? NO_DIGITS);
        continue;
      }
      const end = lastEnd.get(accountId);
      if (end && a.date <= end) continue; // the card's statement already has it
      const k = key(accountId, a.date, a.amountMinor, a.narration);
      const n = seen.get(k) ?? 0;
      if (n > 0) {
        seen.set(k, n - 1);
        continue;
      }
      byCard.set(accountId, [...(byCard.get(accountId) ?? []), a]);
    }

    let failed: string | undefined;
    let found = 0;
    for (const [accountId, alerts] of byCard) {
      const file = new File([alertsCsv(alerts)], gmailImportName(new Date(), alerts[0].cardLast4), { type: "text/csv" });
      const up = await statements.upload({ file, accountId, useAi: statements.aiReady === true, onProgress: () => undefined });
      if (!up.ok) {
        failed ??= up.message;
        continue;
      }
      // Alerts carry no balance, so there are no totals to prove; the month's statement checks them.
      statements.setReconciliationOverride(up.importId, true);
      made.push(up.importId);
      found += alerts.length;
    }
    // Nothing new: open the Gmail import still waiting for your review, if there is one.
    if (!made.length && !failed) {
      const waiting = gmailImports.filter((i) => i.status !== "IMPORTED").sort((x, y) => y.uploadedAt.localeCompare(x.uploadedAt))[0];
      if (waiting) made.push(waiting.id);
    }
    appStorage.setItem(CHECKED_KEY, JSON.stringify(new Date().toISOString()));
    setState({
      connection: "connected",
      error: failed ? `Couldn't make the import: ${failed}` : undefined,
      last: { at: new Date().toISOString(), found, unread: body.unread ?? [], unmatchedCards: [...unmatched] },
    });
  } catch {
    setState({ error: "Couldn't reach the server to read your mail." });
  } finally {
    setState({ running: false });
  }
  return made;
}

/** Your card alert emails are checked by themselves once an hour (when the app is open and an hour has passed). */
const AUTO_EVERY_MS = 60 * 60_000;
/** When the mail was last checked (ISO time), so an hour is counted across reloads and devices. Synced. */
const CHECKED_KEY = "money-manager:v1:card-mail-checked";
const lastChecked = () => Date.parse(readJson<string>(CHECKED_KEY, "")) || 0;
/** A check that didn't get through (offline, Google busy) waits this long before trying again. */
const RETRY_MS = 15 * 60_000;
let lastAttempt = 0;

/**
 * Checks your card alert emails by itself, once an hour while the app is open: new spends wait in a Gmail import for
 * your review (nothing is added until you tap Import there), and each card's available limit is brought up to date.
 * Renders nothing.
 */
export function CardMailAutoCheck() {
  const f = useFinance();
  const statements = useStatements();
  const ready = f.status === "ready" && statements.status === "ready";
  const live = useRef({ f, statements });
  live.current = { f, statements };
  useEffect(() => {
    if (!ready) return;
    const run = async () => {
      if (document.hidden || state.running || Date.now() - lastChecked() < AUTO_EVERY_MS || Date.now() - lastAttempt < RETRY_MS) return;
      lastAttempt = Date.now();
      if (state.connection === "unknown") setState({ connection: await loadConnection() });
      if (state.connection !== "connected" || !live.current.f.book.accounts.some((a) => a.type === "credit_card")) return;
      await checkMail(live.current.f, live.current.statements);
    };
    void run();
    // Looked at every few minutes, so a laptop that slept still checks soon after the hour is up.
    const timer = window.setInterval(run, 5 * 60_000);
    const onShow = () => !document.hidden && void run();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [ready]);
  return null;
}

/**
 * On the Import page: Check now reads your Kotak card alert emails and opens the new spends for review, the same
 * page an uploaded statement opens. You choose what each one was and tap Import; only then are they added.
 */
export function CardMailPanel() {
  const f = useFinance();
  const statements = useStatements();
  const s = useCardMail();
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const [cards, setCards] = useState<Record<string, string>>(() => readJson(CARDS_KEY, {}));
  const [undoing, setUndoing] = useState(false);
  const creditCards = f.book.accounts.filter((a) => a.type === "credit_card");
  // Entries an earlier version added straight from the emails, without a review.
  const unreviewed = f.book.events.filter((e) => e.note?.startsWith(CARD_ALERT_NOTE));

  useEffect(() => {
    if (state.connection === "unknown") void loadConnection().then((c) => setState({ connection: c }));
  }, []);

  const checkNow = async () => {
    const made = await checkMail(f, statements);
    // Say so when the mail had nothing new, so a check that found nothing doesn't look like it did nothing.
    const nothingNew = !state.error && state.last?.found === 0;
    if (nothingNew) toast.show({ message: made.length ? "No new card spends · opening the ones waiting" : "No new card spends" });
    if (made.length) router.push(`${pathname}?import=${made[0]}`);
  };

  const chooseCard = (last4: string, accountId: string) => {
    const next = { ...cards, [last4]: accountId };
    setCards(next);
    appStorage.setItem(CARDS_KEY, JSON.stringify(next));
  };

  /** Takes the unreviewed entries out and forgets the emails, so the check right after brings them back for review. */
  const undoUnreviewed = async () => {
    setUndoing(true);
    try {
      let removed = 0;
      for (const e of unreviewed) if (f.deleteEvent(e.id).ok) removed++;
      if (removed === unreviewed.length) await checkNow(); else setState({ error: `Took out ${removed} of ${unreviewed.length}; the rest couldn't be removed.` });
    } finally {
      setUndoing(false);
    }
  };

  if (s.connection === "signed_out") return null;
  const last = s.last;
  // The card these alerts are for, for its logo and name (the one you chose, else your only card).
  const card = creditCards.find((a) => Object.values(cards).includes(a.id)) ?? creditCards[0];
  // Gmail imports still waiting for your review (made by Check now or the hourly check).
  const waiting = statements.imports
    .filter((i) => isGmailImport(i.filename) && i.status !== "IMPORTED" && i.status !== "FAILED")
    .sort((x, y) => y.uploadedAt.localeCompare(x.uploadedAt));
  const waitingLines = waiting.reduce((t, i) => t + statements.rowsOf(i.id).filter(needsDecision).length, 0);
  const checkedAt = lastChecked();

  return (
    <Card className="grid min-w-0 gap-3 p-3 sm:p-5" data-testid="card-mail">
      <div className="flex items-center gap-3">
        {card ? <AccountLogo account={card} /> : <Mail className="size-5 shrink-0 text-primary" />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold sm:text-base">{card?.name ?? "Credit card"} · Gmail</h2>
          <p className="truncate text-xs text-muted-foreground">
            {s.running
              ? "Checking…"
              : checkedAt
                ? `Checked ${new Date(checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} · ${s.last?.found === 0 && !waitingLines ? "nothing new" : "every hour"}`
                : "Checks every hour"}
          </p>
        </div>
        {waitingLines > 0 && (
          <Button size="sm" onClick={() => router.push(`${pathname}?import=${waiting[0].id}`)}>
            Review {waitingLines}
          </Button>
        )}
        {s.connection === "connected" && (
          <Button variant="outline" size="sm" disabled={s.running || undoing} onClick={() => void checkNow()} aria-label="Check now" title="Check now">
            {s.running ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            <span className="max-sm:hidden">Check now</span>
          </Button>
        )}
      </div>

      {(s.connection === "not_configured" || s.connection === "not_connected") && (
        <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
          Gmail not linked. Run <code>npm run gmail:connect</code> on the server.
        </p>
      )}

      {creditCards.length === 0 && s.connection === "connected" && (
        <p className="text-xs text-amber-700">Add your credit card on the Money page first.</p>
      )}

      {unreviewed.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50/60 p-2.5 text-xs dark:bg-amber-500/10">
          <span className="min-w-0 flex-1">
            {unreviewed.length} added earlier without review.
          </span>
          <Button size="sm" variant="outline" disabled={undoing || s.running} onClick={() => void undoUnreviewed()}>
            {undoing ? <Loader2 className="size-4 animate-spin" /> : <Undo2 className="size-4" />} Take out and review
          </Button>
        </div>
      )}

      {s.error && (
        <p className="flex items-start gap-2 text-xs text-destructive" role="alert">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> {s.error}
        </p>
      )}

      {last?.unmatchedCards.map((last4) => (
        <div key={last4} className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50/60 p-2.5 text-xs dark:bg-amber-500/10">
          <span>{last4 === NO_DIGITS ? "Alerts without a card number" : `Card ending ${last4}`} is which of your cards?</span>
          <select
            value={cards[last4] ?? ""}
            onChange={(e) => e.target.value && chooseCard(last4, e.target.value)}
            className="h-8 rounded-md border bg-card px-2 text-xs"
            aria-label={`Account for card ending ${last4}`}
          >
            <option value="">Choose…</option>
            {creditCards.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <span className="text-muted-foreground">then Check now.</span>
        </div>
      ))}

      {last && last.unread.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {last.unread.length} {last.unread.length === 1 ? "email" : "emails"} couldn't be read
          </summary>
          <ul className="mt-2 grid gap-2">
            {last.unread.map((u) => (
              <li key={u.ref} className="rounded-md bg-muted/60 p-2">
                <div className="font-medium">{u.subject || "(no subject)"}</div>
                <div className="text-muted-foreground">
                  {formatDisplayDate(u.date)} · {u.reason}
                </div>
                <div className="mt-1 break-words text-muted-foreground">{u.snippet}</div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
