"use client";

import { useMemo, useState, type PointerEvent } from "react";
import { formatCompactINR, formatExactINR } from "@/lib/charts/format";
import { areaPath, monotonePath } from "@/lib/charts/path";
import { linearScale, nearestIndex, niceTicks } from "@/lib/charts/scale";
import { addDays, daysBetween, formatLongDayMonth } from "@/lib/domain/dates";
import { applyAnchorGapsToSeries } from "@/lib/finance/statement-anchor";
import { balanceSeries, sampleDates } from "@/lib/finance/series";
import { cn } from "@/lib/utils";
import { RangeTabs } from "../charts/primitives";
import { useWidth } from "../charts/use-width";
import { useFinance } from "../finance-provider";
import { useStatementGaps } from "../statements/use-statement-checks";
import { axisLabel, GAIN, LOSS } from "./chart-helpers";
import type { CardPeriod } from "./period";

const HEIGHT = 120;
const PAD = 6;
/** Room on the left for the ₹ amounts of the scale. */
const AXIS = 46;

/** A scale amount, short (₹1.52L, ₹85K) but with enough decimals that neighbouring lines `step` apart differ. */
function axisAmount(minor: number, step: number): string {
  const rupees = Math.abs(minor) / 100;
  const sign = minor < 0 ? "−" : "";
  const [unit, suffix] = rupees >= 1e7 ? [1e7, "Cr"] : rupees >= 1e5 ? [1e5, "L"] : rupees >= 1e3 ? [1e3, "K"] : [1, ""];
  const decimals = Math.min(2, Math.max(0, Math.ceil(-Math.log10(step / 100 / unit) - 1e-9)));
  return `${sign}₹${Number((rupees / unit).toFixed(decimals))}${suffix}`;
}

/**
 * A small line of net worth over a chosen span, under the headline number. It starts from where you stood just
 * before the span (the end of last month for "This month", as the change pill above counts it), so the line, its
 * colour and the pill tell the same story. A ₹ scale with grid lines (₹0 marked) sits on the left, the start and today's
 * values are printed under it, and a tap or hover shows any day.
 */
export function NetWorthSparkline({ firstActivity, period }: { firstActivity: string | null; period: CardPeriod }) {
  const { book, ledger } = useFinance();
  const gaps = useStatementGaps();
  const points = useMemo(() => {
    // The day before the span: its closing net worth is the starting point, so the span's first day's entries show as a move.
    const dates = sampleDates(addDays(period.from, -1), period.to, 60);
    return applyAnchorGapsToSeries(balanceSeries(book, ledger, dates), gaps).map((p) => ({ date: p.date, valueMinor: p.netWorthMinor }));
  }, [book, ledger, period.from, period.to, gaps]);
  if (!firstActivity) return null;
  return <ValueSparkline points={points} period={period} label="Net worth" testId="net-worth-sparkline" />;
}

