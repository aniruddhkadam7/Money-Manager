import { describe, expect, it } from "vitest";
import { DEFAULT_CATEGORIES, DEFAULT_INCOME_CATEGORIES } from "@/lib/domain/categories";
import { buildCommit } from "@/lib/statements/plan";
import { processStatement, setAsideAlertsCoveredBy } from "@/lib/statements/pipeline";
import { emptyImportStore, type ImportRecord } from "@/lib/statements/types";
import { alertsNotOnStatement } from "@/lib/card-mail/record";
import { nodePdfjs } from "./pdf-helpers";
import { isCardUpi } from "@/lib/finance/payment-method";
import { paymentKindOf, withoutMethod } from "@/components/events/payment-chip";
import type { FinancialEvent } from "@/lib/finance/types";
import { looksLikeBankCode, usualParty } from "@/lib/finance/usual-party";
import { bodyText, checkState, connectState, htmlToText, type GmailConfig } from "@/lib/card-mail/gmail";
import { readCardAlert, readCardAvailable, type AlertEmail } from "@/lib/card-mail/parse";
import { availableNow, mergeAvailable } from "@/lib/card-mail/available";
import { CARD_ALERT_NOTE, NO_DIGITS, alertsCsv, cardAccount, gmailImportName } from "@/lib/card-mail/record";
import { isGmailImport } from "@/lib/card-mail/parse";
import { matchExistingEntries } from "@/lib/statements/match";
import type { StatementRow } from "@/lib/statements/types";
import { Scenario, rs } from "./helpers";

/** 2 Dec 2026, 14:00 India time. */
const DEC_2 = Date.parse("2026-12-02T08:30:00Z");
const mail = (text: string, subject = "Transaction alert on your Kotak Credit Card", receivedAt = DEC_2): AlertEmail => ({ id: "m1", receivedAt, subject, text });

describe("reading card alert emails", () => {
  it("reads a 'used for a transaction at … on …' alert", () => {
    const r = readCardAlert(
      mail("Dear Customer, Your Kotak Credit Card XX1234 has been used for a transaction of INR 1,250.00 at SWIGGY on 02-Dec-2026 at 13:45:10. Available limit INR 45,000.00."),
    );
    expect(r).toEqual({ kind: "spend", alert: { ref: "m1", date: "2026-12-02", time: "13:45", amountMinor: rs(1250), merchant: "Swiggy", narration: "SWIGGY", cardLast4: "1234" } });
  });

  it("reads an SMS-style 'spent on … at …' alert, keeping the card's own date", () => {
    const r = readCardAlert(mail("Rs.499.00 spent on Kotak Credit Card x5678 at AMAZON PAY INDIA on 01/12/2026. Avl limit Rs.45,000.00", "Kotak Credit Card"));
    expect(r.kind).toBe("spend");
    if (r.kind !== "spend") return;
    expect(r.alert).toMatchObject({ date: "2026-12-01", amountMinor: rs(499), merchant: "Amazon Pay India", cardLast4: "5678" });
  });

  it("reads a table layout (Merchant Name: …)", () => {
    const r = readCardAlert(mail("Credit Card Transaction Alert\nCard Number: XXXX XXXX XXXX 4321\nAmount: ₹ 2,000.50\nMerchant Name: BIGBASKET\nDate: 02/12/2026", "Kotak Credit Card - Transaction"));
    expect(r.kind).toBe("spend");
    if (r.kind !== "spend") return;
    expect(r.alert).toMatchObject({ amountMinor: 200050, merchant: "Bigbasket", cardLast4: "4321", date: "2026-12-02" });
  });

  it("uses the email's day when the printed date is far off or missing", () => {
    const r = readCardAlert(mail("INR 300.00 spent on your Kotak Credit Card ending 1111 at UBER."));
    expect(r.kind === "spend" && r.alert.date).toBe("2026-12-02");
    expect(r.kind === "spend" && r.alert.merchant).toBe("Uber");
  });

  it("leaves out payments, refunds, declined attempts, OTPs and non-card mail", () => {
    expect(readCardAlert(mail("We have received payment of INR 10,000.00 towards your Kotak Credit Card XX1234. Thank you for your payment.")).kind).toBe("ignored");
    expect(readCardAlert(mail("A refund of INR 499.00 from AMAZON has been credited to your Kotak Credit Card XX1234.")).kind).toBe("ignored");
    expect(readCardAlert(mail("Your transaction of INR 499.00 at AMAZON on Kotak Credit Card XX1234 was declined.")).kind).toBe("ignored");
    expect(readCardAlert(mail("123456 is the OTP for your transaction of INR 499.00 on Kotak Credit Card XX1234")).kind).toBe("ignored");
    expect(readCardAlert(mail("INR 499.00 debited from your savings account", "Kotak Bank account alert")).kind).toBe("ignored");
  });

  it("reads Kotak's real alert (a UPI payment on a RuPay card)", () => {
    const text =
      "Click here for more details\nTransaction Successful.\nINR 1,001 spent at UPI-K-320424159072-WOO on 01/12/26\nat 06:44:12 PM using your Kotak Credit Card x1234.\nYour available credit limit is INR 52,601.89.\nNot you? Click here to block your card immediately";
    const r = readCardAlert(mail(text, "Transaction successful on your Kotak Credit Card x1234", Date.parse("2026-12-01T13:15:00Z")));
    expect(r).toEqual({ kind: "spend", alert: { ref: "m1", date: "2026-12-01", time: "18:44", amountMinor: rs(1001), merchant: "WOO (UPI)", narration: "UPI-K-320424159072-WOO", cardLast4: "1234" } });
  });

  it("ignores Kotak mail that isn't about a card transaction", () => {
    expect(readCardAlert(mail("You now hold a Full KYC Kotak811 a/c. Apply for a credit card today and get INR 500 cashback.", "You have been upgraded to a Full KYC Account")).kind).toBe("ignored");
  });

  it("flags card mail it can't read, so its format can be taught", () => {
    expect(readCardAlert(mail("Something about your Kotak Credit Card XX1234 happened.")).kind).toBe("unread");
  });
});

