"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { formatExactINR } from "@/lib/charts/format";
import { activityHref } from "@/lib/charts/links";
import { addMonths, formatDayMonth } from "@/lib/domain/dates";
import { cardBillStatus, cardStatementBills, cardUsage } from "@/lib/finance/card-bill-status";
import type { Account } from "@/lib/finance/types";
import { cn } from "@/lib/utils";
import { AccountLogo, useBankHints } from "../account-logo";
import { useFinance } from "../finance-provider";
import { useStatements } from "../statements/statements-provider";
import { Donut } from "./so-far-section";

interface CardCycle {
  account: Account;
  /** Previous cycle: the bill from the latest statement, less what's been paid on it. */
  billedMinor: number;
  /** Current cycle: spent since that statement (after any payment beyond the bill), on the next bill. */
  currentMinor: number;
  statementDate: string;
  dueDate?: string;
  nextStatement: string;
  nextDue?: string;
}

/** Each credit card with something owed, split by statement cycle. Cards without an uploaded statement are left out. */
function useCardCycles(): CardCycle[] {
  const { status, book, state } = useFinance();
  const { imports } = useStatements();
  return useMemo(() => {
    if (status !== "ready") return [];
    return state.accounts.flatMap(({ account, balanceMinor }) => {
      if (account.type !== "credit_card") return [];
      const statements = cardStatementBills(imports, account.id);
      const bill = cardBillStatus(book, account.id, statements);
      if (!bill) return [];
      const usage = cardUsage(book, account.id, statements, balanceMinor);
      const currentMinor = Math.max(0, usage.usedMinor - usage.dueMinor);
      if (usage.dueMinor + currentMinor <= 0) return [];
      // Statements come on the same day each month, and are due as many days after it.
      const statementDate = bill.latest.statementDate;
      return [
        {
          account,
          billedMinor: usage.dueMinor,
          currentMinor,
          statementDate,
          dueDate: bill.latest.dueDate,
          nextStatement: addMonths(statementDate, 1),
          nextDue: bill.latest.dueDate ? addMonths(bill.latest.dueDate, 1) : undefined,
        },
      ];
    });
  }, [status, book, state, imports]);
}

/**
 * Home: what's owed on each credit card, as a small donut like "Where you spent". The previous cycle (already billed,
 * the bill to pay now) and the current one (spent since that statement, on next month's bill). Total in the hole.
 */
export function CardCyclesSection({ className }: { className?: string }) {
  const cycles = useCardCycles();
  if (cycles.length === 0) return null;
  return (
    <section aria-label="Credit cards by bill cycle" className={cn("rounded-3xl border glass p-4 sm:p-5", className)} data-testid="card-cycles">
      <h2 className="mb-3 text-sm font-semibold tracking-tight text-slate-900">Credit card: this bill and the next</h2>
      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {cycles.map((c) => (
          <CardCycleDonut key={c.account.id} c={c} />
        ))}
      </div>
    </section>
  );
}

function CardCycleDonut({ c }: { c: CardCycle }) {
  const { today } = useFinance();
  const bankOf = useBankHints();
  const [hover, setHover] = useState<string | null>(null);
  const total = c.billedMinor + c.currentMinor;
  const share = (v: number) => `${Math.round((v / total) * 100)}%`;
  const parts = [
    {
      id: "previous",
      label: "Previous cycle",
      note: c.billedMinor > 0 ? `billed ${formatDayMonth(c.statementDate)}${c.dueDate ? ` · pay by ${formatDayMonth(c.dueDate)}` : ""}` : `billed ${formatDayMonth(c.statementDate)} · paid`,
      minor: c.billedMinor,
      color: "var(--bill-prev)",
    },
    {
      id: "current",
      label: "Current cycle",
      note:
        c.nextStatement <= today
          ? `upload the ${formatDayMonth(c.nextStatement)} statement`
          : `so far · billed ${formatDayMonth(c.nextStatement)}${c.nextDue ? `, pay by about ${formatDayMonth(c.nextDue)}` : ""}`,
      minor: c.currentMinor,
      color: "var(--bill-cur)",
    },
  ];

  return (
    // Colours as CSS variables, so dark mode takes its own (validated) steps: orange for the bill due now, blue for what is building up.
    <div className="grid gap-2 [--bill-cur:#257de0] [--bill-prev:#f47230] dark:[--bill-cur:#338ced] dark:[--bill-prev:#e76624]">
      <Link href={activityHref({ account: c.account.id })} className="-mx-1 flex items-center gap-2 rounded-lg px-1 py-0.5 text-sm font-medium text-slate-900 outline-none hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-ring">
        <AccountLogo account={c.account} bankHint={bankOf(c.account.id)} />
        <span className="min-w-0 flex-1 truncate">{c.account.name}</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
      </Link>
      <div className="flex items-center gap-5">
        <Donut
          size={144}
          slices={parts.filter((p) => p.minor > 0).map((p) => ({ id: p.id, label: p.label, amount: p.minor, color: p.color }))}
          total={total}
          centerMinor={total}
          active={hover}
          onHover={setHover}
          label={`Owed on ${c.account.name}: ${formatExactINR(total)}. ${parts.map((p) => `${p.label}: ${formatExactINR(p.minor)} (${share(p.minor)}), ${p.note}`).join("; ")}`}
        />
        {/* The legend: each part's name, amount, when it's paid and its share; pointing at one lights its slice. */}
        <div className="grid min-w-0 flex-1 gap-2.5">
          {parts.map((p) => (
            <div
              key={p.id}
              onMouseEnter={() => setHover(p.id)}
              onMouseLeave={() => setHover(null)}
              className={cn("flex items-start gap-2 text-xs transition-opacity sm:text-sm", hover && hover !== p.id && "opacity-50")}
            >
              <span aria-hidden className="mt-1 size-3 shrink-0 rounded-full" style={{ background: p.color }} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="font-medium text-slate-900">{p.label}</span>
                  <span className="font-semibold tabular-nums text-slate-900">{formatExactINR(p.minor)}</span>
                </span>
                <span className="block text-slate-500">
                  {p.note} · {share(p.minor)}
                </span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
