"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

const TONES = [
  "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  "bg-teal-500/15 text-teal-700 dark:text-teal-300",
  "bg-pink-500/15 text-pink-700 dark:text-pink-300",
  "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
];
const SIZES = {
  lg: "size-11 rounded-[14px] text-sm",
  md: "size-10 rounded-xl text-sm",
  sm: "size-8 rounded-lg text-xs",
  xs: "size-6 rounded-md text-[10px]",
};

/** The symbol as the logo service knows it: no exchange or series suffix. */
export const logoSymbol = (symbol: string) => symbol.trim().toUpperCase().replace(/(-EQ|\.NS|\.BO)$/, "");

/**
 * A company's real logo, found from its stock symbol alone, so any stock you buy shows its logo with nothing to set
 * up. Its initials (in a colour that's always the same for that stock) show while it loads, and stay if it has none.
 */
export function StockLogo({ symbol, size = "md", className }: { symbol: string; size?: keyof typeof SIZES; className?: string }) {
  const sym = logoSymbol(symbol);
  const [state, setState] = useState<{ sym: string; status: "loading" | "ok" | "none" }>({ sym, status: "loading" });
  const status = state.sym === sym ? state.status : "loading";
  const hash = [...sym].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  return (
    <span
      className={cn(
        "relative grid shrink-0 place-items-center overflow-hidden font-bold",
        SIZES[size],
        status === "ok" ? "palette-fixed border border-slate-200/80 bg-white" : TONES[hash % TONES.length],
        className,
      )}
      aria-hidden
    >
      {status !== "ok" && sym.slice(0, 2)}
      {status !== "none" && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={sym}
          src={`/api/stocks/logo?symbol=${encodeURIComponent(sym)}`}
          alt=""
          loading="lazy"
          className={cn("absolute inset-0 h-full w-full object-contain p-1 transition-opacity", status === "ok" ? "opacity-100" : "opacity-0")}
          onLoad={() => setState({ sym, status: "ok" })}
          onError={() => setState({ sym, status: "none" })}
        />
      )}
    </span>
  );
}
