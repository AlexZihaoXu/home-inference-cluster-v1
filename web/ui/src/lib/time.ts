// Date and time labels like the reference: "Saturday 4:47 PM" in the chat, "Dec 19, 4:47 PM" in menus.

const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Separator label: today, a weekday within the last week, or a date. */
export function separatorLabel(ts: number, now = new Date()): string {
  const d = new Date(ts);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return `Today ${time(d)}`;
  if (days === 1) return `Yesterday ${time(d)}`;
  if (days < 7) return `${d.toLocaleDateString(undefined, { weekday: "long" })} ${time(d)}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })}, ${time(d)}`;
}

/** "Dec 19, 4:47 PM" (with the year when it isn't this year). */
export function dateTimeLabel(ts: number, now = new Date()): string {
  const d = new Date(ts);
  const sameYear = d.getFullYear() === now.getFullYear();
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })}, ${time(d)}`;
}

/** Show a separator before a message when the day changed or an hour passed. */
export function needsSeparator(prev: number | null, cur: number): boolean {
  if (prev === null) return true;
  return startOfDay(new Date(prev)) !== startOfDay(new Date(cur)) || cur - prev > 3_600_000;
}

/** "Today", "Friday", "Dec 1": the day is enough in a list. */
export const dayLabel = (ts: number, now = new Date()) => separatorLabel(ts, now).replace(/,? \d+:\d\d.*$/, "");
/** The same in the middle of a sentence. */
export const dayInText = (ts: number, now = new Date()) => dayLabel(ts, now).replace(/^(Today|Yesterday)/, (w) => w.toLowerCase());
/** When something was last used, in a list: the time for today, else the day. */
export const lastUsedLabel = (ts: number, now = new Date()) => (startOfDay(new Date(ts)) === startOfDay(now) ? time(new Date(ts)) : dayLabel(ts, now));
/** When something ends, after "until": "today at 4:47 PM", "tomorrow at 4:47 PM", "Dec 27 at 4:47 PM". */
export function untilLabel(ts: number, now = new Date()): string {
  const d = new Date(ts);
  const days = Math.round((startOfDay(d) - startOfDay(now)) / 86_400_000);
  return `${days === 0 ? "today" : days === 1 ? "tomorrow" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} at ${time(d)}`;
}
/** "4:47 PM". */
export const timeLabel = (ts: number) => time(new Date(ts));
/** The heading over a day's rows: "Today", "Yesterday", "Friday, Dec 18". */
export function separatorDay(ts: number, now = new Date()): string {
  const d = new Date(ts);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days <= 1) return days <= 0 ? "Today" : "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
