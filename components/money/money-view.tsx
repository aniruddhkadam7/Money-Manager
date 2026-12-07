"use client";

import { shortAccountName } from "@/lib/finance/short-name";
import { bankAsOf } from "@/lib/card-mail/available";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { PictureIcon } from "../picture-icon";
import { isBrokerAccount } from "@/lib/brokers/broker-account";
import { useUrlTab } from "../use-url-tab";
import { Calculator, CreditCard, HandCoins, Landmark, Plus, UsersRound, Wallet, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { bankBrandFor } from "@/lib/finance/bank-logos";
import { formatRupees } from "@/lib/finance/describe";
import { formatDayMonth, formatDisplayDate } from "@/lib/domain/dates";
import type { Account, AccountType, LoanTerms } from "@/lib/finance/types";
import { cn } from "@/lib/utils";
import { useEventDialog } from "../events/event-dialog";
import { useQuickRepaymentReceived } from "../events/quick-repay";
import { useFinance } from "../finance-provider";
import { AccountLogo, useBankHints } from "../account-logo";
import { PageTitle } from "../page-title";
import { useAccountMasks, useBalances, useCardUsage, useStatementChecks, type StatementCheck } from "../statements/use-statement-checks";
import { ACCOUNT_TYPE_INFO, AccountDialog, InlineAccountForm, type AddableAccountType } from "./account-dialog";
import { PeopleList } from "./manage-lists";
import { PersonAvatar } from "./person-photo";
import { usePersonSheet } from "./person-sheet-provider";
import { LoanPanel } from "./loan-panel";
import { personDebts } from "@/lib/finance/debts";
import { CountAsRepayment } from "../activity/count-as-repayment";
import { EmiCalculator } from "./emi-calculator";
import { emiOf, LOAN_KINDS, loanKindOf } from "@/lib/finance/loan";
import { useSessionState } from "@/lib/use-session-state";

/** Phones show the page a part at a time, like a phone app's tabs; wider screens show it all. (Categories and
 * Start over are in the profile's settings.) */
type Tab = "accounts" | "cards" | "loans" | "lent" | "people";
const TABS: { value: Tab; label: string; icon: LucideIcon }[] = [
  { value: "accounts", label: "Accounts", icon: Wallet },
  { value: "cards", label: "Cards", icon: CreditCard },
  { value: "loans", label: "Loans", icon: Landmark },
  // What you've lent and are owed, beside what you owe (Loans).
  { value: "lent", label: "Lent", icon: HandCoins },
  { value: "people", label: "People", icon: UsersRound },
];

/** The phone's tabs: the full width in equal parts, each an icon over its name; the open one in the app's green. */
function MoneyTabs({ value, onChange }: { value: Tab; onChange: (tab: Tab) => void }) {
  return (
    <div role="tablist" aria-label="Show" className="grid grid-cols-5 gap-1 rounded-2xl border bg-card/80 p-1 shadow-sm backdrop-blur">
      {TABS.map(({ value: v, label, icon: Icon }) => {
        const on = v === value;
        return (
          <button
            key={v}
            role="tab"
            type="button"
            aria-selected={on}
            onClick={() => onChange(v)}
            className={cn(
              "flex min-w-0 flex-col items-center gap-0.5 rounded-xl px-1 py-1.5 text-[11px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              on ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/25" : "text-slate-500 hover:bg-muted hover:text-slate-800",
            )}
          >
            <Icon className="size-[18px]" strokeWidth={on ? 2.25 : 1.75} aria-hidden />
            <span className="max-w-full truncate">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
/** Which tab a /money#section link lands on. */
// "owe" (money you owe people) is part of Loans now.
const TAB_OF: Record<string, Tab> = { owed: "lent", owe: "loans", "cards-loans": "cards", loans: "loans" };

const SECTIONS: { id: string; tab: Tab; title: string; types: AccountType[]; add: { type: AddableAccountType; label: string }[]; empty?: string }[] = [
  { id: "accounts", tab: "accounts", title: "Bank & cash", types: ["bank", "cash"], add: [{ type: "bank", label: "Add bank" }] },
  // "cards-loans" stays the cards' anchor: links from Home (Liabilities) use it.
  { id: "cards-loans", tab: "cards", title: "Credit cards", types: ["credit_card"], add: [{ type: "credit_card", label: "Add card" }] },
  {
    id: "loans",
    tab: "loans",
    title: "Loans",
    types: ["loan"],
    add: [{ type: "loan", label: "Loan" }],
    empty: "Nothing to pay. Tap Add for a bank loan with EMIs, money you borrowed from someone, a service you'll pay for later, or a short-term loan to repay by a date.",
  },
];

/**
 * Loans in the order of their purpose (Home, Car / vehicle, Personal…), biggest first within each; the first of
 * each purpose carries its heading, with what's owed on all of them.
 */
function byLoanKind<T extends { account: Account; balanceMinor: number }>(rows: T[]): (T & { group?: { label: string; owedMinor: number } })[] {
  const order = new Map(LOAN_KINDS.map((k, i) => [k.value, i]));
  const kindOf = (r: T) => loanKindOf(r.account);
  const sorted = [...rows].sort((a, b) => order.get(kindOf(a))! - order.get(kindOf(b))! || b.balanceMinor - a.balanceMinor);
  return sorted.map((r, i) => {
    const kind = kindOf(r);
    if (i > 0 && kindOf(sorted[i - 1]) === kind) return r;
    const owedMinor = sorted.filter((x) => kindOf(x) === kind).reduce((t, x) => t + Math.max(x.balanceMinor, 0), 0);
    return { ...r, group: { label: LOAN_KINDS.find((k) => k.value === kind)!.label, owedMinor } };
  });
}

/** A big tap target with an icon, a title and a hint: the Loans tab's two tiles. */
function Tile({ icon, title, hint, active, onClick }: { icon: ReactNode; title: string; hint: string; active?: boolean; onClick: () => void }) {
  // A quick second tap (a double tap) is ignored: it would close what the first one just opened.
  const lastTap = useRef(0);
  return (
    <button
      type="button"
      onClick={() => {
        const now = performance.now();
        if (now - lastTap.current < 500) return;
        lastTap.current = now;
        onClick();
      }}
      aria-pressed={active}
      className={cn(
        // touch-manipulation: no double-tap zoom on phones, so taps act at once.
        "glass flex min-h-24 touch-manipulation flex-col items-start justify-between gap-2 rounded-2xl border p-3 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring sm:p-4",
        active && "border-primary/60 bg-primary/5",
      )}
    >
      <span className="grid size-9 place-items-center rounded-xl bg-primary/15 text-primary">{icon}</span>
      <span>
        <span className="block text-sm font-semibold">{title}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}

/** Phones: the section's add button reads as a plain green link, like a phone app's list header. */
const ACTION = "max-sm:h-8 max-sm:border-0 max-sm:bg-transparent max-sm:px-2 max-sm:text-emerald-700 max-sm:shadow-none";

/** A section's title with its total beside it, and its add button on the right. */
/**
 * Investments on the Money page: your shares as one line (at today's price, with the gain on them), other
 * investments (funds, FDs…) each on their own, and bank, cash and investments together.
 */
function InvestmentsCard({ className }: { className?: string }) {
  const { state } = useBalances();
  const holdings = state.investments.holdings.filter((h) => h.valueMinor !== 0);
  const shares = holdings.filter((h) => h.account.style);
  const others = holdings.filter((h) => !h.account.style);
  if (holdings.length === 0) return null;
  const sharesValue = shares.reduce((t, h) => t + h.valueMinor, 0);
  const sharesGain = shares.reduce((t, h) => t + h.gainMinor, 0);
  const sharesCost = sharesValue - sharesGain;
  const total = holdings.reduce((t, h) => t + h.valueMinor, 0);
  const gainTone = (g: number) => (g > 0 ? "text-emerald-600 dark:text-emerald-400" : g < 0 ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground");
  const pctOf = (g: number, base: number) => (base ? ` (${g < 0 ? "−" : "+"}${((Math.abs(g) / base) * 100).toFixed(2)}%)` : "");
  return (
    <Card id="investments" className={cn("scroll-mt-24", className)} data-testid="money-investments">
      <SectionHead
        title="Investments"
        total={formatRupees(total)}
        action={
          <Link href="/investments" className="ml-auto text-sm font-medium text-emerald-700 hover:underline dark:text-emerald-400">
            Open Invest
          </Link>
        }
      />
      <ul className="divide-y py-2">
        {shares.length > 0 && (
          <li>
            <Link href="/investments" className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/40 sm:px-5">
              <PictureIcon name="stocks" tile />
              {/* Straight to the point: what it is and how many on the left; worth now and the gain or loss on the right. */}
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">Shares</span>
                <span className="block truncate text-sm text-muted-foreground">
                  {shares.length} {shares.length === 1 ? "stock" : "stocks"}
                </span>
              </span>
              <span className="shrink-0 text-right tabular-nums">
                <span className="block font-semibold">{formatRupees(sharesValue)}</span>
                {sharesGain !== 0 && (
                  <span className={cn("block text-xs font-medium", gainTone(sharesGain))} title={`On ${formatRupees(sharesCost)} invested`}>
                    {sharesGain > 0 ? "+" : "−"}
                    {formatRupees(Math.abs(sharesGain))}
                    {pctOf(sharesGain, sharesCost)}
                  </span>
                )}
              </span>
            </Link>
          </li>
        )}
        {others.map((h) => (
          <li key={h.account.id}>
            <Link href={`/activity?account=${h.account.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/40 sm:px-5">
              <PictureIcon name="invest" tile />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{h.account.name}</span>
                <span className="block truncate text-sm text-muted-foreground">Current value</span>
              </span>
              <span className="shrink-0 text-right font-semibold tabular-nums">{formatRupees(h.valueMinor)}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="flex items-baseline justify-between gap-3 border-t px-4 py-3 text-sm sm:px-5">
        <span className="text-muted-foreground">Bank, cash &amp; investments</span>
        <span className="font-semibold tabular-nums">{formatRupees(state.cashMinor + total)}</span>
      </div>
    </Card>
  );
}

function SectionHead({ title, total, action }: { title: string; total?: string; action?: ReactNode }) {
  return (
    // The title and total stay on one line; on a very narrow screen the buttons move under them, on the right.
    <CardHeader className="flex-wrap gap-x-3 gap-y-1 max-sm:px-4 max-sm:pt-4">
      <div className="flex min-w-0 items-baseline gap-2">
        <CardTitle className="whitespace-nowrap">{title}</CardTitle>
        {total && <span className="whitespace-nowrap text-sm font-semibold tabular-nums text-foreground">{total}</span>}
      </div>
      {action}
    </CardHeader>
  );
}

export function MoneyView() {
  const { status, book, today } = useFinance();
  // Bank balances as the latest statements say, so these match Home.
  const { state } = useBalances();
  const statements = useStatementChecks();
  const bankOf = useBankHints();
  const usageOf = useCardUsage();
  const { openAdd } = useEventDialog();
  const { openPerson } = usePersonSheet();
  const theyPaidMe = useQuickRepaymentReceived();
  const [calcOpen, setCalcOpen] = useSessionState("money:calcOpen", false);
  // Loans tab: the kinds of debt to add, shown under "Whom you pay" when Add is tapped.
  const [choosingDebt, setChoosingDebt] = useState(false);
  const owedPeople = state.people.filter((p) => p.iOwe.outstandingMinor > 0).sort((a, b) => b.iOwe.outstandingMinor - a.iOwe.outstandingMinor);
  const toPayMinor =
    state.accounts.filter((a) => a.account.type === "loan").reduce((t, a) => t + Math.max(a.balanceMinor, 0), 0) +
    owedPeople.reduce((t, p) => t + p.iOwe.outstandingMinor, 0);
  // Adding a loan on the page (its form under the tiles), maybe from the calculator's figures.
  const [addingLoan, setAddingLoan] = useState<{ terms?: LoanTerms } | null>(null);
  const [planning, setPlanning] = useState<{ account: Account; owedMinor: number; monthsLeft: number } | null>(null);
  const [dialog, setDialog] = useState<{ open: boolean; editing: Account | null; adding?: AddableAccountType; loanTerms?: LoanTerms }>({ open: false, editing: null });
  const [tab, setTab] = useUrlTab(TABS);
  const hide = (t: Tab) => (tab !== t ? "max-sm:hidden" : undefined);

  // Links like /money#loans jump straight to that section once the page has loaded.
  useEffect(() => {
    if (status !== "ready") return;
    const id = window.location.hash.slice(1);
    if (!id) return;
    // Replaced, not a new step: the link itself was the step here.
    setTab(TAB_OF[id] ?? "accounts", { replace: true });
    // After the tab has switched, so the section is on screen to scroll to.
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, [status]);

  if (status === "loading") return <div className="h-64 animate-pulse rounded-2xl bg-muted" aria-busy />;


  const owedToMe = state.people.filter((p) => p.owedToMe.originalMinor > 0 || p.owedToMe.outstandingMinor > 0);

  return (
    <div className="mx-auto grid w-full max-w-[1400px] grid-cols-1 gap-4 sm:gap-6">
      <PageTitle>Money</PageTitle>

      <div className="sm:hidden">
        <MoneyTabs value={tab} onChange={setTab} />
      </div>

      {SECTIONS.map((section) => {
        const rows = state.accounts.filter((a) => section.types.includes(a.account.type));
        // With a bank logo in the list, every row's picture sits in the logo's width so the names line up.
        const wide = rows.some((a) => bankBrandFor(a.account.name, bankOf(a.account.id)));
        // Cash below zero only means the starting cash was never set: show nothing left, not a debt. A card counts
        // what's taken from its limit (the unpaid bill and spending since), never a payment beyond its purchases.
        const shown = (a: { account: Account; balanceMinor: number }) =>
          a.account.type === "cash" ? Math.max(a.balanceMinor, 0) : a.account.type === "credit_card" ? usageOf(a.account, a.balanceMinor).usedMinor : a.balanceMinor;
        return (
          <Fragment key={section.title}>
          {/* The Loans tab: two tiles side by side. "Loans" lists everyone you have to pay (bank loans and people you
              borrowed from), with adding right there; "EMI calculator" opens the calculator in its place. */}
          {section.id === "loans" && (
            <>
              <div className={cn("grid grid-cols-2 gap-3 sm:gap-4", hide("loans"))} data-testid="loan-tiles">
                <Tile
                  icon={<HandCoins className="size-5" />}
                  title="Loans"
                  hint={toPayMinor > 0 ? `${formatRupees(toPayMinor)} to pay` : "Nothing to pay"}
                  active={!calcOpen && !planning}
                  onClick={() => {
                    setCalcOpen(false);
                    setPlanning(null);
                  }}
                />
                <Tile
                  icon={<Calculator className="size-5" />}
                  title="EMI calculator"
                  hint="EMI, interest, plans"
                  active={calcOpen || !!planning}
                  onClick={() => {
                    setCalcOpen(true);
                    setAddingLoan(null);
                  }}
                />
              </div>
              {addingLoan && !calcOpen && !planning && (
                <Card className={cn("scroll-mt-24", hide("loans"))} id="add-loan" data-testid="add-loan-inline">
                  <CardContent className="pt-5 max-sm:px-4">
                    <InlineAccountForm
                      // From the calculator's "Add as a loan": starts from its figures.
                      key={addingLoan.terms ? JSON.stringify(addingLoan.terms) : "blank"}
                      adding="loan"
                      loanTerms={addingLoan.terms}
                      onDone={() => setAddingLoan(null)}
                    />
                  </CardContent>
                </Card>
              )}
              {(calcOpen || planning) && (
                <EmiCalculator
                  // A new loan to plan starts the calculator afresh from it.
                  key={planning ? `plan-${planning.account.id}-${planning.owedMinor}` : "blank"}
                  planning={planning ?? undefined}
                  onStopPlanning={() => setPlanning(null)}
                  onClose={() => {
                    setCalcOpen(false);
                    setPlanning(null);
                  }}
                  className={cn("scroll-mt-24", hide("loans"))}
                  onAddLoan={(terms) => {
                    // The calculator's figures become the new loan, opened in place of the calculator.
                    setAddingLoan({ terms });
                    setCalcOpen(false);
                    setPlanning(null);
                    requestAnimationFrame(() => document.getElementById("add-loan")?.scrollIntoView({ behavior: "smooth", block: "start" }));
                  }}
                />
              )}
            </>
          )}
          {(section.id !== "loans" || (!calcOpen && !planning)) && (
          <Card id={section.id} className={cn("scroll-mt-24", hide(section.tab))}>
            <SectionHead
              title={section.id === "loans" ? "Whom you pay" : section.title}
              total={
                section.id === "loans"
                  ? toPayMinor > 0
                    ? formatRupees(toPayMinor)
                    : undefined
                  : rows.length > 0
                    ? formatRupees(rows.reduce((t, a) => t + shown(a), 0))
                    : undefined
              }
              action={
                <div className="ml-auto flex shrink-0 gap-2 whitespace-nowrap max-sm:gap-0">
                  {section.id === "loans" && (
                    <Button size="sm" variant="outline" className={ACTION} aria-expanded={choosingDebt} onClick={() => setChoosingDebt((v) => !v)} data-testid="add-debt">
                      <Plus /> Add
                    </Button>
                  )}
                  {section.id !== "loans" && section.add.map((a) => (
                    <Button key={a.type} size="sm" variant="outline" className={ACTION} onClick={() => {
                      // A loan is added on the page, under the tiles; other accounts in a dialog.
                      if (a.type === "loan") {
                        setAddingLoan({});
                        setCalcOpen(false);
                        setPlanning(null);
                        requestAnimationFrame(() => document.getElementById("add-loan")?.scrollIntoView({ behavior: "smooth", block: "start" }));
                      } else setDialog({ open: true, editing: null, adding: a.type });
                    }}>
                      <Plus /> {a.label}
                    </Button>
                  ))}
                </div>
              }
            />
            {/* Payments to people you owe that are recorded as spending: count them against the debt, one tap each. */}
            {section.id === "loans" && owedPeople.length > 0 && (
              <div className="grid gap-2 px-4 pb-2 empty:hidden sm:px-5" data-testid="loans-count-paid">
                {owedPeople.map((p) => (
                  <CountAsRepayment key={p.person.id} person={p.person} only="paid" />
                ))}
              </div>
            )}
            {/* What you can add on the Loans tab: each kind of debt, explained, one tap away. */}
            {section.id === "loans" && choosingDebt && (
              <div className="grid grid-cols-2 gap-2 px-4 pb-2 sm:grid-cols-4 sm:px-5" data-testid="debt-kinds">
                {(
                  [
                    ["Bank loan", "Home, car, personal: with EMI", () => {
                      setAddingLoan({});
                      requestAnimationFrame(() => document.getElementById("add-loan")?.scrollIntoView({ behavior: "smooth", block: "start" }));
                    }],
                    ["Borrowed money", "From a person, into your account", () => openAdd("borrow", { borrowFor: "money" })],
                    ["Service on credit", "A job or goods, to pay later", () => openAdd("borrow", { borrowFor: "service" })],
                    ["Short-term loan", "Repay by a date, with or without interest", () => openAdd("borrow", { borrowFor: "money", withTerms: true })],
                  ] as const
                ).map(([title, hint, go]) => (
                  <button
                    key={title}
                    type="button"
                    onClick={() => {
                      setChoosingDebt(false);
                      go();
                    }}
                    className="touch-manipulation rounded-xl border bg-muted/30 p-2.5 text-left transition-colors hover:bg-muted"
                  >
                    <span className="block text-sm font-medium">{title}</span>
                    <span className="block text-xs text-muted-foreground">{hint}</span>
                  </button>
                ))}
              </div>
            )}
            {rows.length === 0 && !(section.id === "loans" && owedPeople.length > 0) ? (
              <CardContent className="grid justify-items-start gap-3 py-6 text-sm text-muted-foreground">
                <p>{section.empty ?? "None yet."}</p>
              </CardContent>
            ) : (
              <ul className="divide-y py-2">
                {(section.id === "loans" ? byLoanKind(rows) : rows.map((r) => ({ ...r, group: undefined }))).map(({ account, balanceMinor, group }) => {
                  // A card shows what's left to spend, as its bank's app does.
                  const usage = account.type === "credit_card" ? usageOf(account, balanceMinor) : null;
                  return (
                  <Fragment key={account.id}>
                  {/* Loans: a heading for each purpose (Home, Car / vehicle…) with what's owed on them. */}
                  {group && (
                    <li className="flex items-baseline justify-between bg-muted/40 px-4 pb-1.5 pt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:px-5" data-testid="loan-group">
                      <span>{group.label}</span>
                      <span className="tabular-nums">{formatRupees(group.owedMinor)}</span>
                    </li>
                  )}
                  <AccountRow
                    account={account}
                    bankHint={bankOf(account.id)}
                    wide={wide}
                    detail={
                      usage
                        ? usage.dueMinor > 0
                          ? `${formatRupees(usage.dueMinor)} due${usage.dueDate ? ` by ${formatDisplayDate(usage.dueDate)}` : ""}`
                          : usage.bank
                            ? `As per bank, ${bankAsOf(usage.bank.at)}`
                            : `${formatRupees(usage.usedMinor)} used of ${formatRupees(usage.limitMinor)}`
                        : account.type === "loan" && account.loanTerms
                          ? `Loan · EMI ${formatRupees(emiOf(account.loanTerms))} · ${account.loanTerms.annualRateBps / 100}%`
                          : isBrokerAccount(account)
                            ? "Trading account · stocks"
                            : ACCOUNT_TYPE_INFO[account.type].label
                    }
                    value={formatRupees(usage ? usage.availableMinor : shown({ account, balanceMinor }))}
                    startingCash={account.type === "cash" && balanceMinor < 0 ? -balanceMinor : undefined}
                    caption={usage ? "available" : account.type === "loan" ? "owed" : undefined}
                    statement={account.type === "bank" || account.type === "cash" ? statements.get(account.id) : undefined}
                  >
                    {account.type === "loan" && (
                      <LoanPanel
                        account={account}
                        owedMinor={balanceMinor}
                        onAddDetails={() => setDialog({ open: true, editing: account })}
                        onPlan={(monthsLeft) => {
                          setPlanning({ account, owedMinor: balanceMinor, monthsLeft });
                          // After it opens on this loan, bring the calculator into view.
                          requestAnimationFrame(() => document.getElementById("emi-calculator")?.scrollIntoView({ behavior: "smooth", block: "start" }));
                        }}
                      />
                    )}
                  </AccountRow>
                  </Fragment>
                  );
                })}
                {/* People you borrowed from and still owe: who, how much, and a way to pay them back. */}
                {section.id === "loans" && owedPeople.length > 0 && (
                  <>
                    <li className="flex items-baseline justify-between bg-muted/40 px-4 pb-1.5 pt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:px-5" data-testid="loan-group">
                      <span>People</span>
                      <span className="tabular-nums">{formatRupees(owedPeople.reduce((t, p) => t + p.iOwe.outstandingMinor, 0))}</span>
                    </li>
                    {owedPeople.map((p) => {
                      // Their debts' terms: what each was, the next date, and interest so far.
                      const d = personDebts(book.events, p.person.id, today);
                      const late = d.dueDate && d.dueDate < today;
                      const next = d.nextInstalment
                        ? `Next ${formatRupees(d.nextInstalment.amountMinor)} on ${formatDisplayDate(d.nextInstalment.date)}`
                        : d.dueDate
                          ? `${late ? "Was due" : "Pay back by"} ${formatDisplayDate(d.dueDate)}`
                          : null;
                      const what = d.debts.map((x) => (x.for === "service" ? x.description || "Service" : x.for === "held" ? "Keeping for them" : "Borrowed")).filter((v, i, a) => a.indexOf(v) === i).join(", ");
                      return (
                      <li key={p.person.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5 sm:py-3" data-testid="owed-person">
                        <button type="button" onClick={() => openPerson(p.person.id)} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <PersonAvatar
                            person={p.person}
                            className="size-11"
                            logoClassName="!size-11 !rounded-[14px]"
                            fallback={
                              <span className="grid size-11 shrink-0 place-items-center rounded-[14px] bg-indigo-500/15 text-base font-semibold text-indigo-600 dark:text-indigo-300">
                                {p.person.name.charAt(0).toUpperCase()}
                              </span>
                            }
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{p.person.name}</span>
                            <span className="block truncate text-sm text-muted-foreground">
                              {what || "Borrowed"}
                              {p.iOwe.originalMinor > p.iOwe.outstandingMinor && ` · paid back ${formatRupees(p.iOwe.originalMinor - p.iOwe.outstandingMinor)}`}
                            </span>
                            {(next || d.interestSoFarMinor > 0) && (
                              <span className={cn("block truncate text-xs", late ? "text-rose-600" : "text-muted-foreground")}>
                                {next}
                                {next && d.interestSoFarMinor > 0 && " · "}
                                {d.interestSoFarMinor > 0 && `+${formatRupees(d.interestSoFarMinor)} interest so far`}
                              </span>
                            )}
                          </span>
                        </button>
                        <p className="shrink-0 text-right font-semibold tabular-nums">
                          {formatRupees(p.iOwe.outstandingMinor)}
                          <span className="block text-xs font-normal text-muted-foreground">owed</span>
                        </p>
                        <Button size="sm" variant="outline" onClick={() => openAdd("repayment_made", { person: p.person.name })}>
                          Pay back
                        </Button>
                      </li>
                      );
                    })}
                  </>
                )}
              </ul>
            )}
          </Card>
          )}
          {/* Under Bank & cash: what's in shares and other investments (at today's prices). */}
          {section.id === "accounts" && <InvestmentsCard className={hide("accounts")} />}
          </Fragment>
        );
      })}

      <div className="grid gap-4 max-sm:contents sm:gap-6 lg:grid-cols-2">
        <Card id="owed" className={cn("scroll-mt-24", hide("lent"))}>
          <SectionHead
            title="Money others owe you"
            total={owedToMe.length > 0 ? formatRupees(owedToMe.reduce((t, p) => t + p.owedToMe.outstandingMinor, 0)) : undefined}
            action={
              <Button size="sm" variant="outline" className={ACTION} onClick={() => openAdd("lend")}>
                <Plus /> Lend
              </Button>
            }
          />
          {/* Money from people who owe you that's recorded as income: count it as them paying you back. */}
          {owedToMe.some((p) => p.owedToMe.outstandingMinor > 0) && (
            <div className="grid gap-2 px-4 pb-2 empty:hidden sm:px-5" data-testid="lent-count-received">
              {owedToMe
                .filter((p) => p.owedToMe.outstandingMinor > 0)
                .map((p) => (
                  <CountAsRepayment key={p.person.id} person={p.person} only="received" />
                ))}
            </div>
          )}
          {owedToMe.length === 0 ? (
            <CardContent className="py-6 text-sm text-muted-foreground">Nobody owes you anything.</CardContent>
          ) : (
            <ul className="divide-y py-2">
              {owedToMe.map((p) => (
                <li key={p.person.id} className="grid gap-1 px-4 py-3 sm:px-5">
                  <div className="flex items-center justify-between gap-3">
                    <button type="button" onClick={() => openPerson(p.person.id)} className="flex min-w-0 items-center gap-2 text-left font-medium hover:text-emerald-700 hover:underline">
                      <PersonAvatar
                        person={p.person}
                        className="size-7"
                        logoClassName="!size-7 !rounded-full [&>img]:!size-5"
                        fallback={<span className="grid size-7 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-xs font-semibold text-emerald-700">{p.person.name.charAt(0).toUpperCase()}</span>}
                      />
                      <span className="truncate">{p.person.name}</span>
                    </button>
                    <p className="font-semibold tabular-nums">{formatRupees(p.owedToMe.outstandingMinor)}</p>
                  </div>
                  <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
                    <span>
                      Original {formatRupees(p.owedToMe.originalMinor)} · paid back {formatRupees(p.owedToMe.receivedMinor)}
                      {p.offsetMinor > 0 && <> · less {formatRupees(p.offsetMinor)} you owe them</>}
                    </span>
                    {p.owedToMe.outstandingMinor > 0 && (
                      <button
                        className="font-medium text-primary hover:underline"
                        onClick={() => theyPaidMe(p.person.id)}
                        title="Records the full amount as paid back today"
                      >
                        They paid me
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <PeopleList className={hide("people")} />

      <AccountDialog
        open={dialog.open}
        editing={dialog.editing}
        adding={dialog.adding}
        loanTerms={dialog.loanTerms}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
      />
    </div>
  );
}

/** "1 Dec" this year, "1 Dec 2025" otherwise: short enough for an account row. */

function AccountRow({
  account,
  bankHint,
  wide,
  detail,
  value,
  startingCash,
  caption,
  statement,
  children,
}: {
  account: Account;
  bankHint?: string;
  wide: boolean;
  detail: string;
  value: string;
  /** Cash spent beyond the starting cash you set: the starting cash is missing, not a debt. */
  startingCash?: number;
  caption?: string;
  statement?: StatementCheck;
  /** More about it, under the row (a loan's EMI and schedule). */
  children?: ReactNode;
}) {
  // The account number's last digits, so two accounts at one bank (two Kotak accounts) are told apart.
  const mask = useAccountMasks().get(account.id) ?? statement?.accountMask;
  return (
    <li className="px-4 py-2.5 sm:px-5 sm:py-3">
      <div className="flex items-center gap-3">
      {/* The logo and name open the account's own page (its balance, months, statements and entries). */}
      <Link href={`/account?id=${account.id}`} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span className={cn("flex shrink-0", wide && "w-16")}>
        <AccountLogo account={account} bankHint={bankHint} tile />
      </span>
      <div className="min-w-0 flex-1">
        {/* The name gives way before the account digits do, so two accounts at one bank stay told apart. */}
        <p className="flex min-w-0 items-baseline gap-1 font-medium" title={account.name}>
          <span className="truncate">{shortAccountName(account.name)}</span>
          {mask && <span className="shrink-0 text-sm font-normal text-muted-foreground">••{mask}</span>}
        </p>
        <p className="truncate text-sm text-muted-foreground">{detail}</p>
        {startingCash !== undefined && (
          <p className="mt-0.5 truncate text-xs text-amber-700" data-testid="starting-cash" title="Open it and edit it to enter how much cash you had before these entries.">
            {formatRupees(startingCash)} spent · set your starting cash
          </p>
        )}
      </div>
      </Link>
      <p className="shrink-0 text-right font-semibold tabular-nums">
        {value}
        {caption && <span className="block text-xs font-normal text-muted-foreground">{caption}</span>}
      </p>
      <Link href={`/activity?account=${account.id}`} className="hidden text-sm font-medium text-emerald-700 hover:underline sm:inline">
        Entries
      </Link>
      </div>
      {children}
    </li>
  );
}
