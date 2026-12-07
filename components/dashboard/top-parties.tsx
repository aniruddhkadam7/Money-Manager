"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { activityHref } from "@/lib/charts/links";
import { formatBps, formatExactINR, formatHeadlineINR } from "@/lib/charts/format";
import { formatDayMonth } from "@/lib/domain/dates";
import { firstActivityDate } from "@/lib/finance/series";
import { incomeSources } from "@/lib/finance/sources";
import type { AccountBalance, FinancialState, PersonSummary } from "@/lib/finance/state";
import { brandFor } from "@/lib/finance/brands";
import { CategoryIcon } from "../category-icon";
import { PartyLogo } from "../brand-logo";
import { PersonAvatar } from "../money/person-photo";
import { AccountLogo, useBankHints } from "../account-logo";
import { usePersonSheet } from "../money/person-sheet-provider";
import { ChartCard, EmptyChart, RangeTabs } from "../charts/primitives";
import { cn } from "@/lib/utils";
import { useFinance } from "../finance-provider";
import { useCardPeriod } from "./period";

const MAX_ROWS = 4;
const AVATAR_COLORS = ["#6366f1", "#0ea5e9", "#14b8a6", "#f59e0b", "#ec4899", "#8b5cf6"];

function colorFor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function Avatar({ name }: { name: string }) {
  const color = colorFor(name);
  return (
    <span
      aria-hidden
      className="grid size-9 shrink-0 place-items-center rounded-full text-sm font-semibold"
      style={{ backgroundColor: `${color}1f`, color }}
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function Bar({ ratio, color }: { ratio: number; color: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
      <div
        className="h-full rounded-full transition-[width] duration-700 ease-out"
        style={{ width: shown ? `${Math.max(ratio * 100, 3)}%` : "0%", backgroundColor: color }}
      />
    </div>
  );
}

function Row({
  lead,
  title,
  caption,
  amount,
  ratio,
  color,
  href,
  onOpen,
}: {
  lead: ReactNode;
  title: string;
  caption: string;
  amount: string;
  ratio: number;
  color: string;
  href?: string;
  /** Instead of a link: what tapping does (a person's profile). */
  onOpen?: () => void;
}) {
  const cls = "flex w-full min-w-0 items-center gap-3 rounded-xl px-1.5 py-1.5 text-left outline-none hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:ring-2 focus-visible:ring-ring";
  const inner = (
    <>
        {lead}
        <div className="min-w-0 flex-1">
          {/* Phones (two cards side by side): the name on one line, cut short if need be, and the amount under it. */}
          <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
            {/* Bank text can hold long unbroken codes ("HSBC01100"): let them wrap anywhere rather than push out of the card. */}
            <span className="min-w-0 text-sm font-medium text-slate-900 max-sm:truncate sm:[overflow-wrap:anywhere]">{title}</span>
            <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-900">{amount}</span>
          </div>
          <Bar ratio={ratio} color={color} />
          <p className="mt-1 truncate text-[11px] text-slate-400 max-sm:hidden">{caption}</p>
        </div>
    </>
  );
  return (
    <li className="min-w-0">
      {onOpen || !href ? (
        <button type="button" onClick={onOpen} className={cls}>
          {inner}
        </button>
      ) : (
        <Link href={href} className={cls}>
          {inner}
        </Link>
      )}
    </li>
  );
}

function More({ count, href }: { count: number; href: string }) {
  return count > 0 ? (
    <Link href={href} className="mt-1 block px-1.5 py-1 text-xs font-medium text-emerald-700 hover:underline">
      +{count} more
    </Link>
  ) : null;
}


/** Who pays me? */
function IncomeSourcesCard() {
  const { book, ledger, today, getCategory } = useFinance();
  const period = useCardPeriod("parties", firstActivityDate(ledger));
  const range = { from: period.from, to: period.to, label: period.words };

  const sources = useMemo(
    () => incomeSources(book, ledger, range.from, range.to, (id) => getCategory(id).name),
    [book, ledger, range, getCategory],
  );
  const total = sources.reduce((t, s) => t + s.amountMinor, 0);
  const shown = sources.slice(0, MAX_ROWS);

  return (
    <ChartCard
      title="Top income sources"
      action={period.stepper}
    >
      <div className="mb-3">
        <RangeTabs label="Income sources period" value={period.span} options={period.options} onChange={period.setSpan} />
      </div>
      {shown.length === 0 ? (
        <EmptyChart height={120}>No income recorded {range.label}.</EmptyChart>
      ) : (
        <>
          <p className="mb-2 text-xs text-slate-500">
            <span className="text-base font-semibold tabular-nums text-slate-900">{formatHeadlineINR(total)}</span> earned {range.label}
          </p>
          <ul key={`${range.from}-${range.to}`} className="grid grid-cols-1 gap-0.5">
            {shown.map((s) => (
              <Row
                key={s.key}
                href={activityHref({ category: s.categoryId, q: s.name, from: range.from, to: range.to })}
                lead={<PartyLogo name={s.name} className="!rounded-full [&>img]:!size-6" fallback={<CategoryIcon category={getCategory(s.categoryId)} tile className="!size-9 !rounded-full" />} />}
                // A known company by its own name ("EY"), not the bank's text ("ERNST YOUNG LLP HSBC01100").
                title={brandFor(s.name)?.name ?? s.name}
                caption={`${formatBps(Math.round((s.amountMinor / total) * 10_000))} of income · ${s.count} ${s.count === 1 ? "payment" : "payments"} · last ${formatDayMonth(s.lastDate)}`}
                amount={formatExactINR(s.amountMinor)}
                ratio={s.amountMinor / shown[0].amountMinor}
                color="#059669"
              />
            ))}
          </ul>
          <More count={sources.length - shown.length} href={activityHref({ group: "income", from: range.from, to: range.to })} />
        </>
      )}
    </ChartCard>
  );
}

/** Credit cards with something owed on them, as of now: every card spend recorded, less what's been paid to it. */
const owedCards = (accounts: AccountBalance[]) =>
  accounts.filter((a) => a.account.type === "credit_card" && a.balanceMinor > 0).sort((a, b) => b.balanceMinor - a.balanceMinor);

/** People who owe me (my borrowers) or whom I owe (my lenders). "Who you owe" also lists what's owed on credit cards. */
function PeopleCard({ title, side, people, cards = [] }: { title: string; side: "borrowers" | "lenders"; people: PersonSummary[]; cards?: AccountBalance[] }) {
  const mine = side === "borrowers";
  const { openPerson } = usePersonSheet();
  const bankOf = useBankHints();
  const rows = people
    .map((p) => ({
      person: p.person,
      outstanding: mine ? p.owedToMe.outstandingMinor : p.iOwe.outstandingMinor,
      original: mine ? p.owedToMe.originalMinor : p.iOwe.originalMinor,
      settled: mine ? p.owedToMe.receivedMinor : p.iOwe.repaidMinor,
    }))
    .filter((r) => r.outstanding > 0)
    .sort((a, b) => b.outstanding - a.outstanding);
  // Every open balance is listed: a debt shouldn't hide behind "+N more".
  const shown = rows;
  const total = rows.reduce((t, r) => t + r.outstanding, 0) + cards.reduce((t, c) => t + c.balanceMinor, 0);
  // Bars are measured against the biggest single balance, person or card.
  const biggest = Math.max(rows[0]?.outstanding ?? 0, cards[0]?.balanceMinor ?? 0, 1);
  // What the total is made of: "to 2 people", "on 1 card", or both.
  const whom = [
    rows.length > 0 && `${mine ? "by" : "to"} ${rows.length} ${rows.length === 1 ? "person" : "people"}`,
    cards.length > 0 && `on ${cards.length} ${cards.length === 1 ? "card" : "cards"}`,
  ]
    .filter(Boolean)
    .join(" and ");

  return (
    <ChartCard
      title={title}
      action={
        <Link href={activityHref({ group: mine ? "lent" : "borrowed", owed: mine ? "me" : "you" })} className="text-xs font-medium text-emerald-700 hover:underline max-sm:hidden">
          {mine ? "All lending" : "All borrowing"}
        </Link>
      }
    >
      {shown.length + cards.length === 0 ? (
        <EmptyChart height={120}>{mine ? "Nobody owes you money right now." : "You don't owe anyone right now."}</EmptyChart>
      ) : (
        <>
          {/* The total, and what it adds up (phones too, where the two cards sit side by side). */}
          <div className="mb-2 grid gap-0.5">
            <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Total</span>
            <span className={cn("text-lg font-bold leading-tight tabular-nums sm:text-xl", mine ? "text-indigo-600" : "text-rose-600")}>{formatExactINR(total)}</span>
            <span className="text-[11px] text-slate-500 sm:text-xs">{mine ? `Owed to you ${whom}` : `You owe ${whom}`}</span>
          </div>
          <ul className="grid grid-cols-1 gap-0.5">
            {shown.map((r) => (
              <Row
                key={r.person.id}
                onOpen={() => openPerson(r.person.id)}
                lead={<PersonAvatar person={r.person} logoClassName="!rounded-full [&>img]:!size-6" fallback={<Avatar name={r.person.name} />} />}
                title={r.person.name}
                caption={
                  r.settled > 0
                    ? `${mine ? "Paid back" : "You've repaid"} ${formatExactINR(r.settled)} of ${formatExactINR(r.original)}`
                    : `${mine ? "Lent" : "Borrowed"} ${formatExactINR(r.original)}`
                }
                amount={formatExactINR(r.outstanding)}
                ratio={r.outstanding / biggest}
                color={mine ? "#6366f1" : "#e11d48"}
              />
            ))}
            {cards.map((c) => {
              const limit = c.account.creditLimitMinor;
              return (
                <Row
                  key={c.account.id}
                  href={activityHref({ account: c.account.id })}
                  lead={<AccountLogo account={c.account} bankHint={bankOf(c.account.id)} />}
                  title={c.account.name}
                  caption={limit ? `Card bill so far · ${formatBps(Math.round((c.balanceMinor / limit) * 10_000))} of limit used` : "Card bill so far, updated with every spend"}
                  amount={formatExactINR(c.balanceMinor)}
                  ratio={c.balanceMinor / biggest}
                  color="#7c3aed"
                />
              );
            })}
          </ul>
        </>
      )}
    </ChartCard>
  );
}

/** Whether any of the three cards has something to show (otherwise the row is hidden). */
export function hasPartyData(state: FinancialState, hasIncome: boolean): boolean {
  return hasIncome || state.people.some((p) => p.owedToMe.outstandingMinor > 0 || p.iOwe.outstandingMinor > 0) || owedCards(state.accounts).length > 0;
}

export function TopParties({ state }: { state: FinancialState }) {
  // Phones: income sources repeat "Where you earned" just above, so only the two people cards show, side by side,
  // and only when someone owes or is owed something.
  const cards = owedCards(state.accounts);
  const open = cards.length > 0 || state.people.some((p) => p.owedToMe.outstandingMinor > 0 || p.iOwe.outstandingMinor > 0);
  const people = cn("min-w-0 [&>section]:h-full", !open && "max-md:hidden");
  return (
    <div className="col-span-full grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3">
      <div className="min-w-0 max-md:hidden [&>section]:h-full">
        <IncomeSourcesCard />
      </div>
      <div className={people}>
        <PeopleCard title="Who owes you" side="borrowers" people={state.people} />
      </div>
      <div className={people}>
        <PeopleCard title="Who you owe" side="lenders" people={state.people} cards={cards} />
      </div>
    </div>
  );
}

