import { expect, test } from "bun:test";
import type { ElectricityPlan } from "@/lib/api";
import { addPiece, addSheet, centsText, clock, dayOf, draftOf, fieldOf, flat, machineDraft, machineOf, newPlace, planOf, setApart, sheetOn, sorted } from "./electricity-plan";

const PLAN: ElectricityPlan = {
  currency: "EUR",
  places: [
    {
      id: "a", name: "Home", price: {
        tz: "Europe/Paris", holidays: ["2026-12-25"],
        sheets: [
          { from: "2026-05-01", weekday: [{ from: "00:00", price: 10 }], weekend: [{ from: "00:00", price: 10 }], added: 0, losses: 0, tax: 0, rebate: 0 },
          { from: "2026-11-01", weekday: [{ from: "00:00", price: 10 }, { from: "07:00", price: 20.5 }], weekend: [{ from: "00:00", price: 10 }], added: 2, losses: 5, tax: 20, rebate: 10 },
        ],
      },
    },
    { id: "b", name: "Cabin", price: null },
  ],
};
const HOME = PLAN.places[0]!.price!;
const read = (p: ReturnType<typeof planOf>) => ("plan" in p ? p.plan : p);
const home = () => draftOf(PLAN).places[0]!.price!;

test("a plan stays what it is in the fields", () => {
  expect(read(planOf(sorted(draftOf(PLAN))))).toEqual(PLAN);
  expect(home().sheets.map((s) => s.apart)).toEqual([false, true]);
  const place = newPlace();
  expect(place).toMatchObject({ name: "", price: null });
  expect(place.id).toMatch(/^[0-9a-f]{16}$/);
});

test("a machine's three values", () => {
  const m = { idleW: 30, workingW: 75, efficiency: 90 };
  expect(machineOf(machineDraft(m))).toEqual({ machine: m });
  expect(machineOf({ ...machineDraft(m), workingW: "" })).toEqual({ field: "machine.workingW", error: "Use a number like 75." });
});

test("a day's price with everything in it", () => {
  const s = home().sheets[1]!;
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
  const draft = { currency: "usd", places: [{ id: "a", name: " Home ", price }] };
  expect(planOf(draft)).toEqual({ field: "places.0.price.sheets.0.weekday.0.price", error: "Use a number like 12.5." });
  price.sheets[0]!.weekday[0]!.price = " 14,5 ";
  const plan = read(planOf(draft)) as ElectricityPlan;
  expect([plan.currency, plan.places[0]!.name]).toEqual(["USD", "Home"]);
  expect(plan.places[0]!.price!.sheets[0]).toMatchObject({ from: "2026-12-25", weekday: [{ from: "00:00", price: 14.5 }], weekend: [{ from: "00:00", price: 14.5 }] });
});

test("another sheet is a copy of the last one", () => {
  const p = home();
  const { price, added } = addSheet(p, "2026-12-25");
  expect(price.sheets.length).toBe(3);
  expect(added.from).toBe("2026-12-25");
  expect(added.weekday.map((x) => x.price)).toEqual(["10", "20.5"]);
  expect(new Set(price.sheets.map((s) => s.key)).size).toBe(3);
  expect(addSheet(price, "2026-12-25").added.from).toBe("2026-12-26");
  expect(addSheet({ ...p, sheets: [{ ...p.sheets[0]!, from: "2027-12-31" }] }, "2026-12-25").added.from).toBe("2028-01-01");
});

test("another time of day, and weekends of their own", () => {
  const s = home().sheets[0]!;
  const two = addPiece(s.weekday);
  expect(two.map((p) => [p.from, p.price])).toEqual([["00:00", "10"], ["12:00", "10"]]);
  expect(addPiece(two).at(-1)!.from).toBe("18:00");
  expect(addPiece([{ key: 1, from: "23:45", price: "1" }]).at(-1)!.from).toBe("23:45"); // the day is full: the server says so
  expect(setApart({ ...s, weekday: two }, true).weekend.map((p) => p.from)).toEqual(["00:00", "12:00"]);
});

test("where the server's errors belong", () => {
  const d = draftOf(PLAN);
  const at = (p?: string) => fieldOf(p, d);
  for (const same of ["currency", "places", "places.1.name", "places.0.price.tz", "places.0.price.sheets.1.weekend.0.from", "places.0.price.sheets.1.tax"]) expect(at(same)).toBe(same);
  expect(at("places.0.price.sheets.0.weekend.0.price")).toBe("places.0.price.sheets.0.weekday.0.price"); // it has only one list
  expect(at("places.0.price.sheets.1.weekday")).toBe("places.0.price.sheets.1.weekday.0.price");
  expect(at("places.0.price.holidays.3")).toBe("places.0.price.holidays");
  for (const none of [undefined, "places.0", "places.0.price", "places.0.price.sheets.9.tax", "places.0.price.sheets", "places.1.price.sheets.0.tax", "places.7.name"]) expect(at(none)).toBe("");
});

test("words for times and prices", () => {
  expect([0, 420, 435, 720, 1125, 1440].map(clock)).toEqual(["12 AM", "7 AM", "7:15 AM", "12 PM", "6:45 PM", "12 AM"]);
  expect([14.2, 9, 12.3456].map(centsText)).toEqual(["14.2 ¢", "9 ¢", "12.35 ¢"]);
  expect([sheetOn(HOME.sheets, "2026-04-30"), sheetOn(HOME.sheets, "2026-10-31"), sheetOn(HOME.sheets, "2026-11-01")]).toEqual([-1, 0, 1]);
});
