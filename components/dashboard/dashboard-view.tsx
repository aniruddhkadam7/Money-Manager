"use client";

import { useBills } from "@/lib/finance/bills";
import { useMemo } from "react";
import Link from "next/link";
import { Info, Plus, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buildDashboardModel } from "@/lib/finance/dashboard-model";
import { useEventDialog } from "../events/event-dialog";
import { useFinance } from "../finance-provider";
import { DueSoon } from "../reminders";
import { CardCyclesSection } from "./card-cycles";
import { useBalances } from "../statements/use-statement-checks";
import { AccountsSection } from "./accounts-section";
import { AssetsLiabilitiesSection } from "./assets-liabilities-section";
import { BudgetsSection } from "./budgets-section";
import { SpendingSection } from "./cash-flow-sections";
import { InvestmentSection } from "./investment-section";
import { SamePeopleBanner } from "../money/same-people-banner";
import { SoFarSection } from "./so-far-section";
import { HealthSection } from "./health-section";
import { SummaryHero } from "./summary-hero";
import { hasPartyData, TopParties } from "./top-parties";
import { SubscriptionsSection } from "./subscriptions-section";

export function DashboardView() {
  const { status, book, ledger, today } = useFinance();
  // Bank balances as the latest statements say, so these match the Money page.
  const { state } = useBalances();
  const { openAdd } = useEventDialog();
  const bills = useBills();

  // Every number on this page comes from this one deterministic model.
  const model = useMemo(
    () => buildDashboardModel(book, ledger, today, bills),
    [book, ledger, today, bills],
  );

  if (status === "loading") return <DashboardSkeleton />;
  if (status === "error")
    return <p className="py-20 text-center text-slate-500">Couldn&apos;t load your records from this browser.</p>;

  const hasAnything = book.events.length > 0 || book.accounts.some((a) => a.openingBalanceMinor !== 0);
  const negativeAssets = state.accounts.filter(
    (a) => a.account.type !== "credit_card" && a.account.type !== "loan" && a.balanceMinor < 0,
  );

  if (!hasAnything) {
    return (
      <section className="rounded-3xl border glass px-6 py-16 text-center sm:py-24">
        <p className="text-sm font-medium text-slate-500">Welcome</p>
        <h1 className="mx-auto mt-2 max-w-md text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
          Tell the app what happens with your money.
        </h1>
        <p className="mx-auto mt-3 max-w-md text-slate-500">
          Cash, UPI and cards are already set up. Enter what each holds today, then record things as they happen. Your net worth, spending and trends build themselves.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button asChild size="default">
            <Link href="/money">Set your starting balances</Link>
          </Button>
          <Button variant="outline" onClick={() => openAdd()}>
            <Plus /> Record something
          </Button>
        </div>
      </section>
    );
  }

  const cell = "min-w-0 [&>section]:h-full";

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
      {/* 1. Where do I stand? */}
      <div className="col-span-full">
        <SummaryHero model={model} state={state} book={book} />
      </div>

      {/* Bills coming up: card dues and renewals within days */}
      <DueSoon className="col-span-full" />

      {/* Each credit card: the bill to pay now and what's building up for the next one */}
      <CardCyclesSection className="col-span-full" />

      {/* Each bank account and card: logo, available balance / to pay, this month's spending */}
      <div className="col-span-full">
        <AccountsSection book={book} state={state} />
      </div>

      {/* So far: earned, spent, and where */}
      <div className="col-span-full">
        <SoFarSection />
      </div>

      {/* Money health: runway, savings rate, EMIs, fixed costs, debt, card usage, money owed to you, growth */}
      <div className="col-span-full">
        <HealthSection />
      </div>

      <SamePeopleBanner className="col-span-full" />

      {/* Who pays me, who owes me, whom do I owe */}
      {hasPartyData(state, book.events.some((e) => e.type === "income")) && <TopParties state={state} />}

      {ledger.issues.length > 0 && (
        <Link
          href="/activity"
          className="col-span-full flex items-center gap-2 rounded-2xl bg-amber-50 p-3 text-sm text-amber-900 hover:bg-amber-100"
        >
          <TriangleAlert className="size-4 shrink-0" />
          <span>
            <strong className="font-semibold">
              {ledger.issues.length} {ledger.issues.length === 1 ? "entry isn't" : "entries aren't"} counted.
            </strong>{" "}
            Tap to review.
          </span>
        </Link>
      )}

      {negativeAssets.length > 0 && (
        <Link href="/money#accounts" className="col-span-full flex items-center gap-2 rounded-2xl bg-sky-50 p-3 text-sm text-sky-900 hover:bg-sky-100">
          <Info className="size-4 shrink-0" />
          <span>
            <strong className="font-semibold">{negativeAssets.map((a) => a.account.name).join(", ")}</strong> is below zero: set its starting balance.
          </span>
        </Link>
      )}


      {/* Net worth, assets and liabilities are in the summary at the top (with their breakdowns) and charted together below;
          spending by category is in "Earned & spent". The cards below each add something those don't. */}

      {/* What you own against what you owe, over time */}
      <div className={`${cell} lg:col-span-2`}>
        <AssetsLiabilitiesSection model={model} />
      </div>

      {/* Spending over time, and investments */}
      <div className={cell}>
        <SpendingSection model={model} />
      </div>
      {state.investments.valueMinor !== 0 || state.investments.costBasisMinor !== 0 ? (
        <div className={cell}>
          <InvestmentSection model={model} />
        </div>
      ) : null}

      {/* Monthly budgets, with a quiet note at 80% */}
      <BudgetsSection />

      {/* Subscriptions */}
      <div className={cell}>
        <SubscriptionsSection model={model} />
      </div>

    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="grid animate-pulse gap-4 lg:grid-cols-2 xl:grid-cols-3" aria-busy>
      <div className="col-span-full h-40 rounded-3xl bg-slate-100" />
      <div className="h-72 rounded-3xl bg-slate-100 lg:col-span-2" />
      <div className="h-72 rounded-3xl bg-slate-100" />
      <div className="h-64 rounded-3xl bg-slate-100" />
      <div className="h-64 rounded-3xl bg-slate-100" />
    </div>
  );
}
