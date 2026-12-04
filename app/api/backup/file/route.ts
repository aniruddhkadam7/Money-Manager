import { DriveError, readBackupFile } from "@/lib/backup/drive";
import { backupNotReady, signedInUser } from "@/lib/backup/server";
import { gmailConfig } from "@/lib/card-mail/gmail";
import { sameOrigin } from "@/lib/statements/ai-route";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** One of your backups from Drive, exactly as saved, for the app to check and restore. Only your own. */
export async function GET(req: Request) {
  const env = process.env;
  const headers = { "cache-control": "no-store" };
  if (!sameOrigin(req)) return Response.json({ error: "forbidden" }, { status: 403, headers });
  const user = await signedInUser(req, env);
  if (!user) return Response.json({ error: "unauthorized", message: "Sign in first." }, { status: 401, headers });
  const missing = backupNotReady(env);
  if (missing) return Response.json({ error: "not_configured", message: missing }, { status: 503, headers });
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[\w-]{10,200}$/.test(id)) return Response.json({ error: "bad_id", message: "Unknown backup." }, { status: 400, headers });
  try {
    const { text, file } = await readBackupFile(gmailConfig(env)!, id);
    if (file.account && file.account !== user.email) return Response.json({ error: "forbidden", message: "That backup isn't yours." }, { status: 403, headers });
    return new Response(text, { headers: { ...headers, "content-type": "application/json; charset=utf-8" } });
  } catch (err) {
    const message = err instanceof DriveError ? err.message : "Couldn't read that backup from Drive.";
    return Response.json({ error: "drive", message }, { status: 502, headers });
  }
}
