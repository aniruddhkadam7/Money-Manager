import { googleAccessToken, type GmailConfig } from "@/lib/card-mail/gmail";
import { backupsToDelete, type Backup } from "./format";

/**
 * Backups in your own Google Drive, in a folder of their own ("Money Manager Backups"). The app has Drive's
 * `drive.file` permission only: it can create and manage the files it makes, and can't see any other file you have.
 * Server side only.
 */

export const FOLDER_NAME = "Money Manager Backups";
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const API = "https://www.googleapis.com/drive/v3";

export class DriveError extends Error {
  constructor(
    /** "permission": the Google connection was made before Drive was allowed; link Google again. */
    readonly code: "permission" | "drive",
    message: string,
  ) {
    super(message);
  }
}

export interface DriveBackup {
  id: string;
  name: string;
  createdTime: string;
  size: number;
  account?: string;
  /** What it holds, from the file's own label (so the list needn't download every file). */
  entries?: number;
  source?: string;
}

async function call<T>(token: string, url: string, init: RequestInit = {}, asText = false): Promise<T> {
  const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) }, cache: "no-store" });
  if (res.status === 401 || res.status === 403) {
    const body = await res.text().catch(() => "");
    // Google says why: the Drive API switched off in the Cloud project, the connection lacking Drive, or too many requests.
    if (/accessNotConfigured|has not been used|is disabled/i.test(body)) {
      throw new DriveError("drive", "The Google Drive API is switched off in your Google Cloud project. Enable it (console.cloud.google.com → APIs → Google Drive API), wait a few minutes, then try again.");
    }
    if (/rateLimit|userRateLimitExceeded|quota/i.test(body)) throw new DriveError("drive", "Google Drive is busy. Try again in a minute.");
    if (res.status === 401 || /insufficient|scope/i.test(body)) {
      throw new DriveError("permission", "Google Drive isn't allowed for the app yet. Link Google again (npm run gmail:connect) and allow Drive.");
    }
    throw new DriveError("drive", "Google Drive refused the request.");
  }
  if (!res.ok) throw new DriveError("drive", `Google Drive answered ${res.status}.`);
  if (res.status === 204) return undefined as T;
  const type = res.headers.get("content-type") ?? "";
  return (!asText && type.includes("json") ? res.json() : res.text()) as Promise<T>;
}

const q = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

async function folderId(token: string): Promise<string> {
  const found = await call<{ files?: { id: string }[] }>(
    token,
    `${API}/files?${new URLSearchParams({ q: `name='${q(FOLDER_NAME)}' and mimeType='${FOLDER_TYPE}' and trashed=false`, fields: "files(id)", spaces: "drive" })}`,
  );
  if (found.files?.[0]) return found.files[0].id;
  const made = await call<{ id: string }>(token, `${API}/files?fields=id`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_TYPE }),
  });
  return made.id;
}

const toBackup = (f: { id: string; name: string; createdTime: string; size?: string; appProperties?: Record<string, string> }): DriveBackup => ({
  id: f.id,
  name: f.name,
  createdTime: f.createdTime,
  size: Number(f.size) || 0,
  ...(f.appProperties?.account ? { account: f.appProperties.account } : {}),
  ...(f.appProperties?.entries ? { entries: Number(f.appProperties.entries) } : {}),
  ...(f.appProperties?.source ? { source: f.appProperties.source } : {}),
});

/** Every backup in the folder, newest first (only `account`'s, when given). */
export async function listBackups(cfg: GmailConfig, account?: string): Promise<DriveBackup[]> {
  const token = await googleAccessToken(cfg);
  const folder = await folderId(token);
  const out: DriveBackup[] = [];
  let page: string | undefined;
  do {
    const list = await call<{ files?: Parameters<typeof toBackup>[0][]; nextPageToken?: string }>(
      token,
      `${API}/files?${new URLSearchParams({
        q: `'${folder}' in parents and trashed=false`,
        orderBy: "createdTime desc",
        fields: "nextPageToken,files(id,name,createdTime,size,appProperties)",
        pageSize: "1000",
        ...(page ? { pageToken: page } : {}),
      })}`,
    );
    out.push(...(list.files ?? []).map(toBackup));
    page = list.nextPageToken;
  } while (page);
  return account ? out.filter((f) => !f.account || f.account === account) : out;
}

/** Saves a backup as a new file in the folder, then deletes the old ones the keeping rule lets go. */
export async function saveBackup(cfg: GmailConfig, backup: Backup, name: string): Promise<DriveBackup> {
  const token = await googleAccessToken(cfg);
  const folder = await folderId(token);
  const meta = {
    name,
    parents: [folder],
    mimeType: "application/json",
    description: `Money Manager backup: ${backup.summary.entries} entries, ${backup.summary.accounts} accounts, ${backup.summary.statements} statements.`,
    appProperties: {
      ...(backup.account ? { account: backup.account.slice(0, 90) } : {}),
      entries: String(backup.summary.entries),
      source: backup.source,
    },
  };
  const boundary = `mm${Date.now().toString(36)}`;
  const body =
    `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\ncontent-type: application/json\r\n\r\n${JSON.stringify(backup)}\r\n--${boundary}--`;
  const saved = await call<Parameters<typeof toBackup>[0]>(token, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,createdTime,size,appProperties", {
    method: "POST",
    headers: { "content-type": `multipart/related; boundary=${boundary}` },
    body,
  });

  // Keep the newest 60 and one a month for two years; the rest go. A failure here never loses the new backup.
  try {
    const all = await listBackups(cfg, backup.account);
    for (const id of backupsToDelete(all)) await call(token, `${API}/files/${id}`, { method: "DELETE" });
  } catch (err) {
    console.error("backup: tidying old backups failed", (err as Error)?.message);
  }
  return toBackup(saved);
}

/** One backup's contents, as saved. */
export async function readBackupFile(cfg: GmailConfig, id: string): Promise<{ text: string; file: DriveBackup }> {
  const token = await googleAccessToken(cfg);
  const file = await call<Parameters<typeof toBackup>[0]>(token, `${API}/files/${encodeURIComponent(id)}?fields=id,name,createdTime,size,appProperties,parents`);
  // The file exactly as saved, so its checksum can be proved before anything is restored.
  const text = await call<string>(token, `${API}/files/${encodeURIComponent(id)}?alt=media`, {}, true);
  return { text, file: toBackup(file) };
}
