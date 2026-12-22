// The period the usage pages show: in the address, so that a link or a reload shows the same, and remembered for the next
// visit. The server works out the days (server/src/usage/calendar.ts), in the time zone sent along.

import type { UsageReport } from "@/lib/api";

export type Period = { kind: "today" | "7d" | "30d" | "month" | "all" } | { kind: "custom"; from: string; to: string };
export const PRESETS = [
  { kind: "today", label: "Today" },
  { kind: "7d", label: "Last 7 days" },
  { kind: "30d", label: "Last 30 days" },
  { kind: "month", label: "This month" },
  { kind: "all", label: "All time" },
] as const;
export const DEFAULT_PERIOD: Period = { kind: "30d" };

const isDay = (s: string | null): s is string => s !== null && /^20\d\d-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s));

/** From an address; null if it names none. */
export function periodIn(q: URLSearchParams): Period | null {
  const [kind, from, to] = [q.get("period"), q.get("from"), q.get("to")];
  if (kind === "custom") return isDay(from) && isDay(to) && from <= to ? { kind, from, to } : null;
  const preset = PRESETS.find((p) => p.kind === kind);
  return preset ? { kind: preset.kind } : null;
}

/** For the address and the server. */
export const periodQuery = (p: Period): Record<string, string> => (p.kind === "custom" ? { period: p.kind, from: p.from, to: p.to } : { period: p.kind });

const KEY = "usage-period";
export function rememberedPeriod(): Period {
  try {
    return periodIn(new URLSearchParams(localStorage.getItem(KEY) ?? "")) ?? DEFAULT_PERIOD;
  } catch {
    return DEFAULT_PERIOD; // storage is blocked
  }
}
export function rememberPeriod(p: Period) {
  try {
    localStorage.setItem(KEY, new URLSearchParams(periodQuery(p)).toString());
  } catch {
    // storage is blocked: the address still has it
  }
}

export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** A day's date as local time at noon, so that no time zone can move it to another day. */
export const noon = (day: string) => new Date(`${day}T12:00:00`);
export const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** "Dec 22", "Dec 16 – 22", "Nov 23 – Dec 22", with years when they aren't this one. */
export function rangeLabel(from: string, to: string, now = new Date()): string {
  const [a, b] = [noon(from), noon(to)];
  const year = a.getFullYear() !== b.getFullYear() || b.getFullYear() !== now.getFullYear();
  const day = (d: Date, y: boolean) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(y ? { year: "numeric" } : {}) });
  if (from === to) return day(b, year);
  if (a.getFullYear() !== b.getFullYear()) return `${day(a, true)} – ${day(b, true)}`;
  if (a.getMonth() === b.getMonth()) return `${day(a, false)} – ${b.getDate()}${year ? `, ${b.getFullYear()}` : ""}`;
  return `${day(a, false)} – ${day(b, year)}`;
}

export const periodLabel = (p: Period) => (p.kind === "custom" ? rangeLabel(p.from, p.to) : PRESETS.find((x) => x.kind === p.kind)!.label);

/** The line under a page's title: the days shown, or how many they are where the picker has them already. */
export const daysLabel = (p: Period, r: Pick<UsageReport, "from" | "to" | "days"> | null) =>
  !r ? "\u00a0" : p.kind === "custom" ? `${r.days} ${r.days === 1 ? "day" : "days"}` : rangeLabel(r.from, r.to);

/** What a comparison is with: "… than the 7 days before". */
export function beforeLabel(p: Period, r: Pick<UsageReport, "days">): string {
  if (p.kind === "today") return "yesterday by this time";
  if (p.kind === "month") return "last month by this day";
  return r.days === 1 ? "the day before" : `the ${r.days} days before`;
}

/** The names of a chart's column: a short one for the axis, a full one for the tooltip and the table. */
export function spanLabels(s: { start: number; end: number }, unit: UsageReport["unit"], tz: string, now = new Date()): { axis: string; full: string } {
  const f = (ts: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(ts);
  const last = s.end - 1;
  const year = f(s.start, { year: "numeric" });
  const other = year !== f(now.getTime(), { year: "numeric" }) ? `, ${year}` : "";
  const day = (ts: number) => f(ts, { month: "short", day: "numeric" });
  switch (unit) {
    case "hour": {
      const hour = (ts: number) => f(ts, { hour: "numeric" });
      return { axis: hour(s.start), full: `${day(s.start)}, ${hour(s.start)} – ${hour(s.end)}` };
    }
    case "day":
      return { axis: day(s.start), full: `${f(s.start, { weekday: "short" })}, ${day(s.start)}${other}` };
    case "week":
      return { axis: day(s.start), full: `${day(s.start)}${day(s.start) === day(last) ? "" : ` – ${f(s.start, { month: "short" }) === f(last, { month: "short" }) ? f(last, { day: "numeric" }) : day(last)}`}${other}` };
    case "month":
      return { axis: f(s.start, { month: "short" }) + (f(s.start, { month: "numeric" }) === "1" ? ` ${year}` : ""), full: `${f(s.start, { month: "long" })} ${year}` };
  }
}
