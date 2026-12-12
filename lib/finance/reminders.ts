import { daysBetween } from "@/lib/domain/dates";
import { isStopped, nextDue, type BillsData, type Repeat } from "./bills";
import { cardDueDates, cardStatementBills, type CardDue, type CardStatementSource } from "./card-bill-status";
import type { RecurringCharge } from "./recurring";
import type { Book } from "./types";

export interface Reminder {
  /** Stable for one bill and date, so a notification is sent once per stage, not on every visit. */
  id: string;
  kind: "card" | "subscription" | "custom" | "emi" | "debt";
  title: string;
  dueDate: string;
  /** Whole days from today to the due date; negative once it has passed. */
  days: number;
  /** What's left to pay (a card's unpaid bill) or what it usually costs (a subscription, or a bill you added); 0 when unknown. */
  amountMinor: number;
  accountId?: string;
  /** Lowest payment that avoids a late fee, when the statement printed one. */
  minimumMinor?: number;
  /** A card's bill: the statement it is from (payments to the card after this date count towards it). */
  statementDate?: string;
  /** Which thing this is, for moving its date: `card:<id>`, `sub:<key>`, `emi:<loan id>`, or a custom bill's id. */
  baseKey: string;
  /** The date as found or added, before any move by the user. */
  originalDate: string;
  /** Set when the user moved this date. */
  moved?: boolean;
  /** A subscription's service logo slug and category, for its picture. */
  brand?: string;
  categoryId?: string;
  /** A subscription's last charge. */
  lastDate?: string;
  /** A subscription's entries, to list exactly those. */
  eventIds?: string[];
  /** A subscription you said is on autopay. */
  autopay?: boolean;
  /** For a bill you added. */
  billId?: string;
  /** Money owed to a person: who. */
  personId?: string;
  /** What's due: an instalment, or everything (a "pay back by" date). */
  debtDue?: "instalment" | "all";
  repeat?: Repeat;
  /** The day of the month a repeating bill is meant for (see Bill.day). */
  day?: number;
}

/** How far ahead each kind shows up on Home. Cards matter sooner: a missed bill costs interest. */
export const CARD_WINDOW_DAYS = 7;
export const SUBSCRIPTION_WINDOW_DAYS = 3;
export const CUSTOM_WINDOW_DAYS = 7;
/** A card bill overdue longer than this is old news, not a reminder. */
const OVERDUE_LIMIT_DAYS = 30;

/** A loan's next EMI (from its schedule, see lib/finance/loan.ts). */
export interface EmiDue {
  accountId: string;
  name: string;
  /** Which EMI it is, so moving one EMI's date doesn't move the next. */
  n: number;
  dueDate: string;
  amountMinor: number;
}

/** Money owed to a person that falls due: the next instalment, or the "pay back by" date. */
export interface DebtDue {
  personId: string;
  name: string;
  dueDate: string;
  amountMinor: number;
  what: "instalment" | "all";
}

export interface BillOptions {
  /** Bills you added, and dates you moved. */
  data?: BillsData;
  /** Loans' next EMIs. */
  emis?: EmiDue[];
  /** Money owed to people, falling due. */
  debts?: DebtDue[];
  /** List everything tracked, however far off, for managing dates; Home only shows what's near. */
  all?: boolean;
}

/**
 * The bills coming up (or just missed), soonest first: unpaid card bills, subscriptions about to renew and the
 * bills you added. A moved date replaces the found one while the found one is unchanged.
 */