describe("email bodies", () => {
  it("turns HTML alerts into text", () => {
    expect(htmlToText("<table><tr><td>Amount</td><td>&#8377;&nbsp;1,250.00</td></tr></table><p>at SWIGGY</p>")).toBe("Amount ₹ 1,250.00\nat SWIGGY");
  });

  it("prefers the plain part, else the HTML part", () => {
    const b64 = (s: string) => Buffer.from(s).toString("base64url");
    expect(bodyText({ mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: b64("plain") } }, { mimeType: "text/html", body: { data: b64("<b>html</b>") } }] })).toBe("plain");
    expect(bodyText({ mimeType: "text/html", body: { data: b64("<b>html</b>") } })).toBe("html");
  });
});

describe("connecting Gmail", () => {
  const cfg: GmailConfig = { clientId: "id", clientSecret: "secret", query: "" };
  it("accepts only its own, unexpired state", () => {
    const s = connectState(cfg, 1_000);
    expect(checkState(cfg, s, 2_000)).toBe(true);
    expect(checkState(cfg, s, 1_000 + 11 * 60_000)).toBe(false);
    expect(checkState({ ...cfg, clientSecret: "other" }, s, 2_000)).toBe(false);
    expect(checkState(cfg, `${Date.now() + 60_000}.forged`, 2_000)).toBe(false);
    expect(checkState(cfg, null)).toBe(false);
  });
});

describe("which card an alert is", () => {
  it("is your only card, else the one you chose, else the one named with its digits", () => {
    const s = new Scenario();
    const kotak = s.account({ name: "Kotak Card", type: "credit_card" });
    expect(cardAccount(s.book, {}, "1017")).toBe(kotak.id);
    const hdfc = s.account({ name: "HDFC 9999", type: "credit_card" });
    expect(cardAccount(s.book, {}, "1017")).toBeNull();
    expect(cardAccount(s.book, { "1017": kotak.id }, "1017")).toBe(kotak.id);
    expect(cardAccount(s.book, {}, "9999")).toBe(hdfc.id);
    expect(cardAccount(s.book, {}, undefined)).toBeNull();
    expect(NO_DIGITS).toBe("????");
  });
});

