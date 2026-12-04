import { sha256Text } from "@/lib/statements/sha256";

/**
 * A complete backup of the app's data: every stored key (`money-manager…`) exactly as saved, so a restore puts back
 * everything there was: entries with their reasons, categories (yours and the built-in ones' changes), accounts,
 * people and their names, statements and their reviewed lines, learned rules, bills, budgets, your profile, card and
 * Kotak settings. A copy made on a device can also carry the original statement PDFs.
 *
 * The values are kept as the raw strings they were stored as (not re-encoded), and a checksum over them proves the
 * file wasn't cut short or changed, so what's restored is byte for byte what was backed up.
 */

export const BACKUP_APP = "money-manager";
export const BACKUP_FORMAT = 1;
/** Every key the app keeps its data under starts with this. */
export const DATA_PREFIX = "money-manager";

export interface BackupSummary {
  entries: number;
  accounts: number;
  people: number;
  customCategories: number;
  statements: number;
  bills: number;
  keys: number;
  statementFiles: number;
  /** The newest entry's date, so you can tell how recent the data is. */
  latestEntry?: string;
}

export interface Backup {
  app: typeof BACKUP_APP;
  format: typeof BACKUP_FORMAT;
  createdAt: string;
  /** "server": the nightly or Back up now copy of your cloud data. "device": downloaded from a browser. */
  source: "server" | "device";
  /** Whose data it is (the signed-in email), when known. */
  account?: string;
  summary: BackupSummary;
  /** SHA-256 over the keys and values, in key order. */
  checksum: string;
  /** Every stored key, value as stored. */
  data: Record<string, string>;
  /** Statement PDFs by import id (base64), when backed up from a device that has them. */
  files?: Record<string, string>;
}

/** Only the app's own keys: never sync bookkeeping, the lock's counters or Kotak's MPIN and session. */
export const isDataKey = (key: string) => key.startsWith(DATA_PREFIX);

export function checksumOf(data: Record<string, string>): string {
  const keys = Object.keys(data).sort();
  return sha256Text(keys.map((k) => `${k}\u0000${data[k]}`).join("\u0001"));
}