export function upcomingBills(
  book: Book,
  imports: CardStatementSource[],
  subscriptions: RecurringCharge[],
  today: string,
  { data = { bills: [], overrides: {} }, all = false, emis = [], debts = [] }: BillOptions = {},
): Reminder[] {
  const out: Reminder[] = [];
  const dateOf = (baseKey: string, found: string) => {
    const o = data.overrides[baseKey];
    return o && o.from === found ? { date: o.to, moved: true } : { date: found, moved: false };
  };

  for (const account of book.accounts) {
    if (account.type !== "credit_card") continue;
    const due: CardDue | undefined = cardDueDates(book, account.id, cardStatementBills(imports, account.id)).find((d) => d.latest);
    if (!due || due.remainingMinor <= 0) continue;
    const baseKey = `card:${account.id}`;
    if (data.paid?.[baseKey] === due.dueDate) continue; // you said this bill is paid
    const { date, moved } = dateOf(baseKey, due.dueDate);
    const days = daysBetween(today, date);
    if (!all && (days > CARD_WINDOW_DAYS || days < -OVERDUE_LIMIT_DAYS)) continue;
    out.push({
      id: `${baseKey}:${date}`,
      kind: "card",
      title: `${account.name} bill`,
      dueDate: date,
      days,
      amountMinor: due.remainingMinor,
      accountId: account.id,
      minimumMinor: due.minimumDueMinor,
      statementDate: due.statementDate,
      baseKey,
      originalDate: due.dueDate,
      moved,
    });
  }

  // Loans: the next EMI, a week ahead like a card's bill, and on until it's paid (a missed EMI costs a penalty).
  for (const emi of emis) {
    const baseKey = `emi:${emi.accountId}`;
    const { date, moved } = dateOf(baseKey, emi.dueDate);
    const days = daysBetween(today, date);
    if (!all && (days > CARD_WINDOW_DAYS || days < -OVERDUE_LIMIT_DAYS)) continue;
    out.push({
      id: `${baseKey}:${emi.n}:${date}`,
      kind: "emi",
      title: `${emi.name} EMI`,
      dueDate: date,
      days,
      amountMinor: emi.amountMinor,
      accountId: emi.accountId,
      baseKey,
      originalDate: emi.dueDate,
      moved,
      repeat: "monthly",
    });
  }

  // Money owed to people: a week ahead, and on until paid, like a bill you added.
  for (const d of debts) {
    const baseKey = `debt:${d.personId}`;
    const { date, moved } = dateOf(baseKey, d.dueDate);
    const days = daysBetween(today, date);
    if (!all && days > CUSTOM_WINDOW_DAYS) continue;
    out.push({
      id: `${baseKey}:${d.what}:${date}`,
      kind: "debt",
      title: d.name,
      dueDate: date,
      days,
      amountMinor: d.amountMinor,
      baseKey,
      originalDate: d.dueDate,
      moved,
      personId: d.personId,
      debtDue: d.what,
    });
  }

  // A bill you added for the same service replaces the detected subscription, so it isn't listed twice.
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const ownNames = data.bills.map((b) => squash(b.name)).filter((n) => n.length >= 3);
  const covered = (name: string) => {
    const n = squash(name);
    return n.length >= 3 && ownNames.some((o) => o === n || o.includes(n) || n.includes(o));
  };

  for (const s of subscriptions) {
    const baseKey = `sub:${s.key}`;
    if (isStopped(data.stopped, baseKey, s.lastDate)) continue; // not active: a one-off, or cancelled (until it charges again)
    if (covered(s.name) || s.billId) continue; // tracked as that bill (its date set on a payment)
    const { date, moved } = dateOf(baseKey, s.nextDate);
    const days = daysBetween(today, date);
    if (!all && (days < 0 || days > SUBSCRIPTION_WINDOW_DAYS)) continue;
    out.push({ id: `${baseKey}:${date}`, kind: "subscription", title: s.name, dueDate: date, days, amountMinor: s.amountMinor, baseKey, originalDate: s.nextDate, moved, brand: s.brand, categoryId: s.categoryId, lastDate: s.lastDate, autopay: !!data.autopay?.[baseKey], repeat: s.frequency, eventIds: s.eventIds });
  }

  for (const b of data.bills) {
    const days = daysBetween(today, b.dueDate);
    if (!all && days > CUSTOM_WINDOW_DAYS) continue; // a bill you added stays until it's marked paid, however overdue
    out.push({
      id: `bill:${b.id}:${b.dueDate}`,
      kind: "custom",
      title: b.name,
      dueDate: b.dueDate,
      days,
      amountMinor: b.amountMinor ?? 0,
      baseKey: b.id,
      originalDate: b.dueDate,
      billId: b.id,
      repeat: b.repeat,
      day: b.day,
    });
  }

  return out.sort((a, b) => a.days - b.days || b.amountMinor - a.amountMinor);
}

/**
 * How urgent a reminder is, for deciding when to send a notification: 0 not yet, 1 within three days,
 * 2 due today or tomorrow, 3 overdue. A notification goes out each time a bill reaches a higher stage.
 */
export function stageOf(days: number): 0 | 1 | 2 | 3 {
  if (days < 0) return 3;
  if (days <= 1) return 2;
  if (days <= 3) return 1;
  return 0;
}

/** "Due today", "Due tomorrow", "Due in 3 days", "2 days overdue". */
export function dueWording(days: number): string {
  if (days < -1) return `${-days} days overdue`;
  if (days === -1) return "1 day overdue";
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `Due in ${days} days`;
}

/**
 * Where bills fall on the calendar between two dates: each one on its due date, and on every date it repeats to
 * after that (rent on the 5th of every month). Card bills fall once, on their due date. Bills are listed in the
 * order given, so the soonest-due comes first.
 */
export function billDatesBetween(reminders: Reminder[], from: string, to: string): Map<string, Reminder[]> {
  const out = new Map<string, Reminder[]>();
  const add = (date: string, r: Reminder) => out.set(date, [...(out.get(date) ?? []), r]);
  for (const r of reminders) {
    const repeat = r.kind === "card" ? "none" : (r.repeat ?? "none");
    if (repeat === "none") {
      if (r.dueDate >= from && r.dueDate <= to) add(r.dueDate, r);
      continue;
    }
    for (let k = 0, date = r.dueDate; date <= to && k < 2000; date = nextDue(r.dueDate, repeat, ++k, r.day)) {
      if (date >= from) add(date, r);
    }
  }
  return out;
}