describe("card alerts as an import for review", () => {
  it("writes the new spends as a small statement, oldest first, with the email's own text", () => {
    const csv = alertsCsv([
      { ref: "b", date: "2026-12-01", time: "18:44", amountMinor: rs(1001), merchant: "WOO (UPI)", narration: "UPI-K-320424159072-WOO" },
      { ref: "a", date: "2026-11-30", amountMinor: rs(412.74), merchant: "ZOM (UPI)", narration: 'UPI "K" ZOM' },
    ]);
    expect(csv.split("\n")).toEqual(["Date,Narration,Withdrawal,Deposit", '30/11/2026,"UPI ""K"" ZOM",412.74,', '01/12/2026,"UPI-K-320424159072-WOO",1001.00,']);
  });

  it("names the import so the card's bills leave it out", () => {
    const name = gmailImportName(new Date("2026-12-03T09:00:00Z"), "1234");
    expect(name).toMatch(/^Gmail card alerts x1234 .*\.csv$/);
    expect(isGmailImport(name)).toBe(true);
    expect(isGmailImport("Kotak card Nov.pdf")).toBe(false);
  });
});

describe("the month's statement and spends imported from alerts", () => {
  const setup = (filename: string) => {
    const s = new Scenario();
    const card = s.account({ name: "Kotak Card", type: "credit_card" });
    const e = s.ok({ type: "expense", date: "2026-11-30", accountId: card.id, amountMinor: rs(412.74), categoryId: "food", description: "Zom" });
    const source = { kind: "statement" as const, importId: "g1", rowId: "g1-r", filename, line: 1, narration: "UPI-K-221738015790-ZOM", role: "created" as const };
    s.book = { ...s.book, events: s.book.events.map((x) => (x.id === e.id ? { ...x, sources: [source] } : x)) };
    const row = {
      id: "r1",
      index: 0,
      accountId: card.id,
      direction: "debit",
      amountMinor: rs(412.74),
      transactionDate: "2026-11-30",
      fingerprint: "fp",
      rawDescription: "ZOMATO LIMITED BANGALORE",
      normalizedDescription: "zomato limited bangalore",
      normalized: { counterparty: "Zomato Limited", counterpartyKey: "zomato" },
      status: "auto",
    } as unknown as StatementRow;
    matchExistingEntries([row], s.book, s.ledger, () => "Food");
    return { row, e };
  };

  it("links the statement's line to the alert entry on card, amount and day, though the names differ", () => {
    const { row, e } = setup("Gmail card alerts x1234 3 Dec 2026.csv");
    expect(row.status).toBe("matched_existing");
    expect(row.eventId).toBe(e.id);
  });

  it("a Gmail line finds the statement's entry for the same spend, and shows it as already there", () => {
    const s = new Scenario();
    const card = s.account({ name: "Kotak Card", type: "credit_card" });
    const e = s.ok({ type: "expense", date: "2026-11-30", accountId: card.id, amountMinor: rs(412.74), categoryId: "food", description: "Zomato" });
    const source = { kind: "statement" as const, importId: "st", rowId: "st-r", filename: "Kotak card Dec.pdf", line: 3, narration: "ZOMATO LIMITED BANGALORE", role: "created" as const };
    s.book = { ...s.book, events: s.book.events.map((x) => (x.id === e.id ? { ...x, sources: [source] } : x)) };
    const row = {
      id: "g1", index: 0, accountId: card.id, direction: "debit", amountMinor: rs(412.74), transactionDate: "2026-11-30", fingerprint: "fp",
      rawDescription: "UPI-K-221738015790-ZOM", normalizedDescription: "upi k zom", normalized: { counterparty: "Zom", counterpartyKey: "zom" }, status: "auto",
    } as unknown as StatementRow;
    matchExistingEntries([row], s.book, s.ledger, () => "Food", true);
    expect(row.status).toBe("already_imported");
    expect(row.eventId).toBe(e.id);
  });

  it("still keeps two different statements' lines apart when the names differ", () => {
    expect(setup("Kotak card Oct.pdf").row.status).toBe("auto");
  });

  it("links an entry added by an earlier version (marked in its note)", () => {
    const s = new Scenario();
    const card = s.account({ name: "Kotak Card", type: "credit_card" });
    const e = s.ok({ type: "expense", date: "2026-11-30", accountId: card.id, amountMinor: rs(412.74), categoryId: "food", description: "ZOM (UPI)", note: `${CARD_ALERT_NOTE} (19:24)` });
    const row = {
      id: "r1", index: 0, accountId: card.id, direction: "debit", amountMinor: rs(412.74), transactionDate: "2026-11-30", fingerprint: "fp",
      rawDescription: "ZOMATO LIMITED", normalizedDescription: "zomato limited", normalized: { counterparty: "Zomato Limited", counterpartyKey: "zomato" }, status: "auto",
    } as unknown as StatementRow;
    matchExistingEntries([row], s.book, s.ledger, () => "Food");
    expect(row.eventId).toBe(e.id);
  });
});

