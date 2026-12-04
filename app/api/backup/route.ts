import { DriveError, listBackups } from "@/lib/backup/drive";
import { backupNotReady, backupUser, signedInUser } from "@/lib/backup/server";
import { gmailConfig } from "@/lib/card-mail/gmail";
import { sameOrigin } from "@/lib/statements/ai-route";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

const failure = (err: unknown) => {
  if (err instanceof DriveError) return json({ error: err.code, message: err.message }, err.code === "permission" ? 409 : 502);
  const message = (err as Error)?.message ?? "Something went wrong.";
  return json({ error: "backup", message: /link/i.test(message) ? message : `Backup failed: ${message}` }, 502);
};

/** Your backups in Google Drive, newest first, and whether backing up is set up. */
export async function GET(req: Request) {
  const env = process.env;
  if (!sameOrigin(req)) return json({ error: "forbidden" }, 403);
  const user = await signedInUser(req, env);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  const missing = backupNotReady(env);
  if (missing) return json({ ready: false, message: missing, backups: [] });
  try {
    return json({ ready: true, backups: (await listBackups(gmailConfig(env)!, user.email)).slice(0, 100) });
  } catch (err) {
    return failure(err);
  }
}

/** Back up now: your whole cloud data, as it is this moment, to a new file in Drive. */
export async function POST(req: Request) {
  const env = process.env;
  if (!sameOrigin(req)) return json({ error: "forbidden" }, 403);
  const user = await signedInUser(req, env);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  const missing = backupNotReady(env);
  if (missing) return json({ error: "not_configured", message: missing }, 503);
  try {
    return json({ backup: await backupUser(env, user) });
  } catch (err) {
    return failure(err);
  }
}
