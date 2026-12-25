// Days, weeks and months in someone's time zone, for the usage pages. A day starts when its date begins there: with
// daylight saving it has 23, 24 or 25 hours, and in some places it doesn't start at 0:00.

/** "2026-12-22". */
export type Day = string;
export type Unit = "hour" | "day" | "week" | "month";
export interface Span { start: number; end: number }

const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const utc = (day: Day) => Date.parse(`${day}T00:00:00Z`);
const dayOfUtc = (ts: number): Day => new Date(ts).toISOString().slice(0, 10);

export const isDay = (s: unknown): s is Day => typeof s === "string" && /^20\d\d-\d\d-\d\d$/.test(s) && Number.isFinite(utc(s)) && dayOfUtc(utc(s)) === s;
export const addDays = (day: Day, n: number): Day => dayOfUtc(utc(day) + n * DAY);
/** How many days from one to another; 0 for the same. */
export const daysBetween = (from: Day, to: Day) => Math.round((utc(to) - utc(from)) / DAY);
export const isWeekend = (day: Day) => [0, 6].includes(new Date(utc(day)).getUTCDay());
const monthOf = (day: Day): Day => `${day.slice(0, 8)}01`;
const addMonths = (month: Day, n: number): Day => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return dayOfUtc(Date.UTC(y, m - 1 + n, 1));
};
/** The Monday of a day's week. */
const weekOf = (day: Day): Day => addDays(day, -((new Date(utc(day)).getUTCDay() + 6) % 7));

export class Zone {
  private readonly format: Intl.DateTimeFormat;
  /** Throws a RangeError for a zone that doesn't exist. */
  constructor(readonly name: string) {
    this.format = new Intl.DateTimeFormat("en-US", { timeZone: name, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  /** What the clock there shows, as if it were UTC, minus the time itself. */
  private offset(ts: number): number {
    const p: Record<string, number> = {};
    for (const { type, value } of this.format.formatToParts(ts)) p[type] = Number(value);
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(ts / 1000) * 1000;
  }

  dayOf(ts: number): Day {
    return dayOfUtc(ts + this.offset(ts));
  }

  /** What the calendar and the clock there show; `minute`: since 0:00. */
  clock(ts: number): { day: Day; minute: number } {
    const wall = ts + this.offset(ts);
    return { day: dayOfUtc(wall), minute: Math.floor((wall % DAY) / 60_000) };
  }

  /** When a day begins. */
  startOf(day: Day): number {
    const midnight = utc(day);
    const [before, after] = [this.offset(midnight - DAY), this.offset(midnight + DAY)];
    const times = [midnight - before, midnight - after].filter((t) => t + this.offset(t) === midnight);
    // Twice 0:00 (the clock was set back over it): the first. Never 0:00 (it was set forward over it): when it was set.
    return times.length ? Math.min(...times) : midnight - before;
  }
}

/** The whole period cut into hours, days, weeks (from Monday) or months: together they are exactly the period. */
export function cut(zone: Zone, from: Day, to: Day, unit: Unit): Span[] {
  const [start, end] = [zone.startOf(from), zone.startOf(addDays(to, 1))];
  const starts: number[] = [];
  if (unit === "hour") for (let t = start; t < end; t += HOUR) starts.push(t);
  else {
    const next = (d: Day) => (unit === "day" ? addDays(d, 1) : unit === "week" ? addDays(d, 7) : addMonths(d, 1));
    for (let d = unit === "day" ? from : unit === "week" ? weekOf(from) : monthOf(from); daysBetween(d, to) >= 0; d = next(d)) starts.push(Math.max(start, zone.startOf(d)));
  }
  return starts.map((s, i) => ({ start: s, end: starts[i + 1] ?? end }));
}

/** Few enough columns to read, enough to see something. */
export const unitFor = (days: number): Unit => (days <= 1 ? "hour" : days <= 62 ? "day" : days <= 200 ? "week" : "month");

export type Period = { kind: "today" | "7d" | "30d" | "month" | "all" } | { kind: "custom"; from: Day; to: Day };
export const PERIODS = ["today", "7d", "30d", "month", "all"] as const;

export interface Resolved {
  from: Day;
  to: Day;
  days: number;
  unit: Unit;
  spans: Span[];
  /** What to compare with: as long before, and up to the same time of day if the period isn't over. Null: nothing. */
  before: Span | null;
}

/** `first`: when the first use was; null: there is none. */
export function resolve(period: Period, zone: Zone, now: number, first: number | null): Resolved {
  const today = zone.dayOf(now);
  const [from, to]: [Day, Day] =
    period.kind === "custom" ? [period.from, period.to]
    : period.kind === "today" ? [today, today]
    : period.kind === "7d" ? [addDays(today, -6), today]
    : period.kind === "30d" ? [addDays(today, -29), today]
    : period.kind === "month" ? [monthOf(today), today]
    : [first === null ? today : zone.dayOf(Math.min(first, now)), today];
  const days = daysBetween(from, to) + 1;
  const unit = unitFor(days);
  const spans = cut(zone, from, to, unit);
  const start = spans[0]!.start;

  let before: Span | null = null;
  if (period.kind !== "all") {
    const month = period.kind === "month";
    const beforeFrom = month ? addMonths(from, -1) : addDays(from, -days);
    // The day that is to the earlier period what the last day is to this one. (A shorter month ends earlier.)
    const lastDay = month ? addDays(beforeFrom, days - 1) : addDays(to, -days);
    const end = to === today ? zone.startOf(lastDay) + (now - zone.startOf(today)) : zone.startOf(addDays(lastDay, 1));
    before = { start: zone.startOf(beforeFrom), end: Math.min(end, start) };
  }
  return { from, to, days, unit, spans, before };
}