describe("importing the statement improves entries made from alerts", () => {
  const run = (categoryId: string, filename = "Gmail card alerts x1234 3 Dec 2026.csv") => {
    const s = new Scenario();
    const card = s.account({ name: "Kotak Card", type: "credit_card" });
    const e = s.ok({ type: "expense", date: "2026-11-30", accountId: card.id, amountMinor: rs(412.74), categoryId, description: "Zom" });
    const source = { kind: "statement" as const, importId: "g1", rowId: "g1-r", filename, line: 1, narration: "UPI-K-221738015790-ZOM", role: "created" as const };
    s.book = { ...s.book, events: s.book.events.map((x) => (x.id === e.id ? { ...x, sources: [source] } : x)) };
    const row = {
      id: "st-r1", importId: "st", index: 0, accountId: card.id, direction: "debit", amountMinor: rs(412.74), transactionDate: "2026-11-30", fingerprint: "fp",
      rawDescription: "ZOMATO LIMITED BANGALORE", normalizedDescription: "zomato limited bangalore", normalized: { counterparty: "Zomato Ltd", counterpartyKey: "zomato" },
      status: "matched_existing", eventId: e.id,
      classification: { source: "rule", eventType: "EXPENSE", category: "Food", merchant: "Zomato", person: null, counterAccountId: null, holding: null, confidence: 0.9, reason: "", alternatives: [] },
    } as unknown as StatementRow;
    const out = buildCommit(s.book, { id: "st", filename: "Kotak card Dec.pdf", accountId: card.id }, [row], { expenseCategories: DEFAULT_CATEGORIES, incomeCategories: DEFAULT_INCOME_CATEGORIES }, s.clock);
    if (!out.ok) throw new Error(JSON.stringify(out.failures));
    return out.book.events.find((x) => x.id === e.id)!;
  };

  it("takes the statement's name, and its category when left as Other", () => {
    const e = run("other");
    expect(e.description).toBe("Zomato");
    expect(e.type === "expense" && e.categoryId).toBe("food");
    expect(e.sources?.length).toBe(2);
  });

  it("keeps a category you chose", () => {
    const e = run("transport");
    expect(e.description).toBe("Zomato");
    expect(e.type === "expense" && e.categoryId).toBe("transport");
  });

  it("leaves entries from other statements as they are", () => {
    expect(run("other", "Kotak card Nov.pdf").description).toBe("Zom");
  });
});

