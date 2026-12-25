import { expect, test } from "bun:test";
import type { ElectricityPlan } from "@/lib/api";
import { addPiece, addSheet, centsText, clock, dayOf, draftOf, fieldOf, flat, planOf, setApart, sheetOn, sorted } from "./electricity-plan";

const PLAN: ElectricityPlan = {
  machine: { idleW: 30, workingW: 75, efficiency: 90 },
  price: {
    tz: "Europe/Paris", currency: "EUR", holidays: ["2026-12-25"],
    sheets: [
      { from: "2026-05-01", weekday: [{ from: "00:00", price: 10 }], weekend: [{ from: "00:00", price: 10 }], added: 0, losses: 0, tax: 0, rebate: 0 },
      { from: "2026-11-01", weekday: [{ from: "00:00", price: 10 }, { from: "07:00", price: 20.5 }], weekend: [{ from: "00:00", price: 10 }], added: 2, losses: 5, tax: 20, rebate: 10 },
    ],
  },
};
const read = (p: ReturnType<typeof planOf>) => ("plan" in p ? p.plan : p);

test("a plan stays what it is in the fields", () => {
  expect(read(planOf(sorted(draftOf(PLAN))))).toEqual(PLAN);
  expect(read(planOf(draftOf({ ...PLAN, price: null })))).toEqual({ ...PLAN, price: null });
  expect(draftOf(PLAN).price!.sheets.map((s) => s.apart)).toEqual([false, true]);
});

test("a day's price with everything in it", () => {
  const s = draftOf(PLAN).price!.sheets[1]!;
  const day = dayOf(s, false)!;
  expect(day.map((x) => [x.from, x.to])).toEqual([[0, 420], [420, 1440]]);
  expect(day[0]!.cents).toBeCloseTo(12 * 1.05 * 1.1);
  expect(day[1]!.cents).toBeCloseTo(22.5 * 1.05 * 1.1);
  expect(dayOf(s, true)!.length).toBe(1);
  expect(dayOf({ ...s, tax: "x" }, false)).toBeNull();
  expect(dayOf({ ...s, weekday: [s.weekday[1]!, s.weekday[0]!] }, false)).toEqual(day); // not in order while typing
});

test("the first prices are one for every hour", () => {
  const price = flat("UTC", "2026-12-25");
  const draft = { ...draftOf(PLAN), price };
  expect(planOf(draft)).toEqual({ field: "price.sheets.0.weekday.0.price", error: "Use a number like 12.5." });
  price.sheets[0]!.weekday[0]!.price = " 14,5 ";
  const plan = read(planOf(draft)) as ElectricityPlan;
  expect(plan.price!.sheets[0]).toMatchObject({ from: "2026-12-25", weekday: [{ from: "00:00", price: 14.5 }], weekend: [{ from: "00:00", price: 14.5 }] });
});

test("another sheet is a copy of the last one", () => {
  const p = draftOf(PLAN).price!;
  const { price, added } = addSheet(p, "2026-12-25");
  expect(price.sheets.length).toBe(3);
  expect(added.from).toBe("2026-12-25");
  expect(added.weekday.map((x) => x.price)).toEqual(["10", "20.5"]);
  expect(new Set(price.sheets.map((s) => s.key)).size).toBe(3);
  expect(addSheet(price, "2026-12-25").added.from).toBe("2026-12-26");
  expect(addSheet({ ...p, sheets: [{ ...p.sheets[0]!, from: "2027-12-31" }] }, "2026-12-25").added.from).toBe("2028-01-01");
});

test("another time of day, and weekends of their own", () => {
  const s = draftOf(PLAN).price!.sheets[0]!;
  const two = addPiece(s.weekday);
  expect(two.map((p) => [p.from, p.price])).toEqual([["00:00", "10"], ["12:00", "10"]]);
  expect(addPiece(two).at(-1)!.from).toBe("18:00");
  expect(addPiece([{ key: 1, from: "23:45", price: "1" }]).at(-1)!.from).toBe("23:45"); // the day is full: the server says so
  expect(setApart({ ...s, weekday: two }, true).weekend.map((p) => p.from)).toEqual(["00:00", "12:00"]);
});

test("where the server's errors belong", () => {
  const d = draftOf(PLAN);
  const at = (p?: string) => fieldOf(p, d);
  expect(["machine.idleW", "price.tz", "price.sheets.1.weekend.0.from", "price.sheets.1.tax"].map(at)).toEqual(["machine.idleW", "price.tz", "price.sheets.1.weekend.0.from", "price.sheets.1.tax"]);
  expect(at("price.sheets.0.weekend.0.price")).toBe("price.sheets.0.weekday.0.price"); // it has only one list
  expect(at("price.sheets.1.weekday")).toBe("price.sheets.1.weekday.0.price");
  expect(at("price.holidays.3")).toBe("price.holidays");
  expect([at(undefined), at("price"), at("price.sheets.9.tax"), at("price.sheets")]).toEqual(["", "", "", ""]);
});

test("words for times and prices", () => {
  expect([0, 420, 435, 720, 1125, 1440].map(clock)).toEqual(["12 AM", "7 AM", "7:15 AM", "12 PM", "6:45 PM", "12 AM"]);
  expect([14.2, 9, 12.3456].map(centsText)).toEqual(["14.2 ¢", "9 ¢", "12.35 ¢"]);
  expect([sheetOn(PLAN.price!.sheets, "2026-04-30"), sheetOn(PLAN.price!.sheets, "2026-10-31"), sheetOn(PLAN.price!.sheets, "2026-11-01")]).toEqual([-1, 0, 1]);
});
