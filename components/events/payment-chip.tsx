import { isCardUpi, paymentMethodOf } from "@/lib/finance/payment-method";
import type { Account, FinancialEvent } from "@/lib/finance/types";
import { cn } from "@/lib/utils";

/** How a payment was made, named in full for the chip on an entry. */
export type PaymentKind =
  | "Credit card UPI"
  | "UPI"
  | "Credit card"
  | "Debit card"
  | "NEFT"
  | "IMPS"
  | "RTGS"
  | "ATM"
  | "Auto-debit"
  | "Cheque"
  | "Cash"
  | "Wallet";

/** The chip for an entry, or null when nothing says how it was paid (typed in by hand from a bank account). */
export function paymentKindOf(e: FinancialEvent, account: Pick<Account, "type"> | undefined): PaymentKind | null {
  if (isCardUpi(e, account)) return "Credit card UPI";
  const m = paymentMethodOf(e, account);
  if (!m) return null;
  if (m === "Card") return account?.type === "credit_card" ? "Credit card" : "Debit card";
  return m;
}

/** Each way of paying in its own colour, the same in every list. */
const TONE: Record<PaymentKind, string> = {
  "Credit card UPI": "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
  UPI: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
  "Credit card": "bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-500/15 dark:text-fuchsia-300",
  "Debit card": "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300",
  NEFT: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  IMPS: "bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300",
  RTGS: "bg-yellow-100 text-yellow-800 dark:bg-yellow-500/15 dark:text-yellow-300",
  ATM: "bg-slate-200 text-slate-700 dark:bg-slate-500/20 dark:text-slate-300",
  "Auto-debit": "bg-teal-100 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300",
  Cheque: "bg-stone-200 text-stone-700 dark:bg-stone-500/20 dark:text-stone-300",
  Cash: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  Wallet: "bg-lime-100 text-lime-800 dark:bg-lime-500/15 dark:text-lime-300",
};

export function PaymentChip({ kind, className }: { kind: PaymentKind; className?: string }) {
  return (
    <span
      className={cn("inline-flex shrink-0 translate-y-[-1px] items-center rounded-md px-1.5 py-px align-middle text-[11px] font-semibold leading-4", TONE[kind], className)}
      data-testid="payment-chip"
    >
      {kind}
    </span>
  );
}

/**
 * The account part of an entry's line once the chip says how it was paid: "UPI from Kotak Mahindra Bank" becomes
 * "from Kotak Mahindra Bank", so the method isn't said twice.
 */
export function withoutMethod(subtitle: string): string {
  return subtitle.replace(/\b(UPI|NEFT|IMPS|RTGS|ATM|Card|Auto-debit|Cheque|Wallet) (from|into) /, "$2 ");
}
