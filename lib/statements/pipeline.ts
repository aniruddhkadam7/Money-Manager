import { isGmailImport } from "@/lib/card-mail/parse";
import type { Category } from "@/lib/domain/types";
import { bankBrandFor } from "@/lib/finance/bank-logos";
import { formatRupees } from "@/lib/finance/describe";
import { buildLedger } from "@/lib/finance/engine";
import { statementBalanceAt } from "@/lib/finance/statement-anchor";
import { STATEMENT_ACCOUNT_TYPES, type Book, type EventDraft, type Ledger } from "@/lib/finance/types";
import { classifyWithAi, type AiOptions, type AiOutcome } from "./ai";
import { readCardBill, type CardBill } from "./card-bill";
import { readCardNumber } from "./mask";
import { settleCardPayments } from "./card-payments";
import { detectDuplicatesWithinStatement } from "./dedupe";
import { fileHash } from "./fingerprint";
import { matchExistingEntries, matchPreviousImports } from "./match";
import { extractPdfText, type ExtractedPdf, type PdfjsLike } from "./pdf";
import { detectFormat, parseCsv, readWorkbook, tableToPages } from "./tabular";
import { missingInfo, resolveCategoryId, type CommitOutcome, type PlanContext } from "./plan";
import { BLOCKING, reconcile } from "./reconcile";
import { buildRows } from "./rows";
import { classifyByRules, applyUserRule, fallbackClassification, gate, learnRule, relationships, ruleKey, type RuleContext } from "./rules";
import { readBank } from "./bank";
import { buildLines, parseStatementItems } from "./table-parser";
import {
  PERSON_EVENTS,
  StatementError,
  type Classification,
  type ImportCounts,
  type ImportRecord,
  type Reconciliation,
  type ImportSettings,
  type ImportStatus,
  type ImportStoreData,
  type StatementEventType,
  type StatementRow,
  type TextItem,
} from "./types";

/* ---------------- Progress ---------------- */

export type Stage = "reading" | "ocr" | "parsing" | "checking" | "matching" | "classifying" | "ai" | "saving";
export interface Progress {
  stage: Stage;
  /** 0..1 for the whole run. */
  fraction: number;
  label: string;
}

const STAGE_LABEL: Record<Stage, string> = {
  reading: "Reading the file",
  ocr: "Reading scanned pages",
  parsing: "Finding transactions",
  checking: "Checking the totals",
  matching: "Looking for duplicates and existing entries",
  classifying: "Classifying",
  ai: "Asking AI about the unclear ones",
  saving: "Saving",
};

/* ---------------- Environment ---------------- */

export interface PipelineEnv {
  pdfjs: PdfjsLike;
  /** Reads scanned pages (browser: render to canvas + Tesseract). Returns the words found, per page number. */
  ocr?: (pdf: ExtractedPdf, onPage: (done: number, total: number) => void) => Promise<Map<number, TextItem[]>>;
  /** Reads a photo or screenshot of a statement (browser: Tesseract). */
  ocrImage?: (image: Uint8Array) => Promise<TextItem[]>;
  ai?: (rows: StatementRow[], opts: AiOptions) => Promise<AiOutcome>;
  now: () => string;
  newId: () => string;
}

export interface ProcessInput {
  data: Uint8Array;
  filename: string;
  accountId: string;
  password?: string;
  book: Book;
  store: ImportStoreData;
  categories: PlanContext;
  /** Call with progress; may be called often. */
  onProgress?: (p: Progress) => void;
  useAi?: boolean;
  signal?: AbortSignal;
  /** Makes a new account for a statement from a bank or account you haven't added yet; returns it (null if not). */
  createAccount?: (input: { name: string; type: "bank" | "credit_card" }) => Book["accounts"][number] | null;
}

export interface ProcessResult {
  record: ImportRecord;
  rows: StatementRow[];
  /** The store with this import added (and any earlier FAILED attempt at the same file removed). */
  store: ImportStoreData;
}

export const emptyCounts = (): ImportCounts => ({
  transactions: 0, imported: 0, matchedExisting: 0, alreadyImported: 0, duplicates: 0, possibleDuplicates: 0,
  auto: 0, autoFlagged: 0, review: 0, skipped: 0, errors: 0,
});

export function countsOf(rows: StatementRow[]): ImportCounts {
  const c = emptyCounts();
  c.transactions = rows.length;
  for (const r of rows) {
    switch (r.status) {
      case "imported": c.imported++; break;
      case "matched_existing": c.matchedExisting++; break;
      case "already_imported": c.alreadyImported++; break;
      case "possible_duplicate": c.possibleDuplicates++; break;
      case "auto": c.auto++; break;
      case "auto_flagged": c.autoFlagged++; break;
      case "review": c.review++; break;
      case "skipped": if (r.match?.kind === "in_statement_duplicate") c.duplicates++; else c.skipped++; break;
      case "failed": c.errors++; break;
    }
  }
  return c;
}

/** Rows the person still has to settle. */
export const needsDecision = (r: StatementRow) => r.status === "review" || r.status === "possible_duplicate";

export interface Readiness {
  ready: boolean;
  blockers: string[];
  /** Only undecided lines stand in the way, so the lines already settled can be imported now. */
  canImportReady: boolean;
}

export function readiness(record: ImportRecord, rows: StatementRow[]): Readiness {
  const blockers: string[] = [];
  const open = rows.filter(needsDecision).length;
  if (open > 0) blockers.push(`${open} ${open === 1 ? "line needs" : "lines need"} your decision`);
  if (record.reconciliation && !record.reconciliation.ok && !record.reconciliationOverride) {
    blockers.push(record.reconciliation.verifiable ? "The statement's totals don't add up" : "The statement's totals couldn't be verified");
  }
  if (rows.some((r) => r.status === "failed")) blockers.push("Some lines failed to import");
  const ready = blockers.length === 0;
  const onlyDecisions = open > 0 && blockers.length === 1;
  return { ready, blockers, canImportReady: ready || (onlyDecisions && rows.some((r) => r.status === "auto" || r.status === "auto_flagged")) };
}

/** Lines that still have something to do before the statement is finished. */
const WAITING: StatementRow["status"][] = ["review", "possible_duplicate", "auto", "auto_flagged", "failed"];

/** The import's status follows from its rows and checks; IMPORTED and FAILED are final. */
export function statusFor(record: ImportRecord, rows: StatementRow[]): ImportStatus {
  if (record.status === "IMPORTED" || record.status === "FAILED") return record.status;
  // Reopened after its import for a skipped line, and that line was skipped again: nothing left to add.
  if (record.importedAt && rows.every((r) => !WAITING.includes(r.status) && !(r.status === "matched_existing" && r.decision?.by === "user" && r.decision.at > record.importedAt!))) return "IMPORTED";
  return readiness(record, rows).ready ? "READY_TO_IMPORT" : "REVIEW_REQUIRED";
}

export function refreshRecord(record: ImportRecord, rows: StatementRow[]): ImportRecord {
  const next = { ...record, counts: countsOf(rows) };
  return { ...next, status: statusFor(next, rows) };
}

/* ---------------- Classification and gating ---------------- */

