// What a kWh costs at a moment, with everything: a function of the time in pieces, by the clock where the machine is.

import { addDays, type Day, DAY, isWeekend, type Span, Zone } from "../usage/calendar.ts";
import { minutesOf, type Price, type Sheet } from "./plan.ts";

export const QUARTER = 15 * 60_000;
const MINUTE = 60_000;

/** A stretch of time with one price, in hundredths of the currency; null: none is known. */
export interface Stretch extends Span { cents: number | null }

export class PriceBook {
  private readonly zone: Zone;
  private readonly holidays: ReadonlySet<Day>;
  constructor(private readonly price: Price) {
    this.zone = new Zone(price.tz);
    this.holidays = new Set(price.holidays);
  }

  /** The prices of a day, each from a minute of it on. */
  private pieces(day: Day): Array<{ from: number; cents: number | null }> {
    const s = this.price.sheets.findLast((s) => s.from <= day);
    if (!s) return [{ from: 0, cents: null }];
    return (isWeekend(day) || this.holidays.has(day) ? s.weekend : s.weekday).map((p) => ({ from: minutesOf(p.from), cents: withAll(p.price, s) }));
  }

  at(ts: number): number | null {
    const { day, minute } = this.zone.clock(ts);
    return this.pieces(day).findLast((p) => p.from <= minute)!.cents;
  }

  /** A time cut where the price changes. */
  stretches({ start, end }: Span): Stretch[] {
    const out: Stretch[] = [];
    const from = (at: number, cents: number | null) => {
      const last = out.at(-1);
      if (last?.cents === cents) return;
      if (last) last.end = Math.max(start, at);
      if (last && last.end <= last.start) out.pop(); // all of it was before the start
      out.push({ start: Math.max(start, at), end, cents });
    };
    for (let day = this.zone.dayOf(start), begins = this.zone.startOf(day); begins < end; ) {
      const next = addDays(day, 1);
      const ends = this.zone.startOf(next);
      // On a day when the clock is set, some times of day come twice or never: each quarter of an hour by its own clock.
      if (ends - begins === DAY) for (const p of this.pieces(day)) { if (begins + p.from * MINUTE < end) from(begins + p.from * MINUTE, p.cents); }
      else for (let t = begins; t < Math.min(ends, end); t += QUARTER) from(t, this.at(t));
      [day, begins] = [next, ends];
    }
    return out;
  }
}

/** The price of a piece with what comes on top. The rebate is a part of the sum before tax. */
const withAll = (price: number, s: Sheet) => (price + s.added) * (1 + s.losses / 100) * (1 + s.tax / 100 - s.rebate / 100);