describe("a reason typed for a line", () => {
  it("becomes the entry's note when imported", () => {
    const s = new Scenario();
    const card = s.account({ name: "Kotak Card", type: "credit_card" });
    const row = {
      id: "r1", importId: "g", index: 0, accountId: card.id, direction: "debit", amountMinor: rs(10), transactionDate: "2026-12-01", fingerprint: "fp",
      rawDescription: "UPI-K-1-S KUMAR", normalizedDescription: "s kumar", normalized: { counterparty: "S Kumar", counterpartyKey: "s kumar" },
      status: "auto", note: "  Parking at the mall  ",
      classification: { source: "user", eventType: "EXPENSE", category: "Transport", merchant: "S Kumar", person: null, counterAccountId: null, holding: null, confidence: 1, reason: "", alternatives: [] },
    } as unknown as StatementRow;
    const out = buildCommit(s.book, { id: "g", filename: "Gmail card alerts x1017 3 Dec.csv", accountId: card.id }, [row], { expenseCategories: DEFAULT_CATEGORIES, incomeCategories: DEFAULT_INCOME_CATEGORIES }, s.clock);
    if (!out.ok) throw new Error(JSON.stringify(out.failures));
    const e = out.book.events.at(-1)!;
    expect(e.note).toBe("Parking at the mall");
    expect(e.description).toBe("S Kumar");
  });
});

describe("the card's available limit from its emails", () => {
  const kotak = (text: string, at: string) => ({ id: "m", receivedAt: Date.parse(at), subject: "Transaction successful on your Kotak Credit Card x1017", text });

  it("reads the bank's figure from an alert", () => {
    const r = readCardAvailable(kotak("INR 1,001 spent at UPI-K-1-WOO on 01/12/26 using your Kotak Credit Card x1017.\nYour available credit limit is INR 52,601.89.", "2026-12-01T13:14:00Z"));
    expect(r).toEqual({ cardLast4: "1017", availableMinor: 5_260_189, at: "2026-12-01T13:14:00.000Z" });
    expect(readCardAvailable({ id: "x", receivedAt: 0, subject: "Welcome to 811", text: "Your available balance is INR 500.00" })).toBeNull();
  });

  it("keeps the newest figure for each card", () => {
    const s = new Scenario();
    const card = s.account({ name: "Kotak Card", type: "credit_card" });
    const merged = mergeAvailable(
      {},
      [
        { cardLast4: "1017", availableMinor: rs(53_602.89), at: "2026-11-30T13:54:00.000Z" },
        { cardLast4: "1017", availableMinor: rs(52_601.89), at: "2026-12-01T13:14:00.000Z" },
      ],
      s.book,
      {},
    );
    expect(merged[card.id]).toEqual({ availableMinor: rs(52_601.89), at: "2026-12-01T13:14:00.000Z" });
    expect(mergeAvailable(merged, [{ cardLast4: "1017", availableMinor: 1, at: "2026-11-01T00:00:00.000Z" }], s.book, {})[card.id].availableMinor).toBe(rs(52_601.89));
  });

  it("counts what you've recorded after it: a spend lowers it, a bill payment raises it", () => {
    const s = new Scenario();
    const bank = s.account({ name: "HDFC", type: "bank", openingBalanceMinor: rs(100_000) });
    const card = s.account({ name: "Kotak Card", type: "credit_card" });
    const said = { availableMinor: rs(50_000), at: "2026-12-01T13:14:00.000Z" };
    s.ok({ type: "expense", date: "2026-12-01", accountId: card.id, amountMinor: rs(99), categoryId: "food", description: "same day, already in it" });
    s.ok({ type: "expense", date: "2026-12-02", accountId: card.id, amountMinor: rs(500), categoryId: "food", description: "typed in later" });
    s.ok({ type: "transfer", date: "2026-12-03", fromAccountId: bank.id, toAccountId: card.id, amountMinor: rs(2_000) });
    expect(availableNow(said, s.book, s.ledger, card.id)).toBe(rs(50_000 - 500 + 2_000));
  });
});

