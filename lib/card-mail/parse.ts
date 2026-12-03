import { parseStatementDate } from "@/lib/statements/parse-values";

/** How entries made from card alert emails begin their note: a statement links to them on card, amount and day alone. */
export const CARD_ALERT_NOTE = "From card alert email";

/**
 * How an import of card alert emails is named ("Gmail card alerts 3 Dec 2026.csv"). It goes through the same review
 * as a statement, but it isn't the month's statement: it has no bill, so the card's bills leave it out.
 */
export const GMAIL_IMPORT_PREFIX = "Gmail card alerts";
export const isGmailImport = (filename: string | undefined) => !!filename?.startsWith(GMAIL_IMPORT_PREFIX);

/** A card spend read from a bank's alert email. */
export interface CardAlert {
  /** The email's Gmail id: each email is added to your entries once, ever. */
  ref: string;
  /** When it happened (`YYYY-MM-DD`, India time). */
  date: string;
  /** `HH:MM`, when the email prints it. */
  time?: string;
  amountMinor: number;
  /** Who was paid, tidied for showing ("ZOM (UPI)"). */
  merchant: string;
  /** Who was paid exactly as the email prints it ("UPI-K-221738015790-ZOM"): the line's text in the review. */
  narration: string;
  /** The card's last four digits, when the email prints them. */
  cardLast4?: string;
}

/** An email that looks like a card alert but couldn't be read, shown so the format can be taught. */
export interface UnreadAlert {
  ref: string;
  date: string;
  subject: string;
  snippet: string;
  /** Why it wasn't added. */
  reason: string;
}

export type AlertReading =
  | { kind: "spend"; alert: CardAlert }
  /** Not a spend (a payment received, a refund, a declined or failed attempt, an OTP, an offer): left out on purpose. */
  | { kind: "ignored"; reason: string }
  | { kind: "unread"; reason: string };

export interface AlertEmail {
  id: string;
  /** The email's own time (ms), used when the text has no date. */
  receivedAt: number;
  subject: string;
  /** Plain text of the body (HTML already turned into text). */
  text: string;
}

const AMOUNT = /(?:₹|\bINR|\bRs\.?)\s*([\d,]+(?:\.\d{1,2})?)/i;
const CARD = /(?:\b[x*]{1,}\s?|\bending(?:\s+(?:in|with))?\s*(?:[x*]+)?\s*|\bcard\s*(?:no\.?|number)?\s*[:.]?\s*(?:[x*]+)?)(\d{4})\b/i;
const DATE =
  /\b(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)?[ -](?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*[ -,]+\d{2,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]* \d{1,2},? \d{4})\b/i;
const TIME = /\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\s*(am|pm)?\b/i;

/** Words that mean money came in, or nothing was spent: never recorded as a spend. */
const NOT_A_SPEND: { re: RegExp; reason: string }[] = [
  { re: /\b(declined|unsuccessful|failed|was not successful|could not be processed|rejected)\b/i, reason: "A declined or failed attempt" },
  { re: /\b(one[- ]time password|\bOTP\b)/i, reason: "A one-time password" },
  { re: /\b(refund(ed)?|revers(ed|al)|credited (to|on|in)|has been credited|cash ?back credited)\b/i, reason: "Money back to the card" },
  { re: /\b(payment (of .{0,30})?(has been )?received|thank you for (your|the) payment|payment credited)\b/i, reason: "A payment to the card" },
  { re: /\b(statement (is|has been) generated|e-?statement|minimum amount due|payment due date)\b/i, reason: "A statement or bill reminder" },
];

/** Words that say a card was used to pay. */
const SPENT = /\b(spent|used|debited|purchase|transaction (of|for|alert|details)|txn (of|for|alert)|charged|paid|merchant)\b/i;

/** India time (UTC+5:30), as `YYYY-MM-DD`. */
export const indiaDate = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);

