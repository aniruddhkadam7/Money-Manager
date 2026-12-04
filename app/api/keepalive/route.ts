import { backupEveryone } from "@/lib/backup/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Called daily by a Vercel cron (vercel.json). Supabase pauses free projects after a week without
 * activity; one tiny database query a day keeps it awake even when the app isn't opened.
 *
 * The same daily run backs up your whole cloud data to your Google Drive (a new dated file each day, the newest
 * 60 and one a month for two years kept). Only Vercel's cron, carrying CRON_SECRET, starts a backup.
 */
export async function GET(req: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !key) return Response.json({ ok: false, reason: "not_configured" }, { status: 503 });
  const res = await fetch(`${url}/rest/v1/rpc/ping`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: "{}",
    cache: "no-store",
  });

  const secret = process.env.CRON_SECRET?.trim();
  let backup: Awaited<ReturnType<typeof backupEveryone>> | undefined;
  if (secret && req.headers.get("authorization") === `Bearer ${secret}`) {
    backup = await backupEveryone(process.env);
    if (backup.failed.length) console.error("daily backup:", backup.failed.join("; "));
  }
  return Response.json({ ok: res.ok, ...(backup ? { backup } : {}) }, { status: res.ok ? 200 : 502, headers: { "cache-control": "no-store" } });
}
