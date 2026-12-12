import { shield } from "../privacy";
import { brandFor } from "./brands";
import { servicePaymentIds } from "./debts";
import { idOf } from "./engine";
import { isCardUpi, paymentMethodOf } from "./payment-method";
import { isAssetAccount, type Account, type Book, type FinancialEvent, type LedgerEntry } from "./types";

/**
 * Plain-language descriptions of events and their effects. This is what makes
 * the ledger trustworthy to a person: opening an event shows exactly what changed.
 */

export type EffectKind = "balance" | "debt" | "owed_to_you" | "you_owe" | "spending" | "income" | "gain";

export interface Effect {
  kind: EffectKind;
  label: string;
  /** Change to the number shown by `label` (e.g. +20,000 to "You owe Rahul"). */
  deltaMinor: number;
}

export interface EntryEffects {
  effects: Effect[];
  /** How this entry changed net worth. Zero for loans, transfers, investing, lending... */
  netWorthDeltaMinor: number;
}

export interface Describer {
  title(event: FinancialEvent): string;
  subtitle(event: FinancialEvent): string;
  effects(entry: LedgerEntry): EntryEffects;
}

/** Words banks add around a shop's name; a description that is only the shop plus these reads as the shop. */
const FILLER = /\b(pay(me|ments?)?|upi|india|internet|technologies|pvt|private|ltd|limited|llp|online|retail)\b/g;

/** "Fli Kart" and "Flipkart Payme" are both Flipkart; "Swiggy Instamart" stays as written. */
export function canonicalShopName(description: string): string | null {
  const brand = brandFor(description);
  if (!brand || brand.subscription) return null;
  const rest = description.toLowerCase().replace(brand.re, " ").replace(FILLER, " ").replace(/[^a-z0-9]/g, "");
  return rest === "" ? brand.name : null;
}