export function ruleContext(book: Book, store: Pick<ImportStoreData, "rules">): RuleContext {
  const ledger = buildLedger(book);
  const has = (id: string) => book.accounts.some((a) => a.id === id);
  return {
    userRules: store.rules,
    people: book.people,
    relationships: relationships(book, ledger),
    accountIds: {
      cash: has("account-cash") ? "account-cash" : book.accounts.find((a) => a.type === "cash")?.id,
      creditCard: has("account-credit") ? "account-credit" : book.accounts.find((a) => a.type === "credit_card")?.id,
      loan: book.accounts.find((a) => a.type === "loan")?.id,
      broker: book.accounts.find((a) => a.type === "bank" && /^kotak neo$/i.test(a.name.trim()))?.id,
    },
  };
}

const sameReading = (a: Classification, b: Classification) =>
  a.eventType === b.eventType && (a.eventType !== "EXPENSE" && a.eventType !== "INCOME" ? true : (a.category ?? "").toLowerCase() === (b.category ?? "").toLowerCase());

/**
 * A keyword rule and the AI read the same line. When they agree, the stronger of the two stands. When the AI
 * disagrees with words to back it, nobody guesses: the line goes to the person with both readings offered.
 * An AI answer without evidence never overrides a rule.
 */
export function combineOpinions(rule: Classification, ai: Classification, reviewThreshold: number): Classification {
  if (sameReading(rule, ai)) return { ...rule, confidence: Math.max(rule.confidence, ai.confidence), reason: `${rule.reason} The AI read it the same way.` };
  if (ai.confidence < reviewThreshold) return rule;
  return {
    ...rule,
    confidence: Math.min(rule.confidence, reviewThreshold - 0.01),
    reason: `Two readings: ${rule.reason} The AI thinks ${ai.eventType.toLowerCase().replace(/_/g, " ")}${ai.category ? ` · ${ai.category}` : ""}: ${ai.reason}`,
    alternatives: [ai.eventType, ...rule.alternatives.filter((t) => t !== ai.eventType)],
  };
}

// "Cr" counts only as a trailing marker: inside a narration it's usually part of a cut-off merchant name
// ("STR WBERRY DELIGH CR Restaurants").
const CARD_CREDIT = /\b(payment received|payment recd|thank you|autopay|auto debit|bill ?desk|bbps|neft|imps|upi payment|refund|reversal|reversed|cashback|cash back|credit adj\w*|chargeback)\b|\bcr\.?$/i;
const UNSURE_DIRECTION = /^Direction (could not be determined|inferred from the wording)/;

type CardLine = { rawDescription: string; debitMinor: number; creditMinor: number; confidence: number; warnings: string[] };

/** Settles the direction of card-statement lines the table itself didn't mark; returns those lines' indexes. */
export function readAsCardStatement(parsed: { rows: CardLine[] }): number[] {
  const guessed: number[] = [];
  for (const [i, r] of parsed.rows.entries()) {
    const unsure = r.warnings.findIndex((w) => UNSURE_DIRECTION.test(w));
    if (unsure < 0) continue;
    guessed.push(i);
    const amount = r.debitMinor || r.creditMinor;
    const credit = CARD_CREDIT.test(r.rawDescription);
    r.debitMinor = credit ? 0 : amount;
    r.creditMinor = credit ? amount : 0;
    r.warnings.splice(unsure, 1);
    // Only the direction was in doubt; anything else wrong with the line keeps its own warning and score.
    if (r.warnings.length === 0) r.confidence = Math.max(r.confidence, 0.9);
  }
  return guessed;
}

/**
 * A card statement prints no running balance, but its bill adds up: owed before + purchases − payments and
 * refunds = total due. When it doesn't, and turning round exactly one line whose direction was only guessed
 * closes the gap, that line is turned round (a purchase read as a refund counts twice against the bill).
 * The check then stands in for the balance check a card statement can't have; a gap left over blocks the
 * import until it's looked at, so a misread line can't slip into the card's balance unnoticed.
 */
export function checkCardBill(
  parsed: { rows: CardLine[] },
  guessed: number[],
  bill: { previousMinor?: number; previousFrom: "statement" | "last bill" | "your entries"; totalDueMinor?: number },
  reconciliation: Reconciliation,
): Reconciliation {
  const { previousMinor, totalDueMinor } = bill;
  if (previousMinor === undefined || totalDueMinor === undefined) return reconciliation;
  const rows = parsed.rows;
  const lines = () => rows.reduce((t, r) => t + r.debitMinor - r.creditMinor, 0);
  let gap = totalDueMinor - (previousMinor + lines());
  if (gap !== 0 && gap % 2 === 0) {
    const half = Math.abs(gap) / 2;
    // Bill higher than the lines: a "refund" is really a purchase; lower: a "purchase" is really a credit.
    const fits = guessed.filter((i) => (gap > 0 ? rows[i].creditMinor : rows[i].debitMinor) === half);
    if (fits.length === 1) {
      const r = rows[fits[0]];
      [r.debitMinor, r.creditMinor] = [r.creditMinor, r.debitMinor];
      r.warnings.push(`Read as ${gap > 0 ? "a purchase" : "a payment or refund"} so the lines add up to the bill's total due.`);
      gap = 0;
    }
  }
  const totalDebitsMinor = rows.reduce((t, r) => t + r.debitMinor, 0);
  const totalCreditsMinor = rows.reduce((t, r) => t + r.creditMinor, 0);
  const issues = reconciliation.issues.filter((i) => i.kind !== "no_totals");
  if (gap !== 0) {
    issues.push({
      kind: "balance_mismatch",
      message:
        `Owed before ${formatRupees(previousMinor)} (${bill.previousFrom}) + purchases ${formatRupees(totalDebitsMinor)} − payments and refunds ${formatRupees(totalCreditsMinor)} ` +
        `= ${formatRupees(totalDueMinor - gap)}, but the bill's total due is ${formatRupees(totalDueMinor)} (${formatRupees(Math.abs(gap))} ${gap > 0 ? "higher" : "lower"}). ` +
        `A line may be missing or read the wrong way round.`,
    });
  }
  return {
    ...reconciliation,
    ok: !issues.some((i) => BLOCKING.includes(i.kind)),
    verifiable: true,
    openingMinor: previousMinor,
    totalDebitsMinor,
    totalCreditsMinor,
    expectedClosingMinor: totalDueMinor - gap,
    actualClosingMinor: totalDueMinor,
    differenceMinor: gap,
    issues,
  };
}

export const CARD_CHECK_VERSION = 1;

/**
 * Card statements imported before the bill check: a line whose direction today's reading disagrees with, and
 * whose turning round makes the lines add up to the bill exactly, was misread. Its line is put right, and a
 * purchase that was entered as a payment to the card becomes the purchase. Each statement is checked once.
 */
