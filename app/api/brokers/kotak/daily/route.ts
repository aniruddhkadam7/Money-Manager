import { createClient } from "@supabase/supabase-js";
import { INBOX_KEY, mergeInbox, parseInbox } from "@/lib/brokers/kotak-inbox";
import { kotakConfig, kotakLogin, kotakRead } from "@/lib/brokers/kotak-neo";
import { totpCode } from "@/lib/brokers/totp";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
/** Today in India. */
const indiaToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

/**
 * Called by a Vercel cron (vercel.json) after the market closes on weekdays: reads the day's Kotak Neo trade book
 * (read only) and saves it in your synced data, so the app adds those trades to your entries next time it opens,
 * even on days you never opened it. Kotak only ever lists the current day's trades, so a missed day is gone.
 * Only Vercel's cron can call it (CRON_SECRET).
 */
export async function GET(req: Request) {
  const env = process.env;
  const secret = env.CRON_SECRET?.trim();
  if (!secret) return json({ ok: false, reason: "not_configured" }, 503);
  if (req.headers.get("authorization") !== `Bearer ${secret}`) return json({ ok: false }, 401);

  const cfg = kotakConfig(env);
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = env.SUPABASE_SECRET_KEY?.trim();
  const emails = (env.ALLOWED_EMAIL ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!cfg?.auto || !url || !key || !emails.length) return json({ ok: false, reason: "not_configured" }, 503);

  const today = indiaToday();
  let trades;
  try {
    const session = await kotakLogin(cfg, totpCode(cfg.auto.totpSecret), cfg.auto.mpin);
    trades = (await kotakRead(session, today)).trades;
  } catch (err) {
    console.error("kotak daily: read failed", (err as Error)?.message);
    return json({ ok: false, reason: "kotak" }, 502);
  }
  if (!trades.length) return json({ ok: true, trades: 0 });

  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: users, error } = await sb.auth.admin.listUsers({ perPage: 200 });
  if (error) return json({ ok: false, reason: "users" }, 502);
  const ids = users.users.filter((u) => u.email && emails.includes(u.email.toLowerCase())).map((u) => u.id);

  let saved = 0;
  for (const userId of ids) {
    // Written against the version read, like the app's own sync, so it never overwrites a newer copy.
    for (let attempt = 0; attempt < 3; attempt++) {
      const { data: row } = await sb.from("kv").select("value,version").eq("user_id", userId).eq("key", INBOX_KEY).maybeSingle();
      const value = JSON.stringify(mergeInbox(parseInbox(row?.value ?? null), trades, today));
      const now = new Date().toISOString();
      const done = row
        ? ((await sb.from("kv").update({ value, version: row.version + 1, updated_at: now }).eq("user_id", userId).eq("key", INBOX_KEY).eq("version", row.version).select("key")).data?.length ?? 0) > 0
        : !(await sb.from("kv").insert({ user_id: userId, key: INBOX_KEY, value, version: 1, updated_at: now })).error;
      if (done) {
        saved++;
        break;
      }
    }
  }
  return json({ ok: true, trades: trades.length, saved });
}
