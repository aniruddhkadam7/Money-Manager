/** What the app and the morning-reminder cron (app/api/reminders/daily) both read: kept free of browser code. */
export const PUSH_SUBSCRIPTIONS_KEY = "money-manager:v1:push-subscriptions";
export const REMINDER_SCHEDULE_KEY = "money-manager:v1:reminder-schedule";

/** One thing coming up, as the morning notification words it. */
export interface ScheduledReminder {
  id: string;
  title: string;
  dueDate: string;
  /** The notification's text the day before, and on the day. */
  tomorrow: string;
  today: string;
  url: string;
}

export interface ReminderSchedule {
  /** When the app last wrote it (the server says nothing from a schedule weeks old). */
  at: string;
  /** The app's today when written. */
  day: string;
  items: ScheduledReminder[];
}