const parse = (raw: string | undefined): unknown => {
  if (raw == null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};
const arrayLength = (v: unknown, field?: string): number => {
  const list = field ? (v as Record<string, unknown> | undefined)?.[field] : v;
  return Array.isArray(list) ? list.length : 0;
};

/** What a backup holds, counted from its data, for the preview before restoring. */
export function summarize(data: Record<string, string>, files?: Record<string, string>): BackupSummary {
  const book = parse(data["money-manager:v1:book"]) as { events?: { date?: string }[] } | undefined;
  const dates = (book?.events ?? []).map((e) => e.date).filter((d): d is string => typeof d === "string").sort();
  const imports = parse(data["money-manager:v1:imports"]);
  const bills = parse(data["money-manager:v1:bills"]);
  return {
    entries: arrayLength(book, "events"),
    accounts: arrayLength(book, "accounts"),
    people: arrayLength(book, "people"),
    customCategories: arrayLength(parse(data["money-manager:v0:custom-categories"])),
    statements: arrayLength(imports, "imports"),
    bills: Array.isArray(bills) ? bills.length : arrayLength(bills, "bills"),
    keys: Object.keys(data).length,
    statementFiles: files ? Object.keys(files).length : 0,
    ...(dates.length ? { latestEntry: dates[dates.length - 1] } : {}),
  };
}

export function buildBackup(input: { data: Record<string, string>; source: Backup["source"]; account?: string; files?: Record<string, string>; now?: Date }): Backup {
  const data: Record<string, string> = {};
  for (const k of Object.keys(input.data).sort()) if (isDataKey(k) && typeof input.data[k] === "string") data[k] = input.data[k];
  const files = input.files && Object.keys(input.files).length ? input.files : undefined;
  return {
    app: BACKUP_APP,
    format: BACKUP_FORMAT,
    createdAt: (input.now ?? new Date()).toISOString(),
    source: input.source,
    ...(input.account ? { account: input.account } : {}),
    summary: summarize(data, files),
    checksum: checksumOf(data),
    data,
    ...(files ? { files } : {}),
  };
}

export type BackupCheck = { ok: true; backup: Backup } | { ok: false; message: string };

/**
 * Reads a backup file and proves it's whole before anything is restored: the app's own format, every value a string
 * under one of the app's keys, the entries readable, and the checksum matching (so nothing was cut short or edited).
 */
export function readBackup(text: string): BackupCheck {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: "This isn't a backup file (it can't be read as one)." };
  }
  const b = raw as Partial<Backup> & { exportedAt?: string; data?: Record<string, unknown> };
  // The older "Download a backup" file (before this format): values were stored parsed; turn them back into text.
  if (b && !b.app && typeof b.exportedAt === "string" && b.data && typeof b.data === "object") {
    const data: Record<string, string> = {};
    // Every value the app stores is JSON, so each one is stored again as JSON.
    for (const [k, v] of Object.entries(b.data)) if (isDataKey(k) && v != null) data[k] = JSON.stringify(v);
    return { ok: true, backup: buildBackup({ data, source: "device", now: new Date(b.exportedAt) }) };
  }
  if (!b || b.app !== BACKUP_APP) return { ok: false, message: "This file isn't a Money Manager backup." };
  if (b.format !== BACKUP_FORMAT) return { ok: false, message: "This backup was made by a newer version of the app. Update the app, then try again." };
  if (!b.data || typeof b.data !== "object") return { ok: false, message: "This backup has no data in it." };
  for (const [k, v] of Object.entries(b.data)) {
    if (!isDataKey(k) || typeof v !== "string") return { ok: false, message: "This backup has data the app doesn't recognise, so it wasn't used." };
  }
  if (checksumOf(b.data as Record<string, string>) !== b.checksum) {
    return { ok: false, message: "This backup is damaged or was changed (its check doesn't match), so it wasn't used." };
  }
  if (b.data["money-manager:v1:book"] !== undefined && parse(b.data["money-manager:v1:book"]) === undefined) {
    return { ok: false, message: "The entries in this backup can't be read, so it wasn't used." };
  }
  if (b.files) {
    for (const v of Object.values(b.files)) if (typeof v !== "string") return { ok: false, message: "A statement file in this backup is damaged." };
  }
  return { ok: true, backup: { ...(b as Backup), summary: summarize(b.data as Record<string, string>, b.files) } };
}

/** What a restore changes: keys written from the backup, and keys you have now that the backup doesn't (removed). */
export function restorePlan(current: string[], backup: Backup): { write: string[]; remove: string[] } {
  const keep = new Set(Object.keys(backup.data));
  return {
    write: [...keep].sort(),
    remove: current.filter((k) => isDataKey(k) && !keep.has(k)).sort(),
  };
}

/** "money-manager-backup-2026-12-05-0330.json": sortable by name, the time in India. */
export function backupFileName(at: Date, source: Backup["source"]): string {
  const ist = new Date(at.getTime() + 5.5 * 3600_000).toISOString();
  return `money-manager-${source === "server" ? "backup" : "device-backup"}-${ist.slice(0, 10)}-${ist.slice(11, 13)}${ist.slice(14, 16)}.json`;
}

/**
 * Which old backups to delete: the newest 60 are kept, and beyond them the first backup of each month for two years,
 * so there's always a recent copy and a long trail to go back to.
 */
export function backupsToDelete(files: { id: string; createdTime: string }[], keepRecent = 60, keepMonths = 24): string[] {
  const newest = [...files].sort((a, b) => b.createdTime.localeCompare(a.createdTime));
  const keep = new Set(newest.slice(0, keepRecent).map((f) => f.id));
  const byMonth = new Map<string, { id: string; createdTime: string }>();
  for (const f of newest.slice(keepRecent)) {
    const month = f.createdTime.slice(0, 7);
    const first = byMonth.get(month);
    if (!first || f.createdTime < first.createdTime) byMonth.set(month, f);
  }
  [...byMonth.keys()]
    .sort()
    .reverse()
    .slice(0, keepMonths)
    .forEach((m) => keep.add(byMonth.get(m)!.id));
  return newest.filter((f) => !keep.has(f.id)).map((f) => f.id);
}