const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/** Tidies a merchant as alerts print it ("AMAZON PAY INDIA PRIVA" → "Amazon Pay India Priva"). */
function tidyMerchant(raw: string): string {
  const s = raw
    .replace(/\s+/g, " ")
    .replace(/^[\s:,.-]+|[\s:,.-]+$/g, "")
    .replace(/\s+(?:on|at|dated)$/i, "");
  if (!s) return "";
  // A UPI payment on a RuPay card: Kotak prints "UPI-K-320424159072-WOO", a reference and the payee's first letters.
  // The reference changes every time, so only the payee part is kept: "WOO (UPI)", the same for every payment to them.
  const upi = /^UPI[-\s]?(?:[A-Z][-\s])?\d{6,}[-\s]+(.+)$/i.exec(s);
  if (upi) return `${upi[1].trim().toUpperCase()} (UPI)`;
  return /[a-z]/.test(s) ? s : s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** Where the card was used: "at X on <date>", "towards X", "Merchant Name: X", "Info: X". */
function findMerchant(text: string): { raw: string; name: string } | null {
  const patterns = [
    /\bmerchant(?:\s+name)?\s*[:-]\s*([^\n|]+?)(?:\s{2,}|\n|$|\s+(?:on|date|amount|card)\b)/i,
    /\b(?:info|details)\s*[:-]\s*([^\n|]+?)(?:\s{2,}|\n|$)/i,
    /\b(?:at|towards|to)\s+([A-Za-z0-9][^\n]*?)\s+(?:on|dated|at\s+\d)\s/i,
    /\b(?:at|towards)\s+([A-Za-z0-9][A-Za-z0-9 &'*.\-/]{1,60}?)(?:[.,;]\s|\s*\n|\s*$)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const name = tidyMerchant(m[1]);
    // "at 14:22" or "to your account" aren't merchants.
    if (name && !/^\d/.test(name) && !/^(your|you|the card|kotak|card)\b/i.test(name) && name.length <= 60) {
      return { raw: m[1].replace(/\s+/g, " ").replace(/^[\s:,.-]+|[\s:,.-]+$/g, ""), name };
    }
  }
  return null;
}

/**
 * Reads one alert email. Only spends on a credit card are recorded; payments, refunds, declined attempts and OTPs
 * are left out. A date in the text is used when it's within a few days of the email (otherwise the email's own day).
 */
export function readCardAlert(email: AlertEmail): AlertReading {
  const text = `${email.subject}\n${email.text}`.replace(/ /g, " ").replace(/[ \t]+/g, " ");
  if (!/credit\s*card/i.test(text)) return { kind: "ignored", reason: "Not about a credit card" };
  for (const n of NOT_A_SPEND) if (n.re.test(text)) return { kind: "ignored", reason: n.reason };
  // A transaction alert always names the card; mail without card digits is news or an offer that mentions cards.
  if (!CARD.test(text)) return { kind: "ignored", reason: "No card number in it" };

  const amount = AMOUNT.exec(text);
  const amountMinor = amount ? Math.round(Number(amount[1].replace(/,/g, "")) * 100) : 0;
  if (!amountMinor || !Number.isSafeInteger(amountMinor)) return { kind: "unread", reason: "No amount found" };
  if (!SPENT.test(text)) return { kind: "unread", reason: "Couldn't tell that it was a spend" };

  const received = indiaDate(email.receivedAt);
  // The date printed nearest after the amount is the transaction's; fall back to the first one anywhere.
  const afterAmount = text.slice((amount?.index ?? 0) + (amount?.[0].length ?? 0));
  const printed = DATE.exec(afterAmount) ?? DATE.exec(text);
  const parsed = printed ? parseStatementDate(printed[1].replace(/,/g, " ")) : null;
  const date = parsed && Math.abs(dayNumber(parsed) - dayNumber(received)) <= 5 ? parsed : received;

  const t = TIME.exec(afterAmount);
  let time: string | undefined;
  if (t) {
    let h = +t[1];
    const ap = t[3]?.toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    time = `${String(h).padStart(2, "0")}:${t[2]}`;
  }

  const card = CARD.exec(text);
  const merchant = findMerchant(afterAmount) || findMerchant(text);
  return {
    kind: "spend",
    alert: {
      ref: email.id,
      date,
      ...(time ? { time } : {}),
      amountMinor,
      merchant: merchant?.name || "Card spend",
      narration: merchant?.raw || "Card spend",
      ...(card ? { cardLast4: card[1] } : {}),
    },
  };
}

/** What the bank says is left to spend on a card, at the moment one of its emails was sent. */
export interface CardAvailable {
  cardLast4?: string;
  availableMinor: number;
  /** When the email was sent (ISO time). */
  at: string;
}

const AVAILABLE = /available\s+(?:credit\s+)?(?:limit|balance)\s*(?:is|:|of)?\s*(?:₹|\bINR|\bRs\.?)\s*([\d,]+(?:\.\d{1,2})?)/i;

/**
 * Kotak's card emails end with "Your available credit limit is INR 52,601.89": the bank's own figure for what's left,
 * at the time of the email. Read from any card email that prints it (spends, payments, refunds alike).
 */
export function readCardAvailable(email: AlertEmail): CardAvailable | null {
  const text = `${email.subject}\n${email.text}`.replace(/[ \t]+/g, " ");
  if (!/credit\s*card/i.test(text)) return null;
  const m = AVAILABLE.exec(text);
  if (!m) return null;
  const availableMinor = Math.round(Number(m[1].replace(/,/g, "")) * 100);
  if (!Number.isSafeInteger(availableMinor)) return null;
  const card = CARD.exec(text);
  return { ...(card ? { cardLast4: card[1] } : {}), availableMinor, at: new Date(email.receivedAt).toISOString() };
}
