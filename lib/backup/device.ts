import { appKeys, appStorage, flush } from "@/lib/cloud/sync";
import { allStatementFiles, isPdfBytes, saveStatementFile } from "@/lib/statements/files";
import { backupFileName, buildBackup, isDataKey, restorePlan, type Backup } from "./format";

/**
 * Backups made in the browser, and restoring. A device backup holds every stored key plus the statement PDFs kept
 * on this device. Restoring first keeps your current data as a restore point (on this device), so it can be undone.
 */

/** Every stored key on this device, value as stored. */
export function deviceData(): Record<string, string> {
  const data: Record<string, string> = {};
  for (const k of appKeys()) {
    if (!isDataKey(k)) continue;
    const v = window.localStorage.getItem(k);
    if (v !== null) data[k] = v;
  }
  return data;
}

const toBase64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (b64: string) => {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

/** A full backup of this device: every key, and (by default) the statement PDFs. */
export async function deviceBackup(account?: string, withFiles = true): Promise<Backup> {
  const files: Record<string, string> = {};
  if (withFiles) for (const [id, bytes] of Object.entries(await allStatementFiles())) files[id] = toBase64(bytes);
  return buildBackup({ data: deviceData(), source: "device", account, files });
}

/** Hands the backup to the browser as a file to save. */
export function downloadBackup(backup: Backup) {
  const blob = new Blob([JSON.stringify(backup)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = backupFileName(new Date(backup.createdAt), "device");
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------- Restore points (this device) ---------- */

const POINTS_DB = "money-manager-restore-points";
const STORE = "points";
const LATEST = "latest";

function points(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(POINTS_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function pointsDo<T>(mode: IDBTransactionMode, use: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await points();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = use(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** Your data just before the last restore, to undo it. */
export async function lastRestorePoint(): Promise<Backup | null> {
  try {
    const raw = await pointsDo<string | undefined>("readonly", (s) => s.get(LATEST));
    return raw ? (JSON.parse(raw) as Backup) : null;
  } catch {
    return null;
  }
}

/**
 * Puts a backup's data back: your current data is kept first as a restore point, every key in the backup is written
 * (keys you have that it doesn't are removed), its statement PDFs are put back, and the cloud copy is updated. The
 * page must be reloaded afterwards so every screen reads the restored data.
 */
export async function restoreBackup(backup: Backup, account?: string): Promise<{ written: number; removed: number; files: number }> {
  const before = await deviceBackup(account, true);
  await pointsDo("readwrite", (s) => s.put(JSON.stringify(before), LATEST));

  const plan = restorePlan(appKeys(), backup);
  for (const k of plan.remove) appStorage.removeItem(k);
  for (const k of plan.write) appStorage.setItem(k, backup.data[k]);
  let files = 0;
  for (const [id, b64] of Object.entries(backup.files ?? {})) {
    const bytes = fromBase64(b64);
    if (isPdfBytes(bytes)) {
      await saveStatementFile(id, bytes);
      files++;
    }
  }
  await flush();
  return { written: plan.write.length, removed: plan.remove.length, files };
}
