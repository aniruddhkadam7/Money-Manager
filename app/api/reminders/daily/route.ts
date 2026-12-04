import { createClient } from "@supabase/supabase-js";
import { sendNotification, setVapidDetails, type PushSubscription } from "web-push";
import { PUSH_SUBSCRIPTIONS_KEY, REMINDER_SCHEDULE_KEY, type ReminderSchedule } from "@/lib/reminder-push-shared";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
/** A day in India, `offset` days from today. */
const indiaDay = (offset = 0) => new Date(Date.now() + 5.5 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);
/** A schedule this old means the app hasn't been opened in a long while: its dates may have moved since. */
const STALE_DAYS = 60;

/**
 * Called by a Vercel cron (vercel.json) each morning: sends a notification to every device you turned Bill reminders
 * on for, for each bill, subscription, EMI or debt due tomorrow (a day ahead) or today, even with the app closed.
 * What's due comes from the schedule the app saves in your synced data whenever it opens (lib/reminder-push.ts).
 * Only Vercel's cron can call it (CRON_SECRET).
 */
export async function GET(req: Request) {
  const env = process.env;
  const secret = env.CRON_SECRET?.trim();
  if (!secret) return json({ ok: false, reason: "not_configured" }, 503);
  if (req.headers.get("authorization") !== `Bearer ${secret}`) return json({ ok: false }, 401);

  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = env.SUPABASE_SECRET_KEY?.trim();
  const publicKey = env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const emails = (env.ALLOWED_EMAIL ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!url || !key || !publicKey || !privateKey || !emails.length) return json({ ok: false, reason: "not_configured" }, 503);
  setVapidDetails(env.VAPID_SUBJECT?.trim() || "mailto:reminders@example.com", publicKey, privateKey);

  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: users, error } = await sb.auth.admin.listUsers({ perPage: 200 });
  if (error) return json({ ok: false, reason: "users" }, 502);
  const ids = users.users.filter((u) => u.email && emails.includes(u.email.toLowerCase())).map((u) => u.id);

  const today = indiaDay();
  const tomorrow = indiaDay(1);
  let sent = 0;
  for (const userId of ids) {
    const { data: rows } = await sb.from("kv").select("key,value,version").eq("user_id", userId).in("key", [PUSH_SUBSCRIPTIONS_KEY, REMINDER_SCHEDULE_KEY]);
    const row = (k: string) => rows?.find((r) => r.key === k);
    let schedule: ReminderSchedule | null = null;
    let subs: (PushSubscription & { endpoint: string })[] = [];
    try {
      schedule = JSON.parse(row(REMINDER_SCHEDULE_KEY)?.value ?? "null");
      subs = JSON.parse(row(PUSH_SUBSCRIPTIONS_KEY)?.value ?? "[]");
    } catch {
      continue;
    }
    if (!schedule?.items?.length || !subs.length) continue;
    if (Date.now() - Date.parse(schedule.at) > STALE_DAYS * 86_400_000) continue;

    const due = schedule.items.flatMap((r) =>
      r.dueDate === tomorrow ? [{ ...r, body: r.tomorrow }] : r.dueDate === today ? [{ ...r, body: r.today }] : [],
    );
    if (!due.length) continue;

    const gone = new Set<string>();
    for (const sub of subs) {
      for (const r of due) {
        try {
          await sendNotification(sub, JSON.stringify({ title: r.title, body: r.body, url: r.url, tag: `${r.id}:${r.dueDate === today ? "today" : "tomorrow"}` }), { TTL: 12 * 3600 });
          sent++;
        } catch (err) {
          // The browser dropped this subscription (app uninstalled, notifications turned off): forget it.
          const code = (err as { statusCode?: number })?.statusCode;
          if (code === 404 || code === 410) {
            gone.add(sub.endpoint);
            break;
          }
          console.error("reminders daily: push failed", code);
        }
      }
    }
    if (gone.size) {
      const subsRow = row(PUSH_SUBSCRIPTIONS_KEY)!;
      const value = JSON.stringify(subs.filter((s) => !gone.has(s.endpoint)));
      // Against the version read, so a device signing up meanwhile isn't lost.
      await sb.from("kv").update({ value, version: subsRow.version + 1, updated_at: new Date().toISOString() }).eq("user_id", userId).eq("key", PUSH_SUBSCRIPTIONS_KEY).eq("version", subsRow.version);
    }
  }
  return json({ ok: true, sent });
}