describe("who Salary is from", () => {
  it("is the name you've used, preferred over the bank's code", () => {
    const s = new Scenario();
    const bank = s.account({ name: "Kotak", type: "bank" });
    s.ok({ type: "income", date: "2026-09-01", accountId: bank.id, amountMinor: rs(90_000), categoryId: "salary", description: "Ernst Hsbc01100" });
    expect(usualParty(s.book, "income", "salary")).toBe("Ernst Hsbc01100");
    s.ok({ type: "income", date: "2026-10-01", accountId: bank.id, amountMinor: rs(90_000), categoryId: "salary", description: "EY" });
    s.ok({ type: "income", date: "2026-11-01", accountId: bank.id, amountMinor: rs(90_000), categoryId: "salary", description: "Ernst Hsbc01100" });
    expect(usualParty(s.book, "income", "salary")).toBe("EY");
    expect(looksLikeBankCode("Ernst Hsbc01100")).toBe(true);
    expect(looksLikeBankCode("EY")).toBe(false);
  });

  it("names a salary line from the statement by your name for the payer", () => {
    const s = new Scenario();
    const bank = s.account({ name: "Kotak", type: "bank" });
    s.ok({ type: "income", date: "2026-11-01", accountId: bank.id, amountMinor: rs(90_000), categoryId: "salary", description: "EY" });
    const row = {
      id: "r1", importId: "st", index: 0, accountId: bank.id, direction: "credit", amountMinor: rs(96_242), transactionDate: "2026-12-01", fingerprint: "fp",
      rawDescription: "NEFT ERNST HSBC01100", normalizedDescription: "ernst hsbc01100", normalized: { counterparty: "Ernst Hsbc01100", counterpartyKey: "ernst hsbc01100" },
      status: "auto",
      classification: { source: "rule", eventType: "INCOME", category: "Salary", merchant: "Ernst Hsbc01100", person: null, counterAccountId: null, holding: null, confidence: 0.9, reason: "", alternatives: [] },
    } as unknown as StatementRow;
    const out = buildCommit(s.book, { id: "st", filename: "Kotak Dec.pdf", accountId: bank.id }, [row], { expenseCategories: DEFAULT_CATEGORIES, incomeCategories: DEFAULT_INCOME_CATEGORIES }, s.clock);
    if (!out.ok) throw new Error(JSON.stringify(out.failures));
    expect(out.book.events.at(-1)!.description).toBe("EY");
  });
});

describe("UPI paid from a credit card", () => {
  it("is told apart from bank UPI and from a card swipe", () => {
    const src = (narration: string) => [{ kind: "statement" as const, importId: "i", rowId: "r", filename: "f", line: 1, narration, role: "created" as const }];
    const card = { type: "credit_card" as const };
    const bank = { type: "bank" as const };
    const e = (narration: string) => ({ id: "e", type: "expense", date: "2026-12-01", accountId: "a", amountMinor: 1, categoryId: "food", sources: src(narration), createdAt: "", updatedAt: "" }) as unknown as FinancialEvent;
    expect(isCardUpi(e("UPI-K-221738015790-ZOM"), card)).toBe(true);
    expect(isCardUpi(e("UPI/ZOMATO/ybl"), bank)).toBe(false);
    expect(isCardUpi(e("AMAZON PAY INDIA"), card)).toBe(false);
  });
});

describe("the payment chip", () => {
  const e = (narration?: string) =>
    ({ id: "e", type: "expense", date: "2026-12-01", accountId: "a", amountMinor: 1, categoryId: "food", sources: narration ? [{ kind: "statement", importId: "i", rowId: "r", filename: "f", line: 1, narration, role: "created" }] : undefined, createdAt: "", updatedAt: "" }) as unknown as FinancialEvent;
  it("names how it was paid in full", () => {
    expect(paymentKindOf(e("UPI-K-221738015790-ZOM"), { type: "credit_card" })).toBe("Credit card UPI");
    expect(paymentKindOf(e(), { type: "credit_card" })).toBe("Credit card");
    expect(paymentKindOf(e("UPI/ZOMATO/ybl"), { type: "bank" })).toBe("UPI");
    expect(paymentKindOf(e("NEFT HSBC ERNST"), { type: "bank" })).toBe("NEFT");
    expect(paymentKindOf(e("POS 4321 DMART"), { type: "bank" })).toBe("Debit card");
    expect(paymentKindOf(e(), { type: "bank" })).toBeNull();
  });
  it("leaves only the account on the line", () => {
    expect(withoutMethod("Food · UPI from Kotak Mahindra Bank")).toBe("Food · from Kotak Mahindra Bank");
    expect(withoutMethod("Salary · NEFT into Kotak")).toBe("Salary · into Kotak");
    expect(withoutMethod("Food · from Kotak Card")).toBe("Food · from Kotak Card");
  });
});

