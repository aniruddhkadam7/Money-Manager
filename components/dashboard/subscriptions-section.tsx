"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatExactINR } from "@/lib/charts/format";
import { isStopped, useBills } from "@/lib/finance/bills";
import { activityHref } from "@/lib/charts/links";
import { daysBetween, formatDayMonth } from "@/lib/domain/dates";
import type { DashboardModel } from "@/lib/finance/dashboard-model";
import type { Frequency } from "@/lib/finance/recurring";
import { cn } from "@/lib/utils";
import { BillsDialog } from "../bills-manager";
import { BrandLogo } from "../brand-logo";
import { CategoryIcon } from "../category-icon";
import { ChartCard, EmptyChart } from "../charts/primitives";
import { useFinance } from "../finance-provider";
import { usePhone } from "../use-phone";
import { useSessionState } from "@/lib/use-session-state";

const EVERY: Record<Frequency, string> = { weekly: "weekly", monthly: "monthly", yearly: "yearly" };

/** How long until the renewal date you set, beside the price. */
function countdown(days: number): string {
  if (days < -3) return "Missed?";
  if (days < 0) return "Due";
  if (days === 0) return "Renews today";
  if (days === 1) return "Renews tomorrow";
  return `Renews in ${days} days`;
}

/** Services you keep paying for, found automatically from your history (including imported statements). */
export function SubscriptionsSection({ model }: { model: DashboardModel }) {
  const { getCategory, today } = useFinance();
  const { stopped } = useBills();
  const [managing, setManaging] = useState(false);
  // Ones marked not active (a one-off, or cancelled) are left out, and their cost with them.
  const subs = model.subscriptions.filter((c) => !isStopped(stopped, `sub:${c.key}`, c.lastDate));
  // "+2 more" stays open when you come back with Back.
  const [all, setAll] = useSessionState("subscriptions:all", false);
  const top = usePhone() ? 4 : 6;
  const monthly = subs.reduce((t, c) => t + c.monthlyEquivalentMinor, 0);

  return (
    <ChartCard
      title="Subscriptions"
      action={
        <Button size="sm" variant="ghost" onClick={() => setManaging(true)}>
          <CalendarClock /> Manage
        </Button>
      }
    >
      {subs.length === 0 ? (
        <EmptyChart height={200}>
          Subscriptions show up here once charged a couple of months in a row.
        </EmptyChart>
      ) : (
        <>
          <div className="mb-2" data-testid="subscriptions-total">
            <p className="text-2xl font-semibold tracking-tight tabular-nums text-slate-900 sm:text-3xl">
              {formatExactINR(monthly)}
              <span className="ml-1.5 text-base font-normal text-slate-400">/ month</span>
            </p>
            <p className="mt-1 text-[13px] text-slate-500">
              {subs.length} {subs.length === 1 ? "subscription" : "subscriptions"} · about {formatExactINR(monthly * 12)} a year
            </p>
          </div>
          <ul className="grid" data-testid="subscriptions-list">
            {(all ? subs : subs.slice(0, top)).map((c) => {
              const setDate = !!c.billId;
              const days = daysBetween(today, c.nextDate);
              return (
                <li key={c.key}>
                  <Link
                    href={activityHref({ party: c.name, entries: c.eventIds })}
                    aria-label={`${c.name}: see every payment`}
                    className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2 outline-none hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <BrandLogo slug={c.brand} name={c.name} fallback={<CategoryIcon category={getCategory(c.categoryId)} tile className="!size-9 !rounded-lg" />} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-medium text-slate-900">{c.name}</p>
                      <p className="truncate text-xs text-slate-400">
                        <span className="max-sm:hidden">{c.assumed ? "usually monthly" : c.via === "autopay" ? `auto-debit · ${EVERY[c.frequency]}` : c.via === "pattern" ? `repeats ${EVERY[c.frequency]}` : EVERY[c.frequency]} · </span>
                        Paid {formatDayMonth(c.lastDate)}
                        {/* A renewal date only when you set one on the payment; none is guessed from the history. */}
                        {setDate && (
                          <>
                            {" "}· {days < 0 ? "Was due" : "Renews"} {formatDayMonth(c.nextDate)}
                            {c.nextDate.slice(0, 4) !== today.slice(0, 4) && ` ${c.nextDate.slice(0, 4)}`}
                          </>
                        )}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-[15px] font-semibold tabular-nums text-slate-900">{formatExactINR(c.amountMinor)}</p>
                      {setDate && (
                        <p className={cn("text-xs tabular-nums", days < 0 ? "font-medium text-amber-600" : days <= 3 ? "font-medium text-slate-600" : "text-slate-400")}>{countdown(days)}</p>
                      )}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
          {subs.length > top && (
            <button type="button" onClick={() => setAll((v) => !v)} className="mt-1 text-xs font-medium text-emerald-700 hover:underline">
              {all ? "Show fewer" : `+${subs.length - top} more`}
            </button>
          )}
        </>
      )}
      {managing && <BillsDialog onClose={() => setManaging(false)} />}
    </ChartCard>
  );
}
