// Days in someone's time zone, daylight saving included.

import { describe, expect, test } from "bun:test";
import { addDays, cut, daysBetween, isDay, type Period, resolve, unitFor, Zone } from "../src/usage/calendar.ts";

const H = 3_600_000;
const toronto = new Zone("America/Toronto");
const iso = (ts: number) => new Date(ts).toISOString().slice(0, 16);

describe("when a day begins", () => {
  test("in Toronto, winter and summer", () => {
    expect(iso(toronto.startOf("2026-12-22"))).toBe("2026-12-22T05:00");
    expect(iso(toronto.startOf("2026-07-01"))).toBe("2026-07-01T04:00");
    expect(toronto.dayOf(Date.parse("2026-12-22T04:59:59Z"))).toBe("2026-12-21");
    expect(toronto.dayOf(Date.parse("2026-12-22T05:00:00Z"))).toBe("2026-12-22");
  });

  test("where the offset isn't a whole hour, and far from UTC", () => {
    expect(iso(new Zone("Asia/Kathmandu").startOf("2026-12-22"))).toBe("2026-12-21T18:15");
    expect(iso(new Zone("Pacific/Kiritimati").startOf("2026-12-22"))).toBe("2026-12-21T10:00");
    expect(iso(new Zone("Pacific/Pago_Pago").startOf("2026-12-22"))).toBe("2026-12-22T11:00");
  });

  test("where the clock is set at midnight: 0:00 doesn't exist, or exists twice", () => {
    const cairo = new Zone("Africa/Cairo"); // 2026-04-24: 0:00 becomes 1:00
    expect(iso(cairo.startOf("2026-04-24"))).toBe("2026-04-23T22:00");
    expect(cairo.dayOf(cairo.startOf("2026-04-24"))).toBe("2026-04-24");
    expect(cairo.dayOf(cairo.startOf("2026-04-24") - 1)).toBe("2026-04-23");
    const havana = new Zone("America/Havana"); // 2026-11-01: 1:00 becomes 0:00
    expect(iso(havana.startOf("2026-11-01"))).toBe("2026-11-01T04:00");
    expect(havana.startOf("2026-11-02") - havana.startOf("2026-11-01")).toBe(25 * H);
  });

  test("a zone that doesn't exist", () => {
    expect(() => new Zone("Mars/Olympus")).toThrow(RangeError);
  });
});

describe("cutting a period up", () => {
  const whole = (zone: Zone, from: string, to: string, unit: "hour" | "day" | "week" | "month") => {
    const spans = cut(zone, from, to, unit);
    expect(spans[0]!.start).toBe(zone.startOf(from));
    expect(spans.at(-1)!.end).toBe(zone.startOf(addDays(to, 1)));
    spans.forEach((s, i) => {
      expect(s.end).toBeGreaterThan(s.start);
      if (i) expect(s.start).toBe(spans[i - 1]!.end); // nothing between, nothing twice
    });
    return spans;
  };

  test("hours: 24, but 23 and 25 when the clock is set", () => {
    expect(whole(toronto, "2026-12-22", "2026-12-22", "hour")).toHaveLength(24);
    expect(whole(toronto, "2026-03-08", "2026-03-08", "hour")).toHaveLength(23);
    expect(whole(toronto, "2026-11-01", "2026-11-01", "hour")).toHaveLength(25);
  });

  test("days over both changes of the clock", () => {
    const march = whole(toronto, "2026-03-06", "2026-03-10", "day").map((s) => (s.end - s.start) / H);
    expect(march).toEqual([24, 24, 23, 24, 24]);
    expect(whole(toronto, "2026-10-31", "2026-11-02", "day").map((s) => (s.end - s.start) / H)).toEqual([24, 25, 24]);
  });

  test("weeks from Monday and months, cut off at the ends", () => {
    const weeks = whole(toronto, "2026-09-02", "2026-12-22", "week"); // a Wednesday to a Tuesday
    expect(weeks.slice(0, 2).map((w) => toronto.dayOf(w.start))).toEqual(["2026-09-02", "2026-09-07"]);
    const months = whole(toronto, "2025-11-15", "2026-02-03", "month");
    expect(months.map((m) => toronto.dayOf(m.start))).toEqual(["2025-11-15", "2025-12-01", "2026-01-01", "2026-02-01"]);
  });

  test("never too many columns", () => {
    for (const days of [1, 2, 7, 31, 62, 63, 200, 201, 366, 3000]) {
      const n = cut(new Zone("UTC"), "2020-01-01", addDays("2020-01-01", days - 1), unitFor(days)).length;
      expect(n).toBeLessThanOrEqual(100);
    }
  });
});

describe("periods", () => {
  const now = Date.parse("2026-12-22T19:30:00Z"); // 14:30 in Toronto
  const at = (p: Period, o: { now?: number; first?: number | null } = {}) => resolve(p, toronto, o.now ?? now, o.first ?? null);
  const span = (s: { start: number; end: number } | null) => s && [iso(s.start), iso(s.end)];

  test("today, against yesterday up to the same time", () => {
    const r = at({ kind: "today" });
    expect([r.from, r.to, r.days, r.unit]).toEqual(["2026-12-22", "2026-12-22", 1, "hour"]);
    expect(span(r.before)).toEqual(["2026-12-21T05:00", "2026-12-21T19:30"]);
  });

  test("7 and 30 days end today", () => {
    const r = at({ kind: "7d" });
    expect([r.from, r.to, r.spans.length]).toEqual(["2026-12-16", "2026-12-22", 7]);
    expect(span(r.before)).toEqual(["2026-12-09T05:00", "2026-12-15T19:30"]);
    expect(at({ kind: "30d" })).toMatchObject({ from: "2026-11-23", days: 30, unit: "day" });
  });

  test("this month against the same part of the last one, also when that one is shorter", () => {
    expect(span(at({ kind: "month" }).before)).toEqual(["2026-11-01T04:00", "2026-11-22T19:30"]);
    const r = at({ kind: "month" }, { now: Date.parse("2026-03-31T16:00:00Z") });
    expect([r.from, r.to]).toEqual(["2026-03-01", "2026-03-31"]);
    expect(span(r.before)).toEqual(["2026-02-01T05:00", "2026-03-01T05:00"]); // all of February
  });

  test("days of one's own: whole ones against whole ones", () => {
    const r = at({ kind: "custom", from: "2026-12-01", to: "2026-12-10" });
    expect([r.days, r.unit]).toEqual([10, "day"]);
    expect(span(r.before)).toEqual(["2026-11-21T05:00", "2026-12-01T05:00"]);
  });

  test("all: from the first use, compared with nothing", () => {
    expect(at({ kind: "all" }, { first: Date.parse("2025-02-03T03:00:00Z") })).toMatchObject({ from: "2025-02-02", to: "2026-12-22", unit: "month", before: null });
    expect(at({ kind: "all" })).toMatchObject({ from: "2026-12-22", unit: "hour" });
  });

  test("dates", () => {
    expect(["2026-02-29", "2026-13-01", "26-01-01", "2026-1-1", "", null, 5, "2026-02-28T00:00"].map(isDay)).toEqual(Array(8).fill(false));
    expect(isDay("2028-02-29")).toBe(true);
    expect(daysBetween("2026-03-01", "2026-11-01")).toBe(245);
  });
});
