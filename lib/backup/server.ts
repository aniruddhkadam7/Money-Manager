import { createClient } from "@supabase/supabase-js";
import { gmailConfig } from "@/lib/card-mail/gmail";
import { backupFileName, buildBackup, isDataKey } from "./format";
import { saveBackup, type DriveBackup } from "./drive";

/**
 * Backing up your cloud data (the Supabase `kv` rows, every key the app stores) to your Google Drive. Server side
 * only: it reads the rows with the server's secret key, which never reaches the browser.
 */

type Env = Record<string, string | undefined>;

export interface BackupUser {
  id: string;
  email: string;
}

const admin = (env: Env) => {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = env.SUPABASE_SECRET_KEY?.trim();
  return url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
};

const allowedEmails = (env: Env) =>
  (env.ALLOWED_EMAIL ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

/** What's missing on the server for backups to Drive, or null when it's all there. */
export function backupNotReady(env: Env): string | null {
  if (!admin(env)) return "The server can't read the cloud data (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY).";
  const g = gmailConfig(env);
  if (!g) return "Google isn't set up on the server (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET).";
  if (!g.refreshToken) return "Google isn't linked yet: run npm run gmail:connect.";
  return null;
}

/** The signed-in person making the request (an allowed email only), from their sign-in token. */
export async function signedInUser(req: Request, env: Env): Promise<BackupUser | null> {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (!url || !anonKey || !token) return null;
  const { data, error } = await createClient(url, anonKey, { auth: { persistSession: false } }).auth.getUser(token);
  const email = data.user?.email?.toLowerCase();
  if (error || !data.user || !email || !allowedEmails(env).includes(email)) return null;
  return { id: data.user.id, email };
}

/** Every stored key of one person, exactly as in the cloud. */
export async function cloudData(env: Env, userId: string): Promise<Record<string, string>> {
  const sb = admin(env);
  if (!sb) throw new Error("not_configured");
  const data: Record<string, string> = {};
  const PAGE = 500;
  for (let from = 0; ; from += PAGE) {
    const { data: rows, error } = await sb.from("kv").select("key,value").eq("user_id", userId).order("key").range(from, from + PAGE - 1);
    if (error) throw new Error(`Couldn't read the cloud data: ${error.message}`);
    for (const r of rows ?? []) if (isDataKey(r.key) && typeof r.value === "string") data[r.key] = r.value;
    if (!rows || rows.length < PAGE) break;
  }
  return data;
}

/** Backs up one person's cloud data to Drive now. */
export async function backupUser(env: Env, user: BackupUser, now = new Date()): Promise<DriveBackup> {
  const g = gmailConfig(env);
  if (!g?.refreshToken) throw new Error("Google isn't linked.");
  const data = await cloudData(env, user.id);
  if (!Object.keys(data).length) throw new Error("There's no data in the cloud to back up yet.");
  const backup = buildBackup({ data, source: "server", account: user.email, now });
  return saveBackup(g, backup, backupFileName(now, "server"));
}

/** The nightly run: every allowed person's data, backed up to Drive. */
export async function backupEveryone(env: Env): Promise<{ saved: number; failed: string[] }> {
  const sb = admin(env);
  const emails = allowedEmails(env);
  if (!sb || !emails.length || backupNotReady(env)) return { saved: 0, failed: ["not_configured"] };
  const { data, error } = await sb.auth.admin.listUsers({ perPage: 200 });
  if (error) return { saved: 0, failed: [error.message] };
  let saved = 0;
  const failed: string[] = [];
  for (const u of data.users) {
    const email = u.email?.toLowerCase();
    if (!email || !emails.includes(email)) continue;
    try {
      await backupUser(env, { id: u.id, email });
      saved++;
    } catch (err) {
      failed.push(`${email}: ${(err as Error).message}`);
    }
  }
  return { saved, failed };
}