describe("the card statement after Gmail entries", () => {
  it("links, asks about, adds and flags the right lines", async () => {
    const s = new Scenario();
    const card = s.account({ name: "Kotak Card", type: "credit_card" });
    const gmail = "Gmail card alerts x1017 3 Dec 2026.csv";
    const fromAlert = (date: string, amount: number, description: string) => {
      const e = s.ok({ type: "expense", date, accountId: card.id, amountMinor: rs(amount), categoryId: "other", description });
      const source = { kind: "statement" as const, importId: "g1", rowId: `g-${e.id}`, filename: gmail, line: 1, narration: `UPI-K-1-${description.toUpperCase()}`, role: "created" as const };
      s.book = { ...s.book, events: s.book.events.map((x) => (x.id === e.id ? { ...x, sources: [source] } : x)) };
      return e;
    };
    const zom = fromAlert("2026-11-30", 412.74, "Zom");
    const rac = fromAlert("2026-11-29", 1182, "Rac");
    const gone = fromAlert("2026-12-01", 500, "Woo");

    const csv = ["Date,Narration,Withdrawal,Deposit", '30/11/2026,"ZOMATO LIMITED BANGALORE",412.74,', '02/12/2026,"RAC MOTORS PUNE",1182.00,', '03/12/2026,"GST ON FUEL SURCHARGE",18.00,'].join("\n");
    let n = 0;
    const out = await processStatement(
      { data: new TextEncoder().encode(csv), filename: "kotak-card-dec.csv", accountId: card.id, book: s.book, store: emptyImportStore(), categories: { expenseCategories: DEFAULT_CATEGORIES, incomeCategories: DEFAULT_INCOME_CATEGORIES }, useAi: false },
      { pdfjs: await nodePdfjs(), now: () => "2026-12-26T10:00:00Z", newId: () => `s${++n}` },
    );
    const row = (text: string) => out.store.rows.find((r) => r.rawDescription.includes(text))!;
    expect(row("ZOMATO").status).toBe("matched_existing");
    expect(row("ZOMATO").eventId).toBe(zom.id);
    expect(row("RAC").status).toBe("possible_duplicate"); // three days apart: you decide
    expect(row("RAC").match?.eventId).toBe(rac.id);
    expect(row("GST").eventId).toBeUndefined(); // a new charge, not from any alert

    const linked = new Set(out.store.rows.flatMap((r) => [r.eventId, r.match?.eventId]).filter((x): x is string => !!x));
    expect(alertsNotOnStatement(s.book, out.record, linked, new Set()).map((e) => e.id)).toEqual([gone.id]);
    expect(alertsNotOnStatement(s.book, out.record, linked, new Set([gone.id]))).toEqual([]);
  });

  it("sets aside Gmail lines still waiting for the statement's days", () => {
    const store = emptyImportStore();
    const gmailRecord = { id: "g", filename: "Gmail card alerts x1017 1 Dec.csv", accountId: "card", status: "REVIEW_REQUIRED" } as unknown as ImportRecord;
    const r = (id: string, date: string, status: StatementRow["status"]) => ({ id, importId: "g", accountId: "card", transactionDate: date, status }) as unknown as StatementRow;
    const next = setAsideAlertsCoveredBy(
      { ...store, imports: [gmailRecord], rows: [r("a", "2026-11-30", "review"), r("b", "2026-12-28", "review"), r("c", "2026-11-29", "imported")] },
      { id: "st", accountId: "card", filename: "kotak-card-dec.pdf", periodStart: "2026-11-27", periodEnd: "2026-12-26" },
      "2026-12-26T10:00:00Z",
    );
    expect(next.rows.map((x) => [x.id, x.status])).toEqual([["a", "skipped"], ["b", "review"], ["c", "imported"]]);
  });
});