export function recheckCardImports(store: ImportStoreData, book: Book, ctx: PlanContext): { store: ImportStoreData; fixes: { eventId: string; draft: EventDraft }[] } {
  const ledger = buildLedger(book);
  const fixes: { eventId: string; draft: EventDraft }[] = [];
  let rows = store.rows;
  const imports = store.imports.map((record) => {
    if (record.status !== "IMPORTED" || (record.cardChecked ?? 0) >= CARD_CHECK_VERSION) return record;
    const card = book.accounts.find((a) => a.id === record.accountId);
    if (card?.type !== "credit_card") return record;
    const done = { ...record, cardChecked: CARD_CHECK_VERSION };
    const lines = rows.filter((r) => r.importId === record.id);
    const { previousMinor } = owedBefore(record.cardBill, record.periodStart, card.id, store.imports, book, ledger);
    const due = record.cardBill?.totalDueMinor;
    if (previousMinor === undefined || due === undefined) return done;
    const gap = due - (previousMinor + lines.reduce((t, r) => t + r.debitMinor - r.creditMinor, 0));
    if (gap === 0 || gap % 2 !== 0) return done;
    const fits = lines.filter(
      (r) => r.amountMinor * 2 === Math.abs(gap) && r.direction === (gap > 0 ? "credit" : "debit") && CARD_CREDIT.test(r.rawDescription) === (gap < 0),
    );
    if (fits.length !== 1) return done;
    const row = fits[0];
    const direction = row.direction === "credit" ? "debit" : "credit";
    const note = `Read as ${direction === "debit" ? "a purchase" : "a payment or refund"} so the lines add up to the bill's total due.`;
    const fixed: StatementRow = {
      ...row,
      direction,
      debitMinor: row.creditMinor,
      creditMinor: row.debitMinor,
      rawData: { ...row.rawData, warnings: [...row.rawData.warnings, note] },
    };
    rows = rows.map((r) => (r.id === row.id ? fixed : r));
    // A purchase entered as money paid into the card becomes the purchase it was.
    const event = row.eventId ? book.events.find((e) => e.id === row.eventId) : undefined;
    if (event?.type === "transfer" && event.toAccountId === card.id && direction === "debit") {
      const category = classifyByRules(fixed, ruleContext(book, store))?.category;
      fixes.push({
        eventId: event.id,
        draft: { type: "expense", date: event.date, description: event.description, accountId: card.id, amountMinor: event.amountMinor, categoryId: resolveCategoryId(ctx, "expense", category) },
      });
    }
    return done;
  });
  return { store: { ...store, imports, rows }, fixes };
}

