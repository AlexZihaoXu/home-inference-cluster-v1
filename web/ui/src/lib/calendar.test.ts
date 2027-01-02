import { expect, test } from "bun:test";
import { addDays, addMonths, canTurn, cells, isDay, keyTo, titleOf } from "./calendar";

const [MIN, MAX] = ["2020-01-01", "2027-01-02"];

test("days of a month, in whole weeks from Sunday", () => {
  const c = cells("2027-01-02", "days", MIN, MAX);
  expect([c.length, c[0]!.day, c[5]!.day, c[41]!.day]).toEqual([42, "2026-12-27", "2027-01-01", "2027-02-06"]);
  expect(c.filter((x) => !x.other).length).toBe(31);
  expect(c.filter((x) => !x.off).map((x) => x.text).join()).toBe("27,28,29,30,31,1,2"); // nothing after today
  expect(c[6]!.name).toBe("Saturday, January 2, 2027");
  expect(cells("2026-02-10", "days", MIN, MAX)[0]!.day).toBe("2026-02-01"); // begins on a Sunday
});

test("months and years keep the day where they can", () => {
  const m = cells("2026-03-31", "months", MIN, MAX);
  expect([m[1]!.day, m[1]!.text, m[1]!.name, m[11]!.day]).toEqual(["2026-02-28", "Feb", "February 2026", "2026-12-31"]);
  expect(cells("2027-01-02", "months", MIN, MAX).map((x) => x.off)).toEqual([false, ...Array(11).fill(true)]);
  const y = cells("2024-02-29", "years", MIN, MAX);
  expect([y[0]!.text, y[11]!.text, y[11]!.day]).toEqual(["2016", "2027", "2027-02-28"]);
  expect(y.filter((x) => x.off).map((x) => x.text)).toEqual(["2016", "2017", "2018", "2019"]);
});

test("steps over months, years and a change of the clocks", () => {
  expect([addDays("2026-12-31", 1), addDays("2026-03-07", 2), addMonths("2026-12-31", 2), addMonths("2026-01-15", -1)]).toEqual(["2027-01-01", "2026-03-09", "2027-02-28", "2025-12-15"]);
  expect(["2026-02-29", "2026-2-1", "", "2024-02-29"].map(isDay)).toEqual([false, false, false, true]);
});

test("titles, turning pages and keys", () => {
  expect([titleOf("2027-01-02", "days"), titleOf("2027-01-02", "months"), titleOf("2027-01-02", "years")]).toEqual(["January 2027", "2027", "2016 – 2027"]);
  expect([canTurn(MAX, "days", 1, MIN, MAX), canTurn(MAX, "days", -1, MIN, MAX), canTurn("2020-01-20", "days", -1, MIN, MAX), canTurn("2026-12-31", "days", 1, MIN, MAX)]).toEqual([false, true, false, true]);
  const k = (key: string, view: "days" | "months" | "years" = "days", shift = false) => keyTo(key, shift, "2026-12-30", view);
  expect([k("ArrowLeft"), k("ArrowDown"), k("Home"), k("End"), k("PageUp"), k("PageUp", "days", true), k("a")]).toEqual(["2026-12-29", "2027-01-06", "2026-12-27", "2027-01-02", "2026-11-30", "2025-12-30", null]);
  expect([k("ArrowUp", "months"), k("Home", "months"), k("ArrowRight", "years"), k("PageDown", "months")]).toEqual(["2026-09-30", "2026-10-30", "2027-12-30", "2027-12-30"]);
});
