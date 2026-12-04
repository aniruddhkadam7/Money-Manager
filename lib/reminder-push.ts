import { appStorage } from "@/lib/cloud/sync";

/**
 * Reminders that arrive with the app closed. The app keeps two things in your synced data: the devices to notify
 * (their push subscriptions) and what's coming up, already worded. Each morning the server (a Vercel cron, see
 * app/api/reminders/daily) sends whatever falls due tomorrow or today to every device on the list.
 */
import { PUSH_SUBSCRIPTIONS_KEY, REMINDER_SCHEDULE_KEY, type ReminderSchedule, type ScheduledReminder } from "./reminder-push-shared";

export { PUSH_SUBSCRIPTIONS_KEY, REMINDER_SCHEDULE_KEY, type ReminderSchedule, type ScheduledReminder };

type StoredSubscription = PushSubscriptionJSON & { endpoint: string };

const readSubscriptions = (): StoredSubscription[] => {
  try {
    const list: unknown = JSON.parse(appStorage.getItem(PUSH_SUBSCRIPTIONS_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((s): s is StoredSubscription => !!s && typeof s.endpoint === "string") : [];
  } catch {
    return [];
  }
};

/** The VAPID public key as the bytes pushManager wants. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Signs this device up for reminders with the app closed (once permission is given). False when it can't. */
export async function subscribeToPush(reg: ServiceWorkerRegistration): Promise<boolean> {
  const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!key || !("pushManager" in reg)) return false;
  try {
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
    const json = sub.toJSON() as StoredSubscription;
    const others = readSubscriptions().filter((s) => s.endpoint !== json.endpoint);
    appStorage.setItem(PUSH_SUBSCRIPTIONS_KEY, JSON.stringify([...others, json]));
    return true;
  } catch {
    return false;
  }
}

/** Stops reminders reaching this device with the app closed. */
export async function unsubscribeFromPush(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    appStorage.setItem(PUSH_SUBSCRIPTIONS_KEY, JSON.stringify(readSubscriptions().filter((s) => s.endpoint !== sub.endpoint)));
    await sub.unsubscribe();
  } catch {
    // Already gone.
  }
}

/** Whether this device gets the morning reminders (so the app needn't pop the same one up again). */
export async function pushedHere(): Promise<boolean> {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    return !!sub && readSubscriptions().some((s) => s.endpoint === sub.endpoint);
  } catch {
    return false;
  }
}

/** Saves what's coming up for the morning reminders, only when it changed (it syncs). */
export function saveReminderSchedule(items: ScheduledReminder[], today: string) {
  let prev: ReminderSchedule | null = null;
  try {
    prev = JSON.parse(appStorage.getItem(REMINDER_SCHEDULE_KEY) ?? "null");
  } catch {
    prev = null;
  }
  // Rewritten when what's in it changes, or once a day so the server knows it's current.
  if (prev && prev.day === today && JSON.stringify(prev.items) === JSON.stringify(items)) return;
  appStorage.setItem(REMINDER_SCHEDULE_KEY, JSON.stringify({ at: new Date().toISOString(), day: today, items } satisfies ReminderSchedule));
}