/** What was owed on the card when the statement began: printed on it, else the last bill, else the app's entries. */
function owedBefore(
  bill: CardBill | undefined,
  periodStart: string | undefined,
  card: string,
  imports: ImportRecord[],
  book: Book,
  ledger: Ledger,
): { previousMinor?: number; previousFrom: "statement" | "last bill" | "your entries" } {
  if (bill?.previousBalanceMinor !== undefined) return { previousMinor: bill.previousBalanceMinor, previousFrom: "statement" };
  if (!periodStart) return { previousFrom: "statement" };
  const dayBefore = new Date(Date.parse(`${periodStart}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  // The statement just before this one: its bill is what this one starts from.
  const last = imports
    .filter((i) => i.accountId === card && i.status === "IMPORTED" && i.cardBill?.totalDueMinor !== undefined && i.periodEnd && i.periodEnd < periodStart)
    .sort((a, b) => (a.periodEnd! < b.periodEnd! ? 1 : -1))[0];
  if (last && Date.parse(periodStart) - Date.parse(last.periodEnd!) <= 7 * 86_400_000) return { previousMinor: last.cardBill!.totalDueMinor, previousFrom: "last bill" };
  return { previousMinor: -statementBalanceAt(book, ledger, card, dayBefore), previousFrom: "your entries" };
}

// Phrases only a card statement prints (a bank statement may mention "credit card" in a bill-payment line).
const CARD_WORDS = /\b(credit card statement|card statement|minimum amount due|min\.? amt\.? due|total amount due|payment due date|available credit limit|total credit limit|credit limit)\b/i;
/** A masked 16-digit card number as a file name: "94XXXXXXXXXX76.pdf", "4375-XXXX-XXXX-1234.pdf". */
const CARD_FILENAME = /^\d{2,6}[-\s]?[xX*]{4,}[-\s]?[xX*\d-]*\d{2,4}\.\w+$/;

/** A running balance on most lines, and nothing that says "card statement": a bank account statement. */
export function looksLikeBankStatement(rows: { balanceMinor?: number }[], cardStatement: boolean): boolean {
  if (cardStatement || rows.length === 0) return false;
  return rows.filter((r) => r.balanceMinor !== undefined).length / rows.length >= 0.6;
}

/** Does this read like a credit card statement rather than a bank statement? */
export function looksLikeCardStatement(filename: string, text = ""): boolean {
  return CARD_FILENAME.test(filename.trim()) || CARD_WORDS.test(text);
}

/** Status a classified row earns. Anything unreadable, unsupported or missing details goes to review regardless of confidence. */
export function statusForClassification(row: StatementRow, c: Classification, book: Book, settings: ImportSettings): StatementRow["status"] {
  if (row.extractionConfidence < 0.6) return "review";
  if (missingInfo(row, c, book)) return "review";
  return gate(c, settings.autoThreshold, settings.reviewThreshold);
}

function describeReason(row: StatementRow, c: Classification, book: Book, settings: ImportSettings): string {
  const missing = missingInfo(row, c, book);
  if (missing) return missing;
  if (row.extractionConfidence < 0.6) return "This line was hard to read from the PDF. Check the amount and date.";
  return c.confidence < settings.reviewThreshold ? c.reason : "";
}
export { describeReason };

/* ---------------- Processing ---------------- */

const pageProgress = (done: number, total: number, from: number, to: number) => from + (to - from) * (total ? done / total : 1);

/** The account choice that means "work it out from the statement". */
export const AUTO_ACCOUNT = "auto";

/**
 * Which account a statement belongs to, from what it says: the account it went to last time for this
 * bank and number (or this number under any bank name); else one whose name carries the statement's last four digits or bank; else, by kind,
 * the credit card for a card statement or the main bank account for anything else. An account named
 * after a different bank (or any bank, when the statement doesn't say which) is never a fallback:
 * better to ask than to file a Kotak statement under "HDFC Bank".
 */
/** A broker's trading account (Kotak Neo): its balance comes from the broker, never from a bank statement. */
const isBrokerAccount = (a: Book["accounts"][number]) => /^kotak\s*neo$/i.test(a.name.trim());

/** Where a statement goes: an account you have, or a new one to make (a bank or card you haven't added yet). */
export type AccountPlan = { id: string } | { create: { name: string; type: "bank" | "credit_card" } };

/**
 * Which account a statement belongs to, from the statement itself:
 * 1. the account its number went to before (whatever its bank was read as then), or one named with that number;
 * 2. an account of the same bank that isn't already another account number's (your first statement for it);
 * 3. a plain account (no bank in its name) not yet any account number's;
 * 4. otherwise, a statement whose bank is known is a new account (a second account at the same bank, like Kotak
 *    811 beside Kotak Mahindra Bank, or a bank you hadn't added): it's made for it, named by bank and number.
 * Only when even the bank is unknown does it ask.
 */
export function planAccount(
  book: Book,
  store: Pick<ImportStoreData, "accountByMask">,
  parsed: { bankHint?: string; accountMask?: string; rows: { balanceMinor?: number }[] },
  cardStatement: boolean,
  nameHint?: string,
): AccountPlan {
  const isCard = cardStatement && !looksLikeBankStatement(parsed.rows, false);
  const candidates = book.accounts.filter((a) => STATEMENT_ACCOUNT_TYPES.includes(a.type) && (a.type === "credit_card") === isCard && !isBrokerAccount(a));
  const mask = parsed.accountMask;
  const remembered = mask ? store.accountByMask[`${parsed.bankHint ?? ""}:${mask}`] : undefined;
  // The same account number filed under another bank name (one read wrongly before) is still the same account.
  const sameNumber = mask ? Object.entries(store.accountByMask).filter(([key]) => key.endsWith(`:${mask}`)).map(([, id]) => id) : [];
  // An account already holding another account number's statements is that account, not this one.
  const otherNumber = (a: Book["accounts"][number]) => !!mask && Object.entries(store.accountByMask).some(([key, id]) => id === a.id && !key.endsWith(`:${mask}`));
  const statementBank = bankBrandFor(parsed.bankHint)?.slug;
  const bankOf = (a: Book["accounts"][number]) => bankBrandFor(a.name)?.slug;
  const sameBank = (a: Book["accounts"][number]) => !!statementBank && bankOf(a) === statementBank;
  const notAnotherBank = (a: Book["accounts"][number]) => !bankOf(a) || !statementBank || sameBank(a);
  const free = candidates.filter((a) => !otherNumber(a));
  const unnamed = free.filter((a) => !bankOf(a) || sameBank(a));
  const pick =
    candidates.find((a) => a.id === remembered) ??
    candidates.find((a) => sameNumber.includes(a.id)) ??
    (mask ? candidates.find((a) => a.name.includes(mask) && notAnotherBank(a)) : undefined) ??
    free.find(sameBank) ??
    (statementBank && mask
      ? // A known bank and number with no account of its own: unnamed accounts are only for your first statements.
        ((fresh) => fresh.find((a) => a.id === "account-netbanking") ?? fresh.find((a) => a.type === "bank") ?? fresh[0])(
          // Only before any statement has an account: once you've imported some, a new number is a new account.
          Object.keys(store.accountByMask).length === 0 ? unnamed.filter((a) => !bankOf(a)) : [],
        )
      : isCard
        ? unnamed[0]
        : (unnamed.find((a) => a.id === "account-netbanking") ?? unnamed.find((a) => a.type === "bank") ?? unnamed[0]));
  if (pick) return { id: pick.id };
  if (statementBank && parsed.bankHint) {
    const bank = nameHint ?? parsed.bankHint;
    return { create: { name: mask ? `${bank}${isCard ? " card" : ""} ••${mask.slice(-4)}` : `${bank}${isCard ? " card" : ""}`, type: isCard ? "credit_card" : "bank" } };
  }
  if (candidates.length > 0) {
    throw new StatementError(
      "unsupported_format",
      `${parsed.bankHint ? `This statement is from ${parsed.bankHint}` : "The statement doesn't say which bank it's from"}, and none of your ${isCard ? "cards" : "accounts"} match. Choose the account it belongs to, then try again.`,
    );
  }
  throw new StatementError(
    "unsupported_format",
    isCard
      ? "This is a credit card statement, but there's no credit card account yet. Restore the standard accounts on the Money page, then try again."
      : "There's no bank account to put this statement in. Restore the standard accounts on the Money page, then try again.",
  );
}

/** The account a statement belongs to, for callers that can't make one (see planAccount). */
export function detectAccount(
  book: Book,
  store: Pick<ImportStoreData, "accountByMask">,
  parsed: { bankHint?: string; accountMask?: string; rows: { balanceMinor?: number }[] },
  cardStatement: boolean,
): string {
  const plan = planAccount(book, store, parsed, cardStatement);
  if ("id" in plan) return plan.id;
  throw new StatementError("unsupported_format", `This statement is from ${parsed.bankHint}, and none of your ${plan.create.type === "credit_card" ? "cards" : "accounts"} match. Choose the account it belongs to, then try again.`);
}

function sanityCheckAccount(book: Book, accountId: string) {
  const a = book.accounts.find((x) => x.id === accountId);
  if (!a) throw new StatementError("unsupported_format", "Choose which account this statement belongs to.");
  if (!STATEMENT_ACCOUNT_TYPES.includes(a.type)) {
    throw new StatementError("unsupported_format", `“${a.name}” is a ${a.type.replace("_", " ")}. Statements can be imported into bank, cash or credit card accounts.`);
  }
}

/** Turns any supported file into positioned text pages the parser understands. */
async function readPages(
  data: Uint8Array,
  filename: string,
  password: string | undefined,
  env: PipelineEnv,
  report: (stage: Stage, fraction: number, label?: string) => void,
  aborted: () => void,
): Promise<{ pages: TextItem[][]; usedOcr: boolean }> {
  const format = detectFormat(data, filename);

  if (format === "csv") return { pages: tableToPages(parseCsv(data)), usedOcr: false };
  if (format === "xlsx" || format === "xls") return { pages: tableToPages(await readWorkbook(data, password)), usedOcr: false };

  if (format === "image") {
    if (!env.ocrImage) throw new StatementError("ocr_failed", "Reading photos of statements isn't available here.");
    report("ocr", 0.1, "Reading the image");
    const items = await env.ocrImage(data);
    if (items.length === 0) throw new StatementError("ocr_failed", "No text could be read from this image. Try a sharper, upright picture.");
    return { pages: [items], usedOcr: true };
  }

  if (format !== "pdf") {
    throw new StatementError("unsupported_format", "This file type isn't supported. Upload the statement as a PDF, Excel (.xlsx/.xls), CSV, or a clear photo or screenshot (PNG/JPG).");
  }

  const extracted = await extractPdfText(data, env.pdfjs, password);
  aborted();
  let pages = extracted.pages;
  let usedOcr = false;
  try {
    if (extracted.scannedPages.length > 0) {
      if (!env.ocr) throw new StatementError("ocr_failed", "This looks like a scanned statement, and reading scans isn't available here.");
      report("ocr", 0.1);
      const read = await env.ocr(extracted, (done, total) => report("ocr", pageProgress(done, total, 0.1, 0.55), `Reading scanned pages (${done}/${total})`));
      pages = pages.map((items, i) => (extracted.scannedPages.includes(i + 1) ? read.get(i + 1) ?? [] : items));
      usedOcr = true;
    }
  } finally {
    await extracted.doc.destroy?.().catch(() => undefined);
  }
  aborted();
  return { pages, usedOcr };
}

export async function processStatement(input: ProcessInput, env: PipelineEnv): Promise<ProcessResult> {
  const { data, filename, categories } = input;
  let book = input.book;
  const auto = input.accountId === AUTO_ACCOUNT;
  const settings = input.store.settings;
  const report = (stage: Stage, fraction: number, label?: string) => input.onProgress?.({ stage, fraction, label: label ?? STAGE_LABEL[stage] });
  const aborted = () => {
    if (input.signal?.aborted) throw new StatementError("invalid_pdf", "Cancelled.");
  };

  if (!auto) sanityCheckAccount(book, input.accountId);

  // 1. Never process the same file twice.
  const hash = fileHash(data);
  const earlier = input.store.imports.find((i) => i.fileHash === hash && i.status !== "FAILED");
  if (earlier) {
    const when = new Date(earlier.uploadedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
    throw new StatementError(
      "duplicate_file",
      earlier.status === "IMPORTED" ? `This exact file was already imported on ${when}.` : `This exact file was already uploaded on ${when} and is waiting for review.`,
      earlier.id,
    );
  }

  // 2. Read it, whatever it is.
  report("reading", 0.02);
  const { pages, usedOcr } = await readPages(data, filename, input.password, env, report, aborted);
  const pageText = pages.flat().map((i) => i.str).join(" ");
  const cardStatement = looksLikeCardStatement(filename, pageText);

  // 3. Find the transactions.
  report("parsing", 0.6);
  const parsed = parseStatementItems(pages, { ocr: usedOcr });
  if (parsed.rows.length === 0) {
    throw new StatementError(
      parsed.parser === "none" ? "unsupported_format" : "no_transactions",
      parsed.parser === "none"
        ? "This doesn't look like a bank statement with a transaction table. If it's a scan, make sure the pages are upright and clear."
        : "No transactions were found in this statement.",
    );
  }

  // A card statement is known by its card's last four digits, not an account number printed elsewhere on it.
  if (cardStatement) parsed.accountMask = readCardNumber(pageText) ?? parsed.accountMask;

  // Left to the app, the statement itself says which account it is (see planAccount): one you have, or a new one
  // for a bank or account you haven't added yet ("Kotak 811" names itself so, beside Kotak Mahindra Bank).
  let accountId = input.accountId;
  if (auto) {
    const nameHint = /\bkotak\b/i.test(parsed.bankHint ?? "") && /\b811\b/.test(pageText) ? "Kotak 811" : undefined;
    const plan = planAccount(book, input.store, parsed, cardStatement, nameHint);
    if ("id" in plan) accountId = plan.id;
    else {
      const made = input.createAccount?.(plan.create);
      if (!made) throw new StatementError("unsupported_format", `This statement is from ${parsed.bankHint}, and none of your accounts match. Choose the account it belongs to, then try again.`);
      book = { ...book, accounts: [...book.accounts, made] };
      accountId = made.id;
    }
  }
  const cardBill = cardStatement || book.accounts.find((a) => a.id === accountId)?.type === "credit_card" ? readCardBill(pageText) : undefined;

  // A bank statement prints the account's balance after every line; a card statement doesn't. Recording a
  // bank statement in a card account turns your salary into "paid the card" and your spending into card
  // purchases, so it is refused with the reason.
  const target = book.accounts.find((a) => a.id === accountId);
  if (target?.type === "credit_card" && looksLikeBankStatement(parsed.rows, cardStatement)) {
    throw new StatementError(
      "unsupported_format",
      `This is a bank account statement (it shows the balance after every line), but you chose “${target.name}”. Choose the bank account it belongs to. Card statements go into the card.`,
    );
  }
  if ((target?.type === "bank" || target?.type === "cash") && cardStatement && !looksLikeBankStatement(parsed.rows, false)) {
    throw new StatementError(
      "unsupported_format",
      `This is a credit card statement, but you chose “${target.name}”. Choose your credit card account, so card purchases don't show as money leaving your bank.`,
    );
  }

  // Card statements print charges as plain amounts and mark only payments and refunds ("Cr", "Payment
  // received"…). For a credit card account, an unmarked amount is a purchase, not an unreadable line.
  const guessed = target?.type === "credit_card" ? readAsCardStatement(parsed) : [];

  report("checking", 0.68);
  const ledger = buildLedger(book);
  const reconciliation =
    target?.type === "credit_card"
      ? checkCardBill(parsed, guessed, { ...owedBefore(cardBill, parsed.periodStart, target.id, input.store.imports, book, ledger), totalDueMinor: cardBill?.totalDueMinor }, reconcile(parsed))
      : reconcile(parsed);

  // 4. Rows, duplicates, matches.
  report("matching", 0.74);
  const importId = env.newId();
  const now = env.now();
  const rows = buildRows(parsed, { importId, accountId, newId: env.newId });
  detectDuplicatesWithinStatement(rows, parsed);
  // Only earlier lines whose entry is still in your records: one deleted (or replaced) since leaves nothing to point at.
  const inBook = new Set(book.events.map((e) => e.id));
  // A real statement isn't compared line-for-line with alert-email imports: their entries are linked (and renamed
  // from the statement) by matchExistingEntries below.
  const gmailImports = isGmailImport(filename) ? new Set<string>() : new Set(input.store.imports.filter((i) => isGmailImport(i.filename)).map((i) => i.id));
  const previous = input.store.rows.filter((r) => r.accountId === accountId && r.importId !== importId && !gmailImports.has(r.importId) && (!r.eventId || inBook.has(r.eventId)));
  matchPreviousImports(rows, previous);
  const catName = (id: string) => [...categories.expenseCategories, ...categories.incomeCategories].find((c) => c.id === id)?.name ?? id;
  matchExistingEntries(rows, book, ledger, catName, isGmailImport(filename));
  for (const r of rows) if (r.decision?.at === "") r.decision.at = now;

  // 5. Classify what is left (possible duplicates too, so "it's different" has an answer ready).
  report("classifying", 0.82);
  const ctx = ruleContext(book, input.store);
  const open = rows.filter((r) => r.status === "pending" || r.status === "possible_duplicate");
  const unresolved: StatementRow[] = [];
  // Rule readings that aren't certain also get the AI's reading, as a second opinion.
  const secondOpinion: StatementRow[] = [];
  for (const r of open) {
    const c = classifyByRules(r, ctx);
    if (c) r.classification = c;
    if (!c || c.tentative) unresolved.push(r);
    else if (c.source === "rule" && c.confidence < settings.autoThreshold) secondOpinion.push(r);
  }

  let aiCache = input.store.aiCache;
  let aiUsed = false;
  let aiNote: string | undefined;
  const toAi = [...unresolved, ...secondOpinion];
  if (toAi.length > 0 && input.useAi !== false && settings.useAi) {
    report("ai", 0.88);
    const out = await (env.ai ?? classifyWithAi)(toAi, {
      expenseCategories: categories.expenseCategories.map((c) => c.name),
      incomeCategories: categories.incomeCategories.map((c) => c.name),
      cache: aiCache,
      now,
      signal: input.signal,
      allRows: rows,
    });
    aiCache = out.updatedCache;
    aiUsed = out.results.size > 0;
    aiNote = out.note;
    for (const r of unresolved) {
      const c = out.results.get(r.id);
      // A weak rule default gives way to any AI reading that is at least as sure; an unsure one stays a suggestion.
      if (c && (!r.classification?.tentative || c.confidence >= r.classification.confidence)) r.classification = c;
    }
    for (const r of secondOpinion) {
      const ai = out.results.get(r.id);
      if (ai && r.classification) r.classification = combineOpinions(r.classification, ai, settings.reviewThreshold);
    }
  } else if (unresolved.length > 0) {
    aiNote = input.useAi === false || !settings.useAi ? "AI classification was turned off." : undefined;
  }
  for (const r of unresolved) r.classification ??= fallbackClassification(r);

  // 6. Gate on confidence.
  for (const r of open) {
    if (r.status === "possible_duplicate") continue; // waits for the person; classification is ready for "it's different"
    r.status = statusForClassification(r, r.classification!, book, settings);
  }

  // 7. On a card statement, money in is (nearly always) your bill payment: one entry with the bank side.
  if (book.accounts.find((a) => a.id === accountId)?.type === "credit_card") {
    settleCardPayments(rows, accountId, book);
    for (const r of rows) {
      // Bill payments just classified get their status; the ones linked to an existing payment keep "matched".
      if (r.classification?.eventType === "TRANSFER" && r.direction === "credit" && (r.status as string) !== "matched_existing") {
        r.status = statusForClassification(r, r.classification, book, settings);
      }
    }
  }

  report("saving", 0.96);
  const period = rows.map((r) => r.transactionDate).sort();
  const record: ImportRecord = refreshRecord(
    {
      id: importId,
      filename,
      fileHash: hash,
      accountId,
      cardStatement,
      cardBill,
      bankHint: parsed.bankHint,
      bankRead: BANK_READING_VERSION,
      accountMask: parsed.accountMask,
      periodStart: parsed.periodStart ?? period[0],
      periodEnd: parsed.periodEnd ?? period[period.length - 1],
      uploadedAt: now,
      status: "PROCESSING",
      parser: parsed.parser,
      ocr: usedOcr,
      openingBalanceMinor: parsed.openingBalanceMinor,
      closingBalanceMinor: parsed.closingBalanceMinor,
      reconciliation,
      counts: emptyCounts(),
      aiUsed,
      aiNote,
    },
    rows,
  );

  const failedBefore = input.store.imports.filter((i) => i.fileHash === hash && i.status === "FAILED").map((i) => i.id);
  const store: ImportStoreData = {
    ...input.store,
    imports: [record, ...input.store.imports.filter((i) => !failedBefore.includes(i.id))],
    rows: [...input.store.rows.filter((r) => !failedBefore.includes(r.importId)), ...rows],
    aiCache,
    accountByMask: parsed.accountMask ? { ...input.store.accountByMask, [`${parsed.bankHint ?? ""}:${parsed.accountMask}`]: accountId } : input.store.accountByMask,
  };
  report("saving", 1, "Done");
  return { record, rows, store };
}

