// The days, months and years a calendar shows (components/DayPicker.tsx). A day is text, "2027-01-02", as in an input of type "date".

/** A day's date as local time at noon, so that no time zone can move it to another day. */
export const noon = (day: string) => new Date(`${day}T12:00:00`);
export const dayOf = (d: Date) => `${String(d.getFullYear()).padStart(4, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const isDay = (s: string) => /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(noon(s).getTime()) && dayOf(noon(s)) === s;
export const longDay = (day: string) => noon(day).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export const addDays = (day: string, n: number) => {
  const d = noon(day);
  d.setDate(d.getDate() + n);
  return dayOf(d);
};
/** The same day of another month, or its last one where it is shorter. */
export const addMonths = (day: string, n: number) => {
  const d = noon(day);
  const date = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(date, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return dayOf(d);
};
export const within = (day: string, min: string, max: string) => (day < min ? min : day > max ? max : day);

export type View = "days" | "months" | "years";
export interface Cell {
  /** The day it leads to. */
  day: string;
  text: string;
  name: string;
  /** Nothing in it can be chosen. */
  off: boolean;
  /** Of the month before or after. */
  other: boolean;
}
export const COLUMNS: Record<View, number> = { days: 7, months: 3, years: 3 };
/** How many months one page of a view is. */
export const PAGE: Record<View, number> = { days: 1, months: 12, years: 144 };
/** What of a day names its cell: itself, its month or its year. */
export const partOf = (day: string, view: View) => day.slice(0, { days: 10, months: 7, years: 4 }[view]);
/** The first month of the page with this day. */
const firstOf = (day: string, view: View) => {
  const year = Number(day.slice(0, 4));
  const y = view === "years" ? year - (year % 12) : year;
  return `${String(y).padStart(4, "0")}-${view === "days" ? day.slice(5, 7) : "01"}-01`;
};

/** A page of the calendar: always as many rows, so that nothing jumps. */
export function cells(at: string, view: View, min: string, max: string): Cell[] {
  const first = firstOf(at, view);
  if (view === "days") {
    const start = addDays(first, -noon(first).getDay());
    return Array.from({ length: 42 }, (_, i) => {
      const day = addDays(start, i);
      const name = noon(day).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
      return { day, text: String(Number(day.slice(8))), name, off: day < min || day > max, other: partOf(day, "months") !== partOf(at, "months") };
    });
  }
  const size = PAGE[view] / 12;
  return Array.from({ length: 12 }, (_, i) => {
    const start = addMonths(first, i * size);
    const [year, month] = [Number(start.slice(0, 4)), Number(start.slice(5, 7))];
    const d = noon(start);
    return {
      // The same day of that month, or of the same month of that year.
      day: addMonths(at, (year - Number(at.slice(0, 4))) * 12 + (view === "months" ? month - Number(at.slice(5, 7)) : 0)),
      text: view === "years" ? String(year) : d.toLocaleDateString("en-US", { month: "short" }),
      name: view === "years" ? String(year) : d.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
      off: addDays(addMonths(start, size), -1) < min || start > max,
      other: false,
    };
  });
}

/** What stands above a page. */
export function titleOf(at: string, view: View): string {
  if (view === "days") return noon(at).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const year = firstOf(at, view).slice(0, 4);
  return view === "months" ? year : `${year} – ${Number(year) + 11}`;
}

/** Whether there is a page with days to choose before (-1) or after (1) this one. */
export const canTurn = (at: string, view: View, way: -1 | 1, min: string, max: string) => {
  const first = firstOf(at, view);
  return way < 0 ? addDays(first, -1) >= min : addMonths(first, PAGE[view]) <= max;
};

/** Where a key leads; null: it does nothing here. */
export function keyTo(key: string, shift: boolean, at: string, view: View): string | null {
  const step = (n: number) => (view === "days" ? addDays(at, n) : addMonths(at, n * (PAGE[view] / 12)));
  const inRow = view === "days" ? noon(at).getDay() : (view === "months" ? Number(at.slice(5, 7)) - 1 : Number(at.slice(0, 4))) % COLUMNS[view];
  switch (key) {
    case "ArrowLeft": return step(-1);
    case "ArrowRight": return step(1);
    case "ArrowUp": return step(-COLUMNS[view]);
    case "ArrowDown": return step(COLUMNS[view]);
    case "Home": return step(-inRow);
    case "End": return step(COLUMNS[view] - 1 - inRow);
    case "PageUp": return addMonths(at, -PAGE[view] * (shift && view === "days" ? 12 : 1));
    case "PageDown": return addMonths(at, PAGE[view] * (shift && view === "days" ? 12 : 1));
    default: return null;
  }
}
