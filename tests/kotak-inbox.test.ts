import { describe, expect, it } from "vitest";
import { mergeInbox, parseImported, parseInbox } from "@/lib/brokers/kotak-inbox";
import type { KotakTrade } from "@/lib/brokers/kotak-neo";

const trade = (ref: string, date: string, side: "buy" | "sell" = "buy", time?: string): KotakTrade => ({
  ref,
  symbol: "ITC",
  exchange: "NSE",
  side,
  quantity: 3,
  priceMinor: 41235,
  date,
  ...(time ? { time } : {}),
  product: "delivery",
});

describe("Kotak trades kept so none is lost", () => {
  it("keeps each Kotak trade once, oldest first", () => {
    const day1 = mergeInbox({ trades: [], at: "" }, [trade("kotak:2:b", "2026-12-01", "buy", "14:20:00"), trade("kotak:1:a", "2026-12-01", "buy", "09:30:00")], "2026-12-01", "t1");
    const day2 = mergeInbox(day1, [trade("kotak:2:b", "2026-12-01", "buy", "14:20:00"), trade("kotak:3:c", "2026-12-02", "sell")], "2026-12-02", "t2");
    expect(day2.trades.map((t) => t.ref)).toEqual(["kotak:1:a", "kotak:2:b", "kotak:3:c"]);
    expect(day2.at).toBe("t2");
  });

  it("drops trades older than four months, and anything that isn't a trade", () => {
    const merged = mergeInbox({ trades: [trade("old", "2026-06-01")], at: "" }, [trade("new", "2026-12-01"), { ref: 5 } as unknown as KotakTrade], "2026-12-01");
    expect(merged.trades.map((t) => t.ref)).toEqual(["new"]);
  });

  it("reads what's saved, and survives anything unreadable", () => {
    const saved = JSON.stringify({ trades: [trade("kotak:1:a", "2026-12-01"), { nonsense: true }], at: "x" });
    expect(parseInbox(saved).trades.map((t) => t.ref)).toEqual(["kotak:1:a"]);
    expect(parseInbox("{oops")).toEqual({ trades: [], at: "" });
    expect(parseInbox(null).trades).toEqual([]);
    expect([...parseImported('["a", 3, "b"]')]).toEqual(["a", "b"]);
    expect(parseImported("nope").size).toBe(0);
  });
});