/** The same line for any figure over the card's span: `points` are its value at the end of each day, oldest first. */
export function ValueSparkline({
  points,
  period,
  label,
  testId,
  change,
}: {
  /** `note`: what the day's value is made of, shown under it on hover ("Cash ₹X · shares ₹Y"). */
  points: { date: string; valueMinor: number; note?: string }[];
  period: CardPeriod;
  label: string;
  testId?: string;
  /** What the colour and the figure above the line go by, when not the value's own change (an investment account's
   *  profit or loss, which money added to it isn't), with its words ("Profit" / "Loss"). */
  change?: { minor: number; up: string; down: string };
}) {
  const { today } = useFinance();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const words = period.words.replace(/^./, (c) => c.toUpperCase());
  const gradient = `spark-fill-${(testId ?? label).replace(/[^a-z0-9]/gi, "")}`;

  const layout = useMemo(() => {
    if (!width || points.length < 2) return null;
    const values = points.map((p) => p.valueMinor);
    // A starting point far from all that follows (a big jump on the span's first day, say) would squash the rest
    // into a flat line: the scale then fits what follows, and the line runs in from the edge (the starting value
    // is still printed under the axis, and shows on hover).
    const rest = values.slice(1);
    const restMin = Math.min(...rest);
    const restMax = Math.max(...rest);
    const away = Math.max(restMin - values[0], values[0] - restMax, 0);
    const offScale = values.length > 2 && away > 2 * Math.max(restMax - restMin, Math.abs(restMax) * 0.005);
    const scaled = offScale ? rest : values;
    const min = Math.min(...scaled);
    const max = Math.max(...scaled);
    const xs = points.map((p) => daysBetween(points[0].date, p.date));
    const x = linearScale(0, xs[xs.length - 1], AXIS, width - PAD);
    // The scale hugs the values (a little room above and below), so a day's move shows as a move and not a flat
    // line: rounding it out to whole amounts left up to half the height empty. Round amounts within it are marked
    // (₹0 among them when crossed).
    const room = max === min ? Math.max(100_00, Math.abs(max) * 0.01) : (max - min) * 0.06;
    const lo = min - room;
    const hi = max + room;
    const inside = niceTicks(lo, hi, 3).filter((v) => v >= lo && v <= hi);
    const ticks = inside.length ? inside : [Math.round((lo + hi) / 2)];
    const y = linearScale(lo, hi, HEIGHT - PAD, PAD);
    const pts = points.map((p, i) => ({ x: x(xs[i]), y: y(p.valueMinor) }));
    // The fill runs to ₹0 when it's on the scale, so money you have and money you're short read differently.
    const baseY = lo <= 0 && hi >= 0 ? y(0) : HEIGHT - PAD;
    const step = ticks.length > 1 ? ticks[1] - ticks[0] : Math.max(1, hi - lo);
    return { xs, x, pts, offScale, ticks: ticks.map((v) => ({ v, y: y(v), label: v === 0 ? "₹0" : axisAmount(v, step) })), baseY };
  }, [points, width]);

  if (points.length < 2) return null;
  const first = points[0];
  const last = points[points.length - 1];
  const delta = change ? change.minor : last.valueMinor - first.valueMinor;
  const color = delta >= 0 ? GAIN : LOSS;
  const shown = hover !== null ? points[hover] : null;
  const span = daysBetween(first.date, last.date);
  const ticks = [first.date, points[Math.floor((points.length - 1) / 2)].date, last.date];
  const dayWords = (d: string) => `${formatLongDayMonth(d)}${d.slice(0, 4) !== today.slice(0, 4) ? ` ${d.slice(0, 4)}` : ""}`;

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!layout) return;
    const box = e.currentTarget.getBoundingClientRect();
    const day = (e.clientX - box.left - AXIS) / Math.max(1, box.width - AXIS - PAD) * layout.xs[layout.xs.length - 1];
    setHover(nearestIndex(layout.xs, day));
  };

  return (
    <div className="mt-4 w-full sm:mt-5 lg:w-80" data-testid={testId}>
      {/* The periods across the full width (the month switcher is in the card's top-right corner). */}
      <div className="mb-3 [&>[role=tablist]]:flex [&>[role=tablist]]:w-full [&_[role=tab]]:flex-auto [&_[role=tab]]:whitespace-nowrap">
        <RangeTabs label={`${label} timeline`} value={period.span} options={period.options} onChange={(v) => { period.setSpan(v); setHover(null); }} />
      </div>
      <div className={cn("mb-1 flex items-baseline justify-between gap-2 text-[11px] tabular-nums text-slate-400", points.some((p) => p.note) && "min-h-[30px]")}>
        {shown ? (
          <>
            <span>
              {shown.date === today ? "Today" : dayWords(shown.date)}
              {shown.note && <span className="block text-[10px] text-slate-400">{shown.note}</span>}
            </span>
            <span className="font-medium text-slate-700">{formatExactINR(shown.valueMinor)}</span>
          </>
        ) : (
          <>
            <span>{words}</span>
            <span className={cn("text-xs", delta > 0 ? "font-medium text-emerald-600" : delta < 0 ? "font-medium text-rose-600" : "text-slate-500")}>
              {delta === 0 ? "No change" : `${delta > 0 ? (change?.up ?? "Up") : (change?.down ?? "Down")} ${formatExactINR(Math.round(Math.abs(delta) / 100) * 100).replace(/\.00$/, "")}`}
            </span>
          </>
        )}
      </div>
      <div ref={ref} className="relative" style={{ height: HEIGHT }}>
        {layout && (
          <svg
            width={width}
            height={HEIGHT}
            className="block touch-pan-y overflow-visible"
            role="img"
            aria-label={`${label}, ${words.toLowerCase()}: from ${formatExactINR(first.valueMinor)} on ${formatLongDayMonth(first.date)} to ${formatExactINR(last.valueMinor)} ${last.date === today ? "today" : `on ${formatLongDayMonth(last.date)}`}.`}
            onPointerMove={onMove}
            onPointerDown={onMove}
            onPointerLeave={() => setHover(null)}
          >
            <defs>
              <clipPath id={`${gradient}-clip`}>
                <rect x={0} y={0} width={width} height={HEIGHT} />
              </clipPath>
              <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={0.18} />
                <stop offset="100%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            </defs>
            {layout.ticks.map(({ v, y, label: tick }) => (
              <g key={v}>
                <line x1={AXIS} x2={width - PAD} y1={y} y2={y} className={v === 0 ? "stroke-slate-400" : "stroke-slate-200"} strokeDasharray={v === 0 ? undefined : "2 4"} strokeWidth={1} />
                <text x={AXIS - 6} y={y} dy="0.32em" textAnchor="end" className={cn("text-[10px] tabular-nums", v === 0 ? "fill-slate-500 font-medium" : "fill-slate-400")}>
                  {tick}
                </text>
              </g>
            ))}
            <g clipPath={`url(#${gradient}-clip)`}>
            <path d={areaPath(layout.pts, layout.baseY)} fill={`url(#${gradient})`} />
            <path d={monotonePath(layout.pts)} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            {hover !== null ? (
              <>
                <line x1={layout.pts[hover].x} x2={layout.pts[hover].x} y1={PAD} y2={HEIGHT - PAD} className="stroke-slate-400" strokeWidth={1} />
                <circle cx={layout.pts[hover].x} cy={layout.pts[hover].y} r={4} fill={color} className="stroke-card" strokeWidth={2} />
              </>
            ) : (
              <circle cx={layout.pts[layout.pts.length - 1].x} cy={layout.pts[layout.pts.length - 1].y} r={3} fill={color} className="stroke-card" strokeWidth={2} />
            )}
            </g>
          </svg>
        )}
      </div>
      {/* Dates along the bottom; under the ends, what it was then and is now. */}
      <div className="mt-1 flex justify-between text-[10px] tabular-nums text-slate-400" style={{ paddingLeft: AXIS - PAD }} aria-hidden>
        {ticks.map((d, i) => (
          <span key={i} className={cn("flex flex-col", i === 2 && "items-end")}>
            <span>{i === 2 && d === today ? "Today" : axisLabel(d, span)}</span>
            {i !== 1 && (
              <span className={cn("text-[11px] font-medium", i === 2 ? "text-slate-700" : "text-slate-500")}>
                {formatCompactINR((i === 0 ? first : last).valueMinor)}
              </span>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}
