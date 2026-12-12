import { describe, expect, it } from "vitest";
import { servicePaymentIds } from "@/lib/finance/debts";
import type { FinancialEvent } from "@/lib/finance/types";

const base = { createdAt: "", updatedAt: "" };
const service = (id: string, date: string, personId: string, amountMinor: number): FinancialEvent => ({ ...base, id, date, type: "borrow", personId, accountId: "", amountMinor, for: "service", categoryId: "other" });
const loan = (id: string, date: string, personId: string, amountMinor: number): FinancialEvent => ({ ...base, id, date, type: "borrow", personId, accountId: "B", amountMinor });
const pay = (id: string, date: string, personId: string, amountMinor: number): FinancialEvent => ({ ...base, id, date, type: "repayment_made", personId, accountId: "B", amountMinor });

describe("servicePaymentIds", () => {
  it("counts a payment for a service on credit as a bill paid, not a loan paid back", () => {
    const ids = servicePaymentIds([service("s", "2026-10-01", "bithub", 5_000_00), pay("p1", "2026-10-15", "bithub", 2_000_00), pay("p2", "2026-11-01", "bithub", 3_000_00)]);
    expect([...ids].sort()).toEqual(["p1", "p2"]);
  });

  it("leaves paying back borrowed money, or a payment that runs past the service into a loan, as paying back", () => {
    const ids = servicePaymentIds([
      service("s", "2026-10-01", "a", 1_000_00),
      loan("l", "2026-10-02", "a", 1_000_00),
      pay("p1", "2026-10-10", "a", 1_500_00),
      loan("l2", "2026-10-01", "b", 500_00),
      pay("p2", "2026-10-10", "b", 500_00),
    ]);
    expect(ids.size).toBe(0);
  });

  it("matches a service and its payment on the same day", () => {
    expect(servicePaymentIds([pay("p", "2026-10-01", "a", 100_00), service("s", "2026-10-01", "a", 100_00)]).has("p")).toBe(true);
  });
});
