import { describe, expect, it } from "vitest";
import { backupFileName, backupsToDelete, buildBackup, checksumOf, readBackup, restorePlan, summarize } from "@/lib/backup/format";
import { Scenario, rs } from "./helpers";

/** A realistic set of stored keys: the book (entries with reasons and categories), categories, imports, bills… */
function storedData() {
  const s = new Scenario();
  const bank = s.account({ name: "Kotak Mahindra Bank", type: "bank", openingBalanceMinor: rs(10_000) });
  const card = s.account({ name: "Kotak Card", type: "credit_card" });
  s.ok({ type: "expense", date: "2026-11-30", accountId: card.id, amountMinor: rs(412.74), categoryId: "food", description: "Zomato", note: "Dinner with friends during the Goa trip" });
  s.ok({ type: "income", date: "2026-12-01", accountId: bank.id, amountMinor: rs(96_242), categoryId: "salary", description: "EY" });
  s.person("Rahul");
  return {
    "money-manager:v1:book": JSON.stringify(s.book),
    "money-manager:v0:custom-categories": JSON.stringify([{ id: "c1", name: "Bike", color: "#000", isDefault: false }]),
    "money-manager:v1:imports": JSON.stringify({ imports: [{ id: "i1" }, { id: "i2" }], rows: [], rules: [] }),
    "money-manager:v1:bills": JSON.stringify({ bills: [{ id: "b1" }] }),
    "money-manager:v1:profile": JSON.stringify({ name: "Aniruddh" }),
    "mm-sync:versions": "{}", // sync bookkeeping: never in a backup
    "kotak-neo:mpin": "1234", // a secret on this device: never in a backup
  };
}

describe("a backup", () => {
  it("keeps every data key exactly as stored, and nothing else", () => {
    const data = storedData();
    const b = buildBackup({ data, source: "device", account: "me@example.com", now: new Date("2026-12-05T10:00:00Z") });
    expect(Object.keys(b.data).sort()).toEqual(Object.keys(data).filter((k) => k.startsWith("money-manager")).sort());
    for (const k of Object.keys(b.data)) expect(b.data[k]).toBe(data[k as keyof typeof data]);
    expect(b.data["mm-sync:versions"]).toBeUndefined();
    expect(b.data["kotak-neo:mpin"]).toBeUndefined();
  });

  it("restores entries with their reasons, categories and payees untouched", () => {
    const data = storedData();
    const read = readBackup(JSON.stringify(buildBackup({ data, source: "server" })));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const book = JSON.parse(read.backup.data["money-manager:v1:book"]);
    const dinner = book.events.find((e: { note?: string }) => e.note);
    expect(dinner).toMatchObject({ note: "Dinner with friends during the Goa trip", categoryId: "food", description: "Zomato", amountMinor: rs(412.74) });
    expect(JSON.parse(read.backup.data["money-manager:v0:custom-categories"])[0].name).toBe("Bike");
  });

  it("counts what it holds for the preview", () => {
    expect(summarize(storedData())).toEqual({
      entries: 2,
      accounts: 2,
      people: 1,
      customCategories: 1,
      statements: 2,
      bills: 1,
      keys: 7,
      statementFiles: 0,
      latestEntry: "2026-12-01",
    });
  });

  it("refuses a damaged or edited file, and anything that isn't a backup", () => {
    const b = buildBackup({ data: storedData(), source: "server" });
    const edited = { ...b, data: { ...b.data, "money-manager:v1:profile": JSON.stringify({ name: "Someone else" }) } };
    expect(readBackup(JSON.stringify(edited))).toMatchObject({ ok: false });
    expect(readBackup(JSON.stringify(b).slice(0, 200))).toMatchObject({ ok: false });
    expect(readBackup(JSON.stringify({ hello: "world" }))).toMatchObject({ ok: false });
    expect(readBackup(JSON.stringify({ ...b, format: 99 }))).toMatchObject({ ok: false });
    const foreign = { ...b, data: { ...b.data, "evil:key": "x" } };
    expect(readBackup(JSON.stringify({ ...foreign, checksum: checksumOf(foreign.data) }))).toMatchObject({ ok: false });
  });

  it("reads the older download format too", () => {
    const old = { exportedAt: "2026-11-01T00:00:00Z", data: { "money-manager:v1:profile": { name: "Aniruddh" }, "money-manager:v1:book": { accounts: [], people: [], events: [] } } };
    const r = readBackup(JSON.stringify(old));
    expect(r.ok).toBe(true);
    if (r.ok) expect(JSON.parse(r.backup.data["money-manager:v1:profile"])).toEqual({ name: "Aniruddh" });
  });

  it("restoring writes every key in the backup and removes the ones it doesn't have", () => {
    const b = buildBackup({ data: { "money-manager:v1:book": "{}", "money-manager:v1:bills": "[]" }, source: "server" });
    expect(restorePlan(["money-manager:v1:book", "money-manager:v1:card-available", "mm-sync:pending"], b)).toEqual({
      write: ["money-manager:v1:bills", "money-manager:v1:book"],
      remove: ["money-manager:v1:card-available"],
    });
  });

  it("is named by its time in India, so names sort by date", () => {
    expect(backupFileName(new Date("2026-12-04T21:30:00Z"), "server")).toBe("money-manager-backup-2026-12-05-0300.json");
    expect(backupFileName(new Date("2026-12-04T21:30:00Z"), "device")).toBe("money-manager-device-backup-2026-12-05-0300.json");
  });
});

describe("old backups kept", () => {
  it("keeps the newest 60 and the first of each month before them, for two years", () => {
    const files = Array.from({ length: 400 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 11, 5) - i * 86_400_000);
      return { id: `f${i}`, createdTime: d.toISOString() };
    });
    const gone = new Set(backupsToDelete(files));
    const kept = files.filter((f) => !gone.has(f.id));
    // The 60 newest are all kept.
    expect(files.slice(0, 60).every((f) => !gone.has(f.id))).toBe(true);
    // Older ones: one per month only.
    const olderKept = kept.filter((f) => !files.slice(0, 60).includes(f));
    const months = olderKept.map((f) => f.createdTime.slice(0, 7));
    expect(new Set(months).size).toBe(months.length);
    // …and the one kept is that month's earliest.
    const older = files.slice(60);
    for (const f of olderKept) {
      const month = older.filter((o) => o.createdTime.slice(0, 7) === f.createdTime.slice(0, 7));
      expect(f.createdTime).toBe(month.map((o) => o.createdTime).sort()[0]);
    }
    expect(kept.length).toBeLessThan(80);
  });

  it("deletes nothing while there are 60 or fewer", () => {
    expect(backupsToDelete(Array.from({ length: 60 }, (_, i) => ({ id: `f${i}`, createdTime: `2026-10-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z` })))).toEqual([]);
  });
});