/** A FAILED record for history, so the person can see what was tried and why it didn't work. */
export function failedImport(store: ImportStoreData, p: { id: string; filename: string; data: Uint8Array; accountId: string; error: string; now: string }): ImportStoreData {
  const hash = fileHash(p.data);
  const record: ImportRecord = {
    id: p.id, filename: p.filename, fileHash: hash, accountId: p.accountId, uploadedAt: p.now, status: "FAILED",
    ocr: false, counts: emptyCounts(), aiUsed: false, error: p.error,
  };
  return { ...store, imports: [record, ...store.imports.filter((i) => !(i.fileHash === hash && i.status === "FAILED"))] };
}

/* ---------------- The person's decisions ---------------- */

export type Decision =
  | { kind: "classify"; eventType: StatementEventType; category?: string | null; person?: string | null; counterAccountId?: string | null; holding?: string | null; scope?: DecisionScope }
  /** Confirm the suggestion as it is. */
  | { kind: "accept"; scope?: DecisionScope }
  | { kind: "skip" }
  /** For a possible duplicate: yes, it's the same transaction. */
  | { kind: "same" }
  /** For a possible duplicate: no, it's a separate transaction. */
  | { kind: "different" }
  | { kind: "reopen" };

/**
 * How far an answer reaches. "always": this name is always this (remembered for good, applied to every
 * waiting line in every statement). "once": just this line, nothing learned. Unset: learned quietly.
 */
