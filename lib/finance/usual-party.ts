import type { Book, FinancialEvent } from "./types";

/** Salary comes from one payer (your employer), so its usual name can be filled in for you. */
export const SALARY_CATEGORY = "salary";

/** A name with a run of digits in it reads as a bank's code ("Ernst Hsbc01100"), not a name you chose. */
export const looksLikeBankCode = (name: string) => /\d{3,}/.test(name);

/**
 * Who it's usually from (or paid to) for this kind of entry and category: the name you've used most on your recent
 * entries ("EY" for Salary). Names you chose win over bank codes; on a tie, the latest. Null when there's none yet.
 */
export function usualParty(book: Book, type: FinancialEvent["type"], categoryId: string, excludeId?: string): string | null {
  const recent = book.events
    .filter((e) => e.type === type && e.id !== excludeId && "categoryId" in e && e.categoryId === categoryId && e.description?.trim())
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 20);
  const tally = new Map<string, { name: string; count: number; rank: number }>();
  recent.forEach((e, rank) => {
    const name = e.description!.trim();
    const key = name.toLowerCase();
    const t = tally.get(key);
    if (t) t.count++;
    else tally.set(key, { name, count: 1, rank });
  });
  const best = [...tally.values()].sort(
    (a, b) => Number(looksLikeBankCode(a.name)) - Number(looksLikeBankCode(b.name)) || b.count - a.count || a.rank - b.rank,
  )[0];
  return best?.name ?? null;
}