export function makeDescriber(book: Book, categoryName: (id: string) => string): Describer {
  const accounts = new Map<string, Account>(book.accounts.map((a) => [a.id, a]));
  const people = new Map(book.people.map((p) => [p.id, p.name]));
  const acct = (id: string) => accounts.get(id)?.name ?? "a deleted account";
  const who = (id: string) => people.get(id) ?? "someone";
  // Paying for a service taken on credit is paying a bill, not paying someone back.
  const servicePayments = servicePaymentIds(book.events);
  /**
   * "UPI from Kotak Mahindra Bank", "Card · HDFC Credit Card", "from Cash": how it was paid, when the bank line
   * says, then which account. A card or cash account already says how, so it isn't repeated.
   */
  const via = (e: FinancialEvent, id: string, word: "from" | "into") => {
    const account = accounts.get(id);
    const method = paymentMethodOf(e, account);
    // UPI on a credit card (RuPay) says so: "UPI from Kotak Credit Card".
    if (isCardUpi(e, account)) return `UPI ${word} ${acct(id)}`;
    if (!method || account?.type === "credit_card" || account?.type === "cash") return `${word} ${acct(id)}`;
    return `${method} ${word} ${acct(id)}`;
  };
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

  const title = (e: FinancialEvent): string => {
    switch (e.type) {
      case "expense":
        return (e.description && canonicalShopName(e.description)) || e.description || categoryName(e.categoryId);
      case "income":
        return e.description || `${categoryName(e.categoryId)} received`;
      case "transfer": {
        const to = accounts.get(e.toAccountId);
        return to && !isAssetAccount(to.type) ? `Paid ${to.name}` : `Moved to ${acct(e.toAccountId)}`;
      }
      case "lend":
        return `Lent to ${who(e.personId)}`;
      case "borrow":
        return e.for === "service" ? e.description || `Owe ${who(e.personId)}` : e.for === "held" ? `Keeping for ${who(e.personId)}` : `Borrowed from ${who(e.personId)}`;
      case "repayment_received":
        return `${who(e.personId)} paid you back`;
      case "repayment_made":
        return servicePayments.has(e.id) ? `Paid ${who(e.personId)}` : `Paid back ${who(e.personId)}`;
      case "loan_taken":
        return `Loan from ${acct(e.fromAccountId)}`;
      case "emi_payment":
        return `EMI · ${acct(e.toAccountId)}`;
      case "split_expense":
        return e.description || `Split ${categoryName(e.categoryId).toLowerCase()} bill`;
      case "reimbursable_expense":
        return e.description || `${categoryName(e.categoryId)} (to be reimbursed)`;
      case "invest":
        return `Invested in ${acct(e.holdingId)}`;
      case "sell_investment":
        return `Sold ${acct(e.holdingId)}`;
      case "update_valuation":
        return `${acct(e.holdingId)} value updated`;
      case "trade": {
        const product = accounts.get(e.holdingId)?.style === "intraday" ? "MIS" : "CNC";
        return `${e.side === "buy" ? "Bought" : "Sold"} ${e.quantity} ${acct(e.holdingId)} · ${product}`;
      }
    }
  };

  const subtitle = (e: FinancialEvent): string => {
    switch (e.type) {
      case "expense":
        return `${categoryName(e.categoryId)} · ${via(e, e.accountId, "from")}`;
      case "income":
        return `${categoryName(e.categoryId)} · ${via(e, e.accountId, "into")}`;
      case "transfer":
        return cap(via(e, e.fromAccountId, "from"));
      case "lend":
      case "repayment_made":
        if (e.type === "lend" && e.predatesRecords) return "From before you started tracking";
        if (e.type === "repayment_made" && servicePayments.has(e.id)) return `For a service · ${via(e, e.accountId, "from")}`;
        if (e.type === "repayment_made" && e.interestMinor) return `Interest ${formatRupees(e.interestMinor)} · ${via(e, e.accountId, "from")}`;
        return cap(via(e, e.accountId, "from"));
      case "borrow":
      case "repayment_received":
        if (e.type === "borrow" && e.for === "service") return `${categoryName(e.categoryId ?? "other")} · to pay ${who(e.personId)} later`;
        if (e.type === "borrow" && e.predatesRecords) return "From before you started tracking";
        return cap(via(e, e.accountId, "into"));
      case "loan_taken":
        return cap(via(e, e.toAccountId, "into"));
      case "emi_payment":
        return `Principal ${formatRupees(e.amountMinor - e.interestMinor)} · interest ${formatRupees(e.interestMinor)} · ${via(e, e.fromAccountId, "from")}`;
      case "split_expense": {
        const others = e.shares.reduce((t, s) => t + s.amountMinor, 0);
        return `${categoryName(e.categoryId)} · your share ${formatRupees(e.totalMinor - others)} of ${formatRupees(e.totalMinor)}`;
      }
      case "reimbursable_expense":
        return `${who(e.personId)} will reimburse you · ${via(e, e.accountId, "from")}`;
      case "invest":
        return `From ${acct(e.fromAccountId)}`;
      case "sell_investment":
        return `Into ${acct(e.toAccountId)}`;
      case "update_valuation":
        return `Now worth ${formatRupees(e.valueMinor)}`;
      case "trade": {
        const charges = e.chargesMinor > 0 ? ` · charges ${formatRupees(e.chargesMinor)}` : "";
        return `${e.quantity} × ${formatPrice(e.priceMinor)}${charges} · ${e.side === "buy" ? "from" : "into"} ${acct(e.accountId)}`;
      }
    }
  };

  const effects = (entry: LedgerEntry): EntryEffects => {
    const out: Effect[] = [];
    let gain = 0;
    let netWorthDelta = 0;

    for (const p of entry.postings) {
      const id = idOf(p.ledger);
      if (p.ledger.startsWith("acct:")) {
        const a = accounts.get(id);
        if (!a) continue;
        if (isAssetAccount(a.type)) out.push({ kind: "balance", label: a.name, deltaMinor: p.amountMinor });
        else out.push({ kind: "debt", label: `${a.name} (amount owed)`, deltaMinor: -p.amountMinor });
      } else if (p.ledger.startsWith("recv:")) {
        out.push({ kind: "owed_to_you", label: `${who(id)} owes you`, deltaMinor: p.amountMinor });
      } else if (p.ledger.startsWith("pay:")) {
        out.push({ kind: "you_owe", label: `You owe ${who(id)}`, deltaMinor: -p.amountMinor });
      } else if (p.ledger.startsWith("exp:")) {
        out.push({ kind: "spending", label: `${categoryName(id)} spending`, deltaMinor: p.amountMinor });
        netWorthDelta -= p.amountMinor;
      } else if (p.ledger.startsWith("inc:")) {
        out.push({ kind: "income", label: `${categoryName(id)} income`, deltaMinor: -p.amountMinor });
        netWorthDelta -= p.amountMinor;
      } else if (p.ledger.startsWith("gain:")) {
        gain -= p.amountMinor;
        netWorthDelta -= p.amountMinor;
      } else {
        netWorthDelta -= p.amountMinor; // opening-balance equity
      }
    }
    // A stock order's gain is what it booked on closed shares, less its charges.
    const label = entry.kind === "trade" ? (gain > 0 ? "Booked profit (after charges)" : "Charges & booked loss") : gain > 0 ? "Investment gain" : "Investment loss";
    if (gain !== 0) out.push({ kind: "gain", label, deltaMinor: gain });

    return { effects: out, netWorthDeltaMinor: netWorthDelta };
  };

  return { title, subtitle, effects };
}

/** A share price, always with paise as brokers show it: ₹2,850.00. */
export function formatPrice(minor: number): string {
  const text = `₹${(Math.abs(minor) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return shield(minor < 0 ? `−${text}` : text);
}

export function formatRupees(minor: number): string {
  const abs = Math.abs(minor);
  const text = `₹${(abs / 100).toLocaleString("en-IN", { minimumFractionDigits: abs % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
  return shield(minor < 0 ? `−${text}` : text);
}
