// When a job runs: read from what the model wrote, the next time, and both in words. In the computer's own time zone, by its calendar: 09:00 is 09:00 also after the clocks change.

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const, MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
type Day = (typeof DAYS)[number];
/** `at`: "08:30", in order. `every`: ms. */
export type When = { at: string[]; days?: Day[] } | { every: number };

const MIN = 45_000, MOST = 7 * 86_400_000, TIMES = 24;
const UNITS: Record<string, [number, string]> = { s: [1000, "second"], m: [60_000, "minute"], h: [3_600_000, "hour"] };
const two = (n: number) => String(n).padStart(2, "0"), cap = (d: string) => d[0]!.toUpperCase() + d.slice(1);
const list = (all: readonly string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);

/** The errors say what is right. */
export function whenOf(a: { at?: unknown; days?: unknown; every?: unknown }): When {
  const some = (v: unknown) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);
  if (some(a.at) === some(a.every)) throw new Error('Give either `at`, times of the day like ["08:30", "17:00"], or `every`, like "10m".');
  if (some(a.every)) {
    if (some(a.days)) throw new Error('`days` goes with `at`, not with `every`: "at": ["09:00"], "days": ["mon", "thu"].');
    const m = /^\s*(\d+(?:\.\d+)?)\s*(s|m|h)[a-z]*\s*$/i.exec(String(a.every)), every = m ? Math.round(Number(m[1]) * UNITS[m[2]!.toLowerCase()]![0]) : NaN;
    if (Number.isNaN(every)) throw new Error('Write `every` with seconds, minutes or hours: "45s", "10m" or "2h".');
    if (every < MIN) throw new Error("`every` must be at least 45 seconds. For something faster watch it with monitor.");
    if (every > MOST) throw new Error('`every` can be at most 7 days ("168h"). Use `at` with `days` instead.');
    return { every };
  }
  const at = [...new Set([a.at].flat().map((t) => { const m = /^\s*(\d{1,2}):(\d\d)\s*$/.exec(String(t)); if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`"${String(t).slice(0, 40)}" isn't a time of the day. Write it with 24 hours, like "08:30" or "17:00".`); return `${two(Number(m[1]))}:${m[2]}`; }))].sort();
  if (at.length > TIMES) throw new Error(`\`at\` can have at most ${TIMES} times. Use \`every\` instead.`);
  if (!some(a.days)) return { at };
  const days = new Set([a.days].flat().map((d) => { const day = DAYS.find((x) => new RegExp(`^${x}`, "i").test(String(d).trim())); if (!day) throw new Error(`"${String(d).slice(0, 40)}" isn't a day. Use mon, tue, wed, thu, fri, sat, sun.`); return day; }));
  return days.size === 7 ? { at } : { at, days: [...DAYS.slice(1), DAYS[0]].filter((d) => days.has(d)) };
}

/** The first time after `now`. */
export function after(w: When, now: number): number {
  if ("every" in w) return now + w.every;
  const d = new Date(now);
  // A time that a day doesn't have, as the clocks change, is an hour later on it.
  for (let i = 0; i < 9; i++) for (const t of w.at) {
    const [h, m] = t.split(":").map(Number) as [number, number], x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, h, m);
    if (x.getTime() > now && (!w.days || w.days.includes(DAYS[x.getDay()]!))) return x.getTime();
  }
  throw new Error("there is no such time");
}

/** "every 10 minutes", "every day at 08:30 and 17:00", "every Mon and Thu at 09:00" */
export function words(w: When): string {
  if ("at" in w) return `every ${w.days ? list(w.days.map(cap)) : "day"} at ${list(w.at)}`;
  const [ms, unit] = Object.values(UNITS).findLast(([ms]) => w.every % ms === 0) ?? [1000, "second"], n = w.every / ms;
  return n === 1 ? `every ${unit}` : `every ${Number(n.toFixed(1))} ${unit}s`;
}
/** "14:05", and "Fri 26 Dec 14:05"; with seconds if they matter. */
export const clock = (ms: number, seconds = false): string => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}${seconds ? `:${two(d.getSeconds())}` : ""}`; };
export const stamp = (ms: number, seconds = false): string => { const d = new Date(ms); return `${cap(DAYS[d.getDay()]!)} ${d.getDate()} ${MONTHS[d.getMonth()]} ${clock(ms, seconds)}`; };
/** The next few from `from` on, on one line. */
export function nextRuns(w: When, from: number, n = 3): string {
  const all = [from], seconds = "every" in w && w.every % 60_000 !== 0;
  while (all.length < n) all.push(after(w, all.at(-1)!));
  return all.slice(0, n).map((t) => stamp(t, seconds)).join(", ");
}
