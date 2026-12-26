// When a job runs: what the model may write, the next time, and how it's said.

import { afterAll, expect, test } from "bun:test";
import { after, nextRuns, stamp, whenOf, words } from "../hic-cron/src/times.ts";

const zone = process.env.TZ;
process.env.TZ = "America/New_York";
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
const at = (s: string) => new Date(s).getTime();

test("what may be written, and what each error says", () => {
  expect(whenOf({ at: ["17:00", "8:30", "08:30"] })).toEqual({ at: ["08:30", "17:00"] });
  expect(whenOf({ at: ["09:00"], days: ["Thu", "monday"] })).toEqual({ at: ["09:00"], days: ["mon", "thu"] });
  expect(whenOf({ at: "09:00", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] })).toEqual({ at: ["09:00"] });
  expect([whenOf({ every: "45s" }), whenOf({ every: "10m" }), whenOf({ every: "2h" }), whenOf({ every: "1.5 hours" }), whenOf({ every: "90 min" })]).toEqual([45_000, 600_000, 7_200_000, 5_400_000, 5_400_000].map((every) => ({ every })));
  const no = (a: object) => { try { whenOf(a); } catch (e) { return (e as Error).message; } return "fine"; };
  for (const a of [{}, { at: ["09:00"], every: "10m" }, { at: [] }]) expect(no(a)).toStartWith("Give either `at`");
  expect(no({ every: "10m", days: ["mon"] })).toStartWith("`days` goes with `at`");
  expect([no({ every: "44s" }), no({ every: "0m" })]).toEqual(Array(2).fill("`every` must be at least 45 seconds. For something faster watch it with monitor."));
  expect([no({ every: "10" }), no({ every: "*/5 * * * *" }), no({ every: "2d" })]).toEqual(Array(3).fill('Write `every` with seconds, minutes or hours: "45s", "10m" or "2h".'));
  expect(no({ every: "200h" })).toStartWith("`every` can be at most 7 days");
  for (const t of ["24:00", "9", "9pm", "12:60"]) expect(no({ at: [t] })).toStartWith(`"${t}" isn't a time of the day.`);
  expect(no({ at: ["09:00"], days: ["someday"] })).toStartWith('"someday" isn\'t a day.');
});

test("the next times, over midnight and over days", () => {
  const w = whenOf({ at: ["08:30", "17:00"] }), week = whenOf({ at: ["09:00"], days: ["mon", "thu"] }), now = at("2026-12-25T16:59:59"); // a Friday
  expect(nextRuns(w, after(w, now))).toBe("Fri 25 Dec 17:00, Sat 26 Dec 08:30, Sat 26 Dec 17:00");
  // The very moment isn't after itself: nothing runs twice.
  expect(stamp(after(w, at("2026-12-25T17:00:00")))).toBe("Sat 26 Dec 08:30");
  expect(nextRuns(week, after(week, now))).toBe("Mon 28 Dec 09:00, Thu 31 Dec 09:00, Mon 4 Jan 09:00");
  const same = whenOf({ at: ["09:00"], days: ["fri"] });
  expect(stamp(after(same, now))).toBe("Fri 1 Jan 09:00");
  expect(nextRuns(whenOf({ every: "45s" }), now)).toBe("Fri 25 Dec 16:59:59, Fri 25 Dec 17:00:44, Fri 25 Dec 17:01:29");
});

test("when the clocks change it stays the same time of the day, and each day has one", () => {
  const nine = whenOf({ at: ["09:00"] }), half = whenOf({ at: ["01:30"] }), gone = whenOf({ at: ["02:30"] });
  expect(after(nine, at("2026-03-07T10:00:00")) - at("2026-03-07T09:00:00")).toBe(23 * 3_600_000);
  // 01:30 comes twice on that night, and counts once.
  const first = after(half, at("2026-10-31T12:00:00"));
  expect([stamp(first), stamp(after(half, first)), after(half, first) - first]).toEqual(["Sun 1 Nov 01:30", "Mon 2 Nov 01:30", 25 * 3_600_000]);
  // 02:30 doesn't come on that night.
  expect(nextRuns(gone, after(gone, at("2026-03-07T12:00:00")), 2)).toBe("Sun 8 Mar 03:30, Mon 9 Mar 02:30");
});

test("in words", () => {
  expect([{ every: "45s" }, { every: "1m" }, { every: "90s" }, { every: "10m" }, { every: "90m" }, { every: "1h" }, { every: "2h" }].map((a) => words(whenOf(a)))).toEqual(["every 45 seconds", "every minute", "every 90 seconds", "every 10 minutes", "every 90 minutes", "every hour", "every 2 hours"]);
  expect([{ at: ["08:30"] }, { at: ["08:30", "12:00", "17:00"] }, { at: ["09:00"], days: ["mon", "thu"] }, { at: ["09:00"], days: ["sun"] }].map((a) => words(whenOf(a)))).toEqual(["every day at 08:30", "every day at 08:30, 12:00 and 17:00", "every Mon and Thu at 09:00", "every Sun at 09:00"]);
});
