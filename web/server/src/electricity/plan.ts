// What an admin sets about electricity (INF-30): the machine's three values and the price. Stored as JSON in the table
// `settings`, beside the whole numbers of settings.ts.

import type { Database } from "bun:sqlite";
import { HttpError } from "../http.ts";
import { type Day, isDay, Zone } from "../usage/calendar.ts";

/** What the node doesn't measure: all but the graphics cards and a processor that says its power, in watts, and how much of what it draws its power supply passes on (percent). */
export interface Machine { idleW: number; workingW: number; efficiency: number }
/** From this time of day on ("07:00"), until the next piece. In hundredths of the currency for a kWh, like all prices here. */
export interface Piece { from: string; price: number }
/** The prices from a day on, until the next sheet's. */
export interface Sheet {
  from: Day;
  weekday: Piece[];
  weekend: Piece[];
  /** What every kWh costs on top. */
  added: number;
  /** Percent: what is lost on the way and paid for too, the tax, and what is given back. */
  losses: number;
  tax: number;
  rebate: number;
}
export interface Price {
  tz: string;
  currency: string;
  sheets: Sheet[];
  /** Days with the prices of a weekend. */
  holidays: Day[];
}
export interface Plan { machine: Machine; price: Price | null }

export const FIRST_PLAN: Plan = { machine: { idleW: 20, workingW: 45, efficiency: 90 }, price: null };
const [PIECES, SHEETS, HOLIDAYS] = [24, 60, 200];

/** Minutes since 0:00 of "07:15". */
export const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

function no(field: string, message: string): never {
  throw new HttpError(400, message, field);
}
function object(v: unknown, field: string): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : no(field, "This is missing.");
}
function list(v: unknown, field: string, min: number, max: number, what: string): unknown[] {
  if (!Array.isArray(v)) no(field, "This is missing.");
  if (v.length < min) no(field, `Add at least one ${what}.`);
  return v.length > max ? no(field, `That's more than ${max} ${what}s.`) : v;
}
function number(v: unknown, field: string, min: number, max: number): number {
  return typeof v === "number" && v >= min && v <= max ? v : no(field, `Use a number from ${min} to ${max.toLocaleString("en-US")}.`);
}
function price(v: unknown, field: string): number {
  const n = number(v, field, 0, 1000);
  return Math.abs(n * 1e4 - Math.round(n * 1e4)) < 1e-6 ? n : no(field, "Use at most 4 decimals.");
}
function day(v: unknown, field: string): Day {
  return isDay(v) ? v : no(field, "This isn't a day.");
}

function pieces(v: unknown, field: string): Piece[] {
  let before = -1;
  return list(v, field, 1, PIECES, "price").map((raw, i) => {
    const [p, at] = [object(raw, `${field}.${i}`), `${field}.${i}.from`];
    const from = p.from;
    if (typeof from !== "string" || !/^([01]\d|2[0-3]):(00|15|30|45)$/.test(from)) no(at, "Use a time in steps of 15 minutes, such as 07:00 or 17:30.");
    if (i === 0 && from !== "00:00") no(at, "The first price begins at 00:00.");
    if (minutesOf(from) <= before) no(at, "This has to be later than the one before.");
    before = minutesOf(from);
    return { from, price: price(p.price, `${field}.${i}.price`) };
  });
}

function priceOf(v: unknown): Price {
  const p = object(v, "price");
  const { tz, currency } = p;
  try {
    if (typeof tz !== "string" || !tz || tz.length > 64) throw new RangeError();
    new Zone(tz);
  } catch {
    no("price.tz", "This time zone isn't known.");
  }
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) no("price.currency", "Use the three capital letters of a currency, such as USD.");
  const days = new Set<Day>();
  const sheets = list(p.sheets, "price.sheets", 1, SHEETS, "price sheet").map((raw, i): Sheet => {
    const [s, at] = [object(raw, `price.sheets.${i}`), `price.sheets.${i}`];
    const from = day(s.from, `${at}.from`);
    if (days.has(from)) no(`${at}.from`, "Other prices begin on this day already.");
    days.add(from);
    return {
      from, weekday: pieces(s.weekday, `${at}.weekday`), weekend: pieces(s.weekend, `${at}.weekend`), added: price(s.added, `${at}.added`),
      losses: number(s.losses, `${at}.losses`, 0, 100), tax: number(s.tax, `${at}.tax`, 0, 100), rebate: number(s.rebate, `${at}.rebate`, 0, 100),
    };
  });
  const holidays = list(p.holidays, "price.holidays", 0, HOLIDAYS, "holiday").map((d, i) => day(d, `price.holidays.${i}`));
  return { tz: tz as string, currency, sheets: sheets.sort((a, b) => (a.from < b.from ? -1 : 1)), holidays: [...new Set(holidays)].sort() };
}

/** A whole plan as someone sent it. Throws an HttpError that names the field ("price.sheets.0.weekday.1.from"). */
export function planOf(v: unknown): Plan {
  const p = object(v, "plan");
  const m = object(p.machine, "machine");
  return {
    machine: { idleW: number(m.idleW, "machine.idleW", 0, 2000), workingW: number(m.workingW, "machine.workingW", 0, 2000), efficiency: number(m.efficiency, "machine.efficiency", 50, 100) },
    price: p.price === null ? null : priceOf(p.price),
  };
}

export class Plans {
  private raw: string | null = null;
  private plan = FIRST_PLAN;

  constructor(private readonly db: Database) {}

  get(): Plan {
    const raw = this.db.query<{ value: string }, []>("SELECT value FROM settings WHERE id = 'electricity'").get()?.value ?? null;
    if (raw === this.raw) return this.plan;
    [this.raw, this.plan] = [raw, FIRST_PLAN];
    try {
      if (raw !== null) this.plan = planOf(JSON.parse(raw));
    } catch (err) {
      console.error("electricity: what is stored about prices can't be read:", err instanceof Error ? err.message : err);
    }
    return this.plan;
  }

  set(plan: Plan) {
    this.db.query("INSERT INTO settings (id, value) VALUES ('electricity', ?1) ON CONFLICT (id) DO UPDATE SET value = ?1").run(JSON.stringify(plan));
  }
}
