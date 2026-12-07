import { describe, expect, it } from "vitest";
import { lastClose } from "@/lib/stocks/price-cache";

// 3:45 pm India time is 10:15 UTC.
const close = (day: string) => Date.parse(`${day}T10:15:00Z`);

describe("lastClose", () => {
  it("is today's close once the market has shut on a weekday", () => {
    expect(lastClose(Date.parse("2026-12-07T12:00:00Z"))).toBe(close("2026-12-07")); // Monday 5:30 pm IST
  });
  it("is the day before's close in the morning, before the market opens", () => {
    expect(lastClose(Date.parse("2026-12-08T02:00:00Z"))).toBe(close("2026-12-07")); // Tuesday 7:30 am IST
  });
  it("is Friday's close all weekend and on Monday morning", () => {
    expect(lastClose(Date.parse("2026-12-05T06:00:00Z"))).toBe(close("2026-12-04")); // Saturday
    expect(lastClose(Date.parse("2026-12-06T18:00:00Z"))).toBe(close("2026-12-04")); // Sunday 11:30 pm IST
    expect(lastClose(Date.parse("2026-12-07T03:00:00Z"))).toBe(close("2026-12-04")); // Monday 8:30 am IST
  });
});