export type DecisionScope = "once" | "always";

export interface ResolveEnv {
  book: Book;
  now: string;
}

export interface ResolveResult {
  store: ImportStoreData;
  error?: string;
  /** Other waiting lines the answer was applied to. */
  applied?: number;
}

const userClassification = (base: Classification | undefined, d: Extract<Decision, { kind: "classify" }>): Classification => ({
  source: "user",
  eventType: d.eventType,
  category: d.category ?? null,
  merchant: base?.merchant ?? null,
  person: d.person ?? null,
  counterAccountId: d.counterAccountId ?? null,
  holding: d.holding ?? null,
  confidence: 1,
  reason: "You chose this.",
  alternatives: base?.alternatives ?? [],
});

/** A line taken as already in your records ("already imported" or "matched") whose entry is no longer there. */
export function entryGone(row: StatementRow, book: Book): boolean {
  return (row.status === "already_imported" || row.status === "matched_existing") && !!row.eventId && !book.events.some((e) => e.id === row.eventId);
}

/** Applies one decision to one row. Pure: returns a new store. */
export function resolveRow(store: ImportStoreData, rowId: string, decision: Decision, env: ResolveEnv): ResolveResult {
  const row = store.rows.find((r) => r.id === rowId);
  if (!row) return { store, error: "That line no longer exists." };
  const record = store.imports.find((i) => i.id === row.importId);
  if (!record) return { store, error: "This statement has already been imported." };
  const orphan = entryGone(row, env.book);
  if (record.status === "IMPORTED") {
    // A skipped line can still be brought back after the import, and so can one whose entry has since gone from
    // your records; the statement reopens just for it.
    if (decision.kind !== "reopen" || (row.status !== "skipped" && !orphan)) return { store, error: "This statement has already been imported." };
    store = { ...store, imports: store.imports.map((i) => (i.id === record.id ? { ...i, status: "REVIEW_REQUIRED" as const } : i)) };
  }

  let next: StatementRow = { ...row };
  let rules = store.rules;
  const by = { by: "user" as const, at: env.now };

  switch (decision.kind) {
    case "classify": {
      const c = userClassification(row.classification, decision);
      const missing = missingInfo(row, c, env.book);
      if (missing) return { store, error: missing };
      next = { ...next, classification: c, status: "auto", decision: by, error: undefined };
      if (decision.scope !== "once") rules = learnRule(rules, row, c, env.now, decision.scope === "always");
      break;
    }
    case "accept": {
      const base = row.classification;
      if (!base) return { store, error: "There's nothing to confirm yet." };
      const c: Classification = { ...base, source: "user", confidence: 1 };
      const missing = missingInfo(row, c, env.book);
      if (missing) return { store, error: missing };
      next = { ...next, classification: c, status: "auto", decision: by, error: undefined };
      if (decision.scope !== "once") rules = learnRule(rules, row, { ...base, source: "user" }, env.now, decision.scope === "always");
      break;
    }
    case "skip":
      next = { ...next, status: "skipped", decision: by };
      break;
    case "same":
      if (row.match?.eventId) next = { ...next, status: "matched_existing", eventId: row.match.eventId, decision: by };
      else next = { ...next, status: "skipped", decision: { ...by, note: "Same as another line in this statement" } };
      break;
    case "different": {
      const c = row.classification ?? fallbackClassification(row);
      const status = statusForClassification(row, c, env.book, store.settings);
      next = { ...next, match: undefined, eventId: undefined, classification: c, status, decision: by };
      break;
    }
    case "reopen":
      if (orphan) {
        // Nothing to be a duplicate of any more: it waits as a line of its own, with a reading ready to confirm.
        const { match: _match, eventId: _eventId, ...rest } = next;
        const fresh: StatementRow = { ...rest, status: "pending", decision: undefined, classification: row.classification ?? classifyByRules(rest, ruleContext(env.book, store)) ?? fallbackClassification(rest) };
        // The entry may have been replaced rather than deleted (a card payment linked up from the card's side, say):
        // link the line to what's there now instead of adding the same money twice.
        matchExistingEntries([fresh], env.book, buildLedger(env.book), (id) => id);
        // Linked, nothing waits, and the statement goes back to imported on its own (see statusFor).
        next = fresh.status === "pending" ? { ...fresh, status: "review" } : fresh;
      } else {
        next = { ...next, status: row.match && row.match.level === 3 ? "possible_duplicate" : "review", eventId: row.match?.level === 3 ? undefined : undefined, decision: undefined };
      }
      break;
  }

  let rows = store.rows.map((r) => (r.id === rowId ? next : r));
  let applied = 0;
  const always = (decision.kind === "classify" || decision.kind === "accept") && decision.scope === "always";
  const touched = new Set<string>([row.importId]);
  const open = new Set(store.imports.filter((i) => i.status !== "IMPORTED" && i.status !== "FAILED").map((i) => i.id));

  // What was just learned applies to the other lines that are still waiting: in this statement, or with
  // "always", in every open statement and also to lines the machine had already settled on its own.
  if (rules !== store.rules) {
    rows = rows.map((r) => {
      if (r.id === rowId || r.decision?.by === "user") return r;
      const inScope = always ? open.has(r.importId) && (r.status === "review" || r.status === "auto" || r.status === "auto_flagged") : r.importId === row.importId && r.status === "review" && !r.decision;
      if (!inScope || ruleKey(r) !== ruleKey(row) || r.direction !== row.direction) return r;
      const learned = applyUserRule(r, rules);
      if (!learned) return r;
      applied++;
      touched.add(r.importId);
      return { ...r, classification: learned, status: statusForClassification(r, learned, env.book, store.settings) };
    });
  }

  let nextStore: ImportStoreData = { ...store, rules };
  for (const id of touched) nextStore = commitRows(nextStore, id, rows);
  return { store: nextStore, applied };
}

