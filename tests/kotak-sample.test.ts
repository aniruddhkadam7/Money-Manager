import { describe, expect, it } from "vitest";
import { parseFunds, parseHoldings, parsePositions, parseTrades } from "@/lib/brokers/kotak-neo";

// Kotak Neo's replies in the exact shape it sends them (made-up numbers): a new delivery buy, and an older holding.
describe("a Kotak Neo day, read by the app", () => {
  it("today's trade: a delivery buy of a new stock", () => {
    const { trades, skipped } = parseTrades(
      [{ trdSym: "ITC-EQ", exSeg: "nse_cm", trnsTp: "B", fldQty: 3, avgPrc: "412.35", flDt: "01-Dec-2026", flTm: "11:02:40", prod: "CNC", nOrdNo: "100000000000001", flId: "1000001" }],
      "2026-12-01",
    );
    expect(skipped).toBe(0);
    expect(trades).toEqual([
      { ref: "kotak:100000000000001:1000001", symbol: "ITC", exchange: "NSE", side: "buy", quantity: 3, priceMinor: 41235, date: "2026-12-01", time: "11:02:40", product: "delivery" },
    ]);
  });

  it("today's position: 3 held, bought at ₹412.35", () => {
    const [p] = parsePositions([
      { trdSym: "ITC-EQ", exSeg: "nse_cm", prod: "CNC", flBuyQty: "3", flSellQty: "0", buyAmt: "1237.05", sellAmt: "0.00", cfBuyQty: "0", cfSellQty: "0", cfBuyAmt: "0.00", cfSellAmt: "0.00", multiplier: "1", genNum: "1", genDen: "1", prcNum: "1", prcDen: "1" },
    ]);
    expect(p).toMatchObject({ symbol: "ITC", market: "NSE", product: "CNC", netQty: 3, buyAvgMinor: 41235, realizedMinor: 0 });
  });

  it("a holding from before: what it cost exactly (not a rounded average), and what it's worth", () => {
    const [h] = parseHoldings([{ displaySymbol: "INFY", symbol: "INFY", quantity: 7, averagePrice: 1523.4567, closingPrice: 1500.5, mktValue: 10503.5 }]);
    expect(h).toMatchObject({ symbol: "INFY", quantity: 7, closePriceMinor: 150050, valueMinor: 1050350 });
    // 7 × ₹1,523.4567 = ₹10,664.20 (not 7 × ₹1,523.46 = ₹10,664.22).
    expect(h.costMinor).toBe(1066420);
  });

  it("funds, with Kotak's floating-point noise", () => {
    expect(parseFunds({ Net: "41.07999999999998", MarginUsed: "1237.05", CollateralValue: "0", RmsPayInAmt: "0", RmsPayOutAmt: "0" })).toMatchObject({ availableMinor: 4108, marginUsedMinor: 123705 });
  });
});
