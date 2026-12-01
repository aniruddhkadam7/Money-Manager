"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { daysBetween, formatDisplayDate } from "@/lib/domain/dates";
import { formatPrice } from "@/lib/finance/describe";
import { useKotakPositions } from "@/lib/brokers/kotak-store";
import { buildJournal } from "@/lib/trading/journal";
import { cn } from "@/lib/utils";
import { useEventDialog } from "../events/event-dialog";
import { useFinance } from "../finance-provider";
import { PageTitle } from "../page-title";
import { logoSymbol, StockLogo } from "./stock-logo";
import { SIDE_TONE, signedPrice } from "./trade-form";
import { useLtp } from "./use-ltp";

const tone = (n: number) =>
  n > 0
    ? "text-emerald-600 dark:text-emerald-400"
    : n < 0
      ? "text-rose-600 dark:text-rose-400"
      : "text-muted-foreground";
const pct = (n: number, of: number) =>
  of > 0
    ? ` (${n < 0 ? "−" : "+"}${((Math.abs(n) / of) * 100).toFixed(2)}%)`
    : "";
const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** Where a stock's own page is. */
export function stockHref(symbol: string) {
  return `/investments/stock?s=${encodeURIComponent(logoSymbol(symbol))}`;
}

/** The page for one stock: every order, when, what went in and what came back, and the profit or loss. */
export function StockView() {
  const symbol = logoSymbol(useSearchParams().get("s") ?? "");
  const { status, book, ledger } = useFinance();
  const { openDetail } = useEventDialog();
  const kotak = useKotakPositions();
  const journal = useMemo(() => buildJournal(book, ledger), [book, ledger]);
  const { ltp } = useLtp(symbol ? [symbol] : []);

  if (status === "loading")
    return (
      <div className="h-64 animate-pulse rounded-2xl bg-muted" aria-busy />
    );

  const fills = journal.fills.filter(
    (f) => f.holding.name.toUpperCase() === symbol,
  );
  const positions = journal.positions.filter(
    (p) => p.symbol.toUpperCase() === symbol,
  );
  const trips = journal.roundTrips.filter(
    (t) => t.holding.name.toUpperCase() === symbol,
  );

  const bought = fills.filter((f) => f.event.side === "buy");
  const sold = fills.filter((f) => f.event.side === "sell");
  const investedMinor = bought.reduce((t, f) => t + f.valueMinor, 0);
  const returnedMinor = sold.reduce((t, f) => t + f.valueMinor, 0);
  const chargesMinor = fills.reduce((t, f) => t + f.event.chargesMinor, 0);
  // Profit on the shares sold, after their charges: the sells' own, and the buys' in proportion to the shares sold.
  const boughtQty = bought.reduce((t, f) => t + f.event.quantity, 0);
  const soldQty = sold.reduce((t, f) => t + f.event.quantity, 0);
  const buyCharges = bought.reduce((t, f) => t + f.event.chargesMinor, 0);
  const bookedMinor =
    positions.reduce((t, p) => t + p.realizedGrossMinor, 0) -
    sold.reduce((t, f) => t + f.event.chargesMinor, 0) -
    (boughtQty
      ? Math.round((buyCharges * Math.min(soldQty, boughtQty)) / boughtQty)
      : 0);
  const heldQty = positions.reduce((t, p) => t + p.quantity, 0);
  const heldCost = positions.reduce((t, p) => t + p.openCostMinor, 0);
  const price =
    ltp(symbol) ??
    kotak?.holdings?.find((h) => h.symbol === symbol)?.closePriceMinor ??
    null;
  const worthNow = heldQty && price !== null ? price * heldQty : null;
  const openGain = worthNow !== null ? worthNow - heldCost : null;
  // All of it: what came back plus what's still held, against everything put in, charges included.
  const overall =
    returnedMinor + (worthNow ?? heldCost) - investedMinor - chargesMinor;
  const first = fills[0]?.event.date;
  const last = fills[fills.length - 1]?.event.date;

  return (
    <div
      className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-4 sm:gap-5 [&>*]:min-w-0"
      data-testid="stock-page"
    >
      <PageTitle>{symbol || "Stock"}</PageTitle>

      <section className="rounded-3xl border glass p-4 sm:p-6">
        <div className="flex items-center gap-3">
          <StockLogo symbol={symbol} size="lg" />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-semibold">{symbol}</h1>
            <p className="truncate text-sm text-muted-foreground">
              {heldQty
                ? `${plural(heldQty, "share", "shares")} held`
                : fills.length
                  ? "Not held now"
                  : "No orders yet"}
              {price !== null && ` · ${formatPrice(price)}`}
            </p>
          </div>
        </div>

        {fills.length === 0 || !first || !last ? (
          <p className="mt-4 text-sm text-muted-foreground">
            No orders for {symbol} in your entries yet. Trades in Kotak Neo are
            added by themselves.{" "}
            <Link
              href="/investments"
              className="font-medium text-foreground underline-offset-2 hover:underline"
            >
              Back to Invest
            </Link>
          </p>
        ) : (
          <>
            <p className="mt-4 text-xs text-muted-foreground">
              {heldQty ? "Overall (sold + still held)" : "Overall"}
            </p>
            <p
              className={cn(
                "text-3xl font-semibold tabular-nums",
                tone(overall),
              )}
            >
              {signedPrice(overall)}
              <span className="ml-1 text-base font-medium">
                {pct(overall, investedMinor)}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {first === last
                ? `On ${formatDisplayDate(first)}`
                : `${formatDisplayDate(first)} – ${formatDisplayDate(last)}`}{" "}
              · {plural(fills.length, "order", "orders")}
            </p>

            <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Fig
                label="Put in (bought)"
                value={formatPrice(investedMinor)}
                hint={plural(
                  bought.reduce((t, f) => t + f.event.quantity, 0),
                  "share",
                  "shares",
                )}
              />
              <Fig
                label="Came back (sold)"
                value={sold.length ? formatPrice(returnedMinor) : "—"}
                hint={
                  sold.length
                    ? plural(
                        sold.reduce((t, f) => t + f.event.quantity, 0),
                        "share",
                        "shares",
                      )
                    : "Nothing sold"
                }
              />
              <Fig label="Charges" value={formatPrice(chargesMinor)} />
              <Fig
                label="Booked P&L"
                value={sold.length ? signedPrice(bookedMinor) : "—"}
                hint="on shares sold"
                toneOf={sold.length ? bookedMinor : 0}
              />
              <Fig
                label="Still held"
                value={heldQty ? formatPrice(heldCost) : "—"}
                hint={
                  heldQty
                    ? `${plural(heldQty, "share", "shares")} at cost`
                    : undefined
                }
              />
              <Fig
                label="Worth now"
                value={worthNow !== null ? formatPrice(worthNow) : "—"}
                hint={
                  openGain !== null
                    ? `${signedPrice(openGain)}${pct(openGain, heldCost)}`
                    : undefined
                }
                toneOf={openGain ?? 0}
              />
            </dl>
          </>
        )}
      </section>

      {/* Every order, newest first. */}
      {fills.length > 0 && (
        <section className="rounded-3xl border glass p-4 sm:p-6">
          <h2 className="mb-1 text-base font-semibold">Every order</h2>
          <ul className="divide-y">
            {[...fills].reverse().map((f) => {
              const e = f.event;
              const pnl =
                f.closedQuantity > 0 ? f.grossMinor - e.chargesMinor : null;
              return (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => openDetail(e.id)}
                    className="flex w-full items-center gap-3 rounded-lg py-2.5 text-left hover:bg-muted/40"
                  >
                    <span
                      className={cn(
                        "w-11 shrink-0 rounded px-1.5 py-0.5 text-center text-[10px] font-semibold uppercase",
                        SIDE_TONE[e.side].soft,
                      )}
                    >
                      {e.side}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium tabular-nums">
                        {e.quantity} × {formatPrice(e.priceMinor)}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {formatDisplayDate(e.date)}
                        {e.time && ` · ${e.time.slice(0, 5)}`} ·{" "}
                        {f.holding.style === "intraday"
                          ? "Intraday"
                          : "Delivery"}{" "}
                        · charges {formatPrice(e.chargesMinor)}
                      </span>
                    </span>
                    <span className="shrink-0 text-right tabular-nums">
                      <span className="block text-sm font-semibold">
                        {e.side === "buy" ? "−" : "+"}
                        {formatPrice(f.valueMinor)}
                      </span>
                      {pnl !== null && (
                        <span
                          className={cn("block text-xs font-medium", tone(pnl))}
                        >
                          {signedPrice(pnl)}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Each time in and fully out again, with what it made after charges. */}
      {trips.length > 0 && (
        <section className="rounded-3xl border glass p-4 sm:p-6">
          <h2 className="mb-1 text-base font-semibold">Bought and sold</h2>
          <ul className="divide-y">
            {[...trips].reverse().map((t) => {
              const days = daysBetween(t.openedOn, t.closedOn);
              return (
                <li
                  key={`${t.holding.id}-${t.openedOn}-${t.openedAt ?? ""}-${t.closedOn}-${t.closedAt ?? ""}`}
                  className="flex items-center justify-between gap-3 py-2.5 text-sm"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">
                      {formatDisplayDate(t.openedOn)} →{" "}
                      {formatDisplayDate(t.closedOn)}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {plural(t.maxQuantity, "share", "shares")} ·{" "}
                      {plural(t.orders, "order", "orders")} ·{" "}
                      {days === 0
                        ? "same day"
                        : `held ${plural(days, "day", "days")}`}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "shrink-0 font-semibold tabular-nums",
                      tone(t.netMinor),
                    )}
                  >
                    {signedPrice(t.netMinor)}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function Fig({
  label,
  value,
  hint,
  toneOf = 0,
}: {
  label: string;
  value: string;
  hint?: string;
  toneOf?: number;
}) {
  return (
    <div className="min-w-0 rounded-xl border bg-card px-2.5 py-2">
      <dt className="truncate text-[11px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "truncate text-sm font-semibold tabular-nums",
          toneOf ? tone(toneOf) : "",
        )}
      >
        {value}
      </dd>
      {hint && (
        <dd
          className={cn(
            "truncate text-[11px]",
            toneOf ? tone(toneOf) : "text-muted-foreground",
          )}
        >
          {hint}
        </dd>
      )}
    </div>
  );
}