/** Confirms every "worth a glance" line in one go (also teaches the rules). */
export function acceptAllFlagged(store: ImportStoreData, importId: string, env: ResolveEnv): ResolveResult {
  let current = store;
  for (const r of store.rows.filter((x) => x.importId === importId && x.status === "auto_flagged")) {
    const res = resolveRow(current, r.id, { kind: "accept" }, env);
    if (!res.error) current = res.store;
  }
  return { store: current };
}

function commitRows(store: ImportStoreData, importId: string, rows: StatementRow[]): ImportStoreData {
  const mine = rows.filter((r) => r.importId === importId);
  return {
    ...store,
    rows,
    imports: store.imports.map((i) => (i.id === importId ? refreshRecord(i, mine) : i)),
  };
}

export function setOverride(store: ImportStoreData, importId: string, override: boolean): ImportStoreData {
  return {
    ...store,
    imports: store.imports.map((i) => (i.id === importId ? refreshRecord({ ...i, reconciliationOverride: override }, store.rows.filter((r) => r.importId === importId)) : i)),
  };
}

/** Your reason for a line (blank clears it); it becomes the entry's note when the line is imported. */
export function setRowNote(store: ImportStoreData, rowId: string, note: string): ImportStoreData {
  const text = note.slice(0, 300);
  return { ...store, rows: store.rows.map((r) => (r.id === rowId ? { ...r, note: text.trim() ? text : undefined } : r)) };
}

/** Lines of a Gmail import that are already settled: added, linked, or set aside. */
const SETTLED: StatementRow["status"][] = ["imported", "matched_existing", "already_imported", "skipped"];

/**
 * Once a card's statement is imported it's the final word for its period: lines still waiting in that card's Gmail
 * imports (read from alert emails) for those days are set aside, so importing them later can't add a spend twice.
 */
export function setAsideAlertsCoveredBy(store: ImportStoreData, statement: Pick<ImportRecord, "id" | "accountId" | "filename" | "periodStart" | "periodEnd">, now: string): ImportStoreData {
  const { periodStart, periodEnd } = statement;
  if (isGmailImport(statement.filename) || !periodStart || !periodEnd) return store;
  const waiting = new Set(
    store.imports.filter((i) => i.id !== statement.id && i.accountId === statement.accountId && isGmailImport(i.filename) && i.status !== "IMPORTED" && i.status !== "FAILED").map((i) => i.id),
  );
  if (!waiting.size) return store;
  let changed = false;
  const rows = store.rows.map((r) => {
    if (!waiting.has(r.importId) || SETTLED.includes(r.status) || r.transactionDate < periodStart || r.transactionDate > periodEnd) return r;
    changed = true;
    return { ...r, status: "skipped" as const, decision: { by: "auto" as const, at: now, note: "On the card statement, which was imported" } };
  });
  if (!changed) return store;
  return { ...store, rows, imports: store.imports.map((i) => (waiting.has(i.id) ? refreshRecord(i, rows.filter((r) => r.importId === i.id)) : i)) };
}

/** Records the result of a successful commit on the import and its rows. */
export function markImported(store: ImportStoreData, importId: string, outcomes: CommitOutcome[], now: string): ImportStoreData {
  const byRow = new Map(outcomes.map((o) => [o.rowId, o]));
  const rows = store.rows.map((r) => {
    const o = byRow.get(r.id);
    if (!o || r.importId !== importId) return r;
    if (o.role === "created") return { ...r, status: "imported" as const, eventId: o.eventId };
    // A line that turned out to be already recorded from another statement is linked, not added.
    return { ...r, status: r.status === "auto" || r.status === "auto_flagged" ? ("matched_existing" as const) : r.status, eventId: o.eventId };
  });
  const mine = rows.filter((r) => r.importId === importId);
  // Lines still waiting for a decision keep the import open so they can be imported later.
  const open = mine.some(needsDecision);
  return {
    ...store,
    rows,
    imports: store.imports.map((i) =>
      i.id !== importId ? i : open ? refreshRecord(i, mine) : { ...i, status: "IMPORTED" as const, importedAt: now, counts: countsOf(mine) },
    ),
  };
}

/** Marks lines the ledger rejected so the person can fix them; the import stays open. */
export function markFailures(store: ImportStoreData, importId: string, failures: { rowId?: string; message: string }[]): ImportStoreData {
  const byRow = new Map(failures.filter((f) => f.rowId).map((f) => [f.rowId!, f.message]));
  const rows = store.rows.map((r) => {
    const message = byRow.get(r.id);
    if (message === undefined) return r;
    return { ...r, status: "review" as const, decision: undefined, error: message, };
  });
  return commitRows(store, importId, rows);
}

/** Raised whenever the way a statement's bank is read changes, so saved statements are read once more. */
export const BANK_READING_VERSION = 2;

/** The bank a saved statement file names, read with today's rules (PDF, CSV or Excel; photos aren't re-read). */
export async function rereadBank(data: Uint8Array, filename: string, pdfjs: PdfjsLike): Promise<string | undefined> {
  const format = detectFormat(data, filename);
  const pages =
    format === "csv" ? tableToPages(parseCsv(data))
    : format === "xlsx" || format === "xls" ? tableToPages(await readWorkbook(data))
    : format === "pdf" ? (await extractPdfText(data, pdfjs)).pages
    : null;
  return pages ? readBank(buildLines(pages).map((l) => l.text)) : undefined;
}

const PLACEHOLDER_NAME: Record<string, string> = { "account-netbanking": "Net banking" };

/**
 * Puts right the bank an earlier import read wrongly: the record, the remembered account number, and an
 * account that was named after the wrong bank (the app names "Net banking" after a statement's bank).
 */
export function correctBank(
  store: ImportStoreData,
  book: Book,
  importId: string,
  bank: string | undefined,
): { store: ImportStoreData; rename?: { accountId: string; name: string } } {
  const record = store.imports.find((i) => i.id === importId);
  if (!record) return { store };
  const old = record.bankHint;
  const imports = store.imports.map((i) => (i.id === importId ? { ...i, bankHint: bank, bankRead: BANK_READING_VERSION } : i));
  if (old === bank) return { store: { ...store, imports } };

  let accountByMask = store.accountByMask;
  if (record.accountMask) {
    const { [`${old ?? ""}:${record.accountMask}`]: was, ...rest } = accountByMask;
    accountByMask = { ...rest, [`${bank ?? ""}:${record.accountMask}`]: was ?? record.accountId };
  }

  let rename: { accountId: string; name: string } | undefined;
  const account = book.accounts.find((a) => a.id === record.accountId);
  if (account && old && account.name.toLowerCase() === old.toLowerCase()) {
    const name = bank ?? PLACEHOLDER_NAME[account.id];
    if (name && !book.accounts.some((a) => a.id !== account.id && a.name.toLowerCase() === name.toLowerCase())) rename = { accountId: account.id, name };
  }
  return { store: { ...store, imports, accountByMask }, rename };
}

/** Removes an import and its lines from the import history, imported or not (see undo in the provider). */
/** The import's account-number link, dropped when no other statement of that account uses it (so a statement
 * filed in the wrong account, then undone or discarded, finds its own account when uploaded again). */
function dropMaskMemory(store: ImportStoreData, gone: ImportRecord | undefined): ImportStoreData["accountByMask"] {
  if (!gone?.accountMask) return store.accountByMask;
  const key = `${gone.bankHint ?? ""}:${gone.accountMask}`;
  const stillUsed = store.imports.some((r) => r.id !== gone.id && r.accountId === gone.accountId && r.accountMask === gone.accountMask && r.status !== "FAILED");
  if (stillUsed || store.accountByMask[key] !== gone.accountId) return store.accountByMask;
  const { [key]: _dropped, ...rest } = store.accountByMask;
  return rest;
}

export function forgetImport(store: ImportStoreData, importId: string): ImportStoreData {
  const gone = store.imports.find((i) => i.id === importId);
  return { ...store, imports: store.imports.filter((i) => i.id !== importId), rows: store.rows.filter((r) => r.importId !== importId), accountByMask: dropMaskMemory(store, gone) };
}

/** Throws away an import that hasn't been committed (its lines, and so the file can be uploaded again). */
export function discardImport(store: ImportStoreData, importId: string): ImportStoreData {
  const target = store.imports.find((i) => i.id === importId);
  if (!target || target.status === "IMPORTED") return store;
  return { ...store, imports: store.imports.filter((i) => i.id !== importId), rows: store.rows.filter((r) => r.importId !== importId), accountByMask: dropMaskMemory(store, target) };
}

export type { Category };

/**
 * Lines still waiting for a decision are re-read with today's rules (new keywords, names you've since said
 * "always" about). A line only changes when the new reading is surer than the old one; anything you
 * decided yourself is never touched.
 */
export interface RecheckResult {
  store: ImportStoreData;
  /** Lines given a better reading. */
  changed: number;
  /** Of those, how many no longer need you. */
  settled: number;
  /** Better reading, but still yours to check because the line itself was hard to read (amount / date). */
  hardToRead: number;
}

export function reclassifyWaiting(store: ImportStoreData, book: Book, onlyImportId?: string): RecheckResult {
  const open = new Set(
    store.imports.filter((i) => i.status !== "IMPORTED" && i.status !== "FAILED" && (!onlyImportId || i.id === onlyImportId)).map((i) => i.id),
  );
  const none = { store, changed: 0, settled: 0, hardToRead: 0 };
  if (open.size === 0) return none;
  const ctx = ruleContext(book, store);
  const touched = new Set<string>();
  let changed = 0;
  let settled = 0;
  let hardToRead = 0;
  const cardImports = new Set(
    store.imports.filter((i) => book.accounts.find((a) => a.id === i.accountId)?.type === "credit_card").map((i) => i.id),
  );
  const inBook = new Set(book.events.map((e) => e.id));
  const rows = store.rows.map((original) => {
    if (!open.has(original.importId) || original.decision?.by === "user") return original;
    // Waiting lines taken as "already in your records" whose entry has since gone: nothing holds them, so they're
    // read afresh and imported like any other line.
    if ((original.status === "already_imported" || original.status === "matched_existing") && original.eventId && !inBook.has(original.eventId)) {
      const { match: _match, eventId: _eventId, ...rest } = original;
      const c = original.classification ?? classifyByRules(rest, ctx) ?? fallbackClassification(rest);
      const status = statusForClassification(rest, c, book, store.settings);
      changed++;
      if (status !== "review") settled++;
      touched.add(original.importId);
      return { ...rest, classification: c, status };
    }
    if (original.status !== "review") return original;
    // Card-statement lines read before card statements were understood: settle their direction now.
    let r = original;
    if (cardImports.has(r.importId) && r.rawData.warnings.some((w) => UNSURE_DIRECTION.test(w))) {
      const fixed = { rawDescription: r.rawDescription, debitMinor: r.debitMinor, creditMinor: r.creditMinor, confidence: r.extractionConfidence, warnings: [...r.rawData.warnings] };
      readAsCardStatement({ rows: [fixed] });
      const direction = fixed.creditMinor > 0 ? ("credit" as const) : ("debit" as const);
      r = { ...r, direction, debitMinor: fixed.debitMinor, creditMinor: fixed.creditMinor, extractionConfidence: fixed.confidence, rawData: { ...r.rawData, warnings: fixed.warnings } };
    }
    const fresh = classifyByRules(r, ctx);
    const better = fresh && !fresh.tentative && fresh.confidence > (r.classification?.confidence ?? 0) ? fresh : undefined;
    const repaired = r !== original;
    if (!better && !repaired) return original;
    const c = better ?? r.classification ?? fallbackClassification(r);
    const status = statusForClassification(r, c, book, store.settings);
    changed++;
    if (status !== "review") settled++;
    else if (r.extractionConfidence < 0.6) hardToRead++;
    touched.add(r.importId);
    // Even when it still needs you, the better reading becomes the one-click suggestion.
    return { ...r, classification: c, status };
  });
  // Card statements: money in is the bill payment, linked to (or made from) what the bank side recorded.
  for (const importId of cardImports) {
    if (!open.has(importId)) continue;
    const cardId = store.imports.find((i) => i.id === importId)!.accountId;
    const mine = rows.filter((r) => r.importId === importId && r.direction === "credit" && (r.status === "review" || r.status === "auto" || r.status === "auto_flagged") && r.decision?.by !== "user");
    if (mine.length === 0) continue;
    const copies = mine.map((r) => ({ ...r }));
    if (settleCardPayments(copies, cardId, book) === 0) continue;
    for (const c of copies) {
      if (c.status !== "matched_existing") c.status = statusForClassification(c, c.classification!, book, store.settings);
      const at = rows.findIndex((r) => r.id === c.id);
      if (at >= 0 && JSON.stringify(rows[at]) !== JSON.stringify(c)) {
        rows[at] = c;
        changed++;
        if (c.status !== "review") settled++;
        touched.add(importId);
      }
    }
  }

  if (changed === 0) return none;
  let next: ImportStoreData = store;
  for (const id of touched) next = commitRows(next, id, rows);
  return { store: next, changed, settled, hardToRead };
}
