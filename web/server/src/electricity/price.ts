// What a kWh costs at a moment, with everything: a function of the time in pieces, by the clock where the machine is. And which node has whose.

import { addDays, type Day, DAY, isWeekend, type Span, Zone } from "../usage/calendar.ts";
import { type FullPlan, minutesOf, type Price, type Sheet, type Stay } from "./plan.ts";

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

/** Nodes with the same prices all along, and a time cut where those change. `only` and `except`: which nodes; both null: all there are. */
export interface Group { only: string[] | null; except: string[] | null; stretches: Stretch[] }

/** What every node's kWh cost, by where it was. */
export class Pricing {
  private readonly books = new Map<string, PriceBook | null>();
  /** The nodes that somebody put somewhere, by where they were. The others have been in the first place all along. */
  private readonly groups: Array<{ only: string[] | null; except: string[] | null; stays: Stay[] }>;

  constructor(private readonly plan: Pick<FullPlan, "places" | "nodes">) {
    const first: Stay[] = [{ from: 0, place: plan.places[0]!.id }];
    const by = new Map<string, { nodes: string[]; stays: Stay[] }>();
    for (const [id, { stays }] of Object.entries(plan.nodes)) {
      const key = JSON.stringify(stays);
      if (key === JSON.stringify(first)) continue;
      const g = by.get(key);
      if (g) g.nodes.push(id);
      else by.set(key, { nodes: [id], stays });
    }
    const others = [...by.values()];
    this.groups = [{ only: null, except: others.length ? others.flatMap((g) => g.nodes) : null, stays: first }, ...others.map((g) => ({ only: g.nodes, except: null, stays: g.stays }))];
  }

  private book(place: string): PriceBook | null {
    let book = this.books.get(place);
    if (book === undefined) {
      const price = this.plan.places.find((p) => p.id === place)?.price;
      this.books.set(place, (book = price ? new PriceBook(price) : null));
    }
    return book;
  }

  /** Whether anything has a price at all. */
  get any(): boolean {
    return this.plan.places.some((p) => p.price);
  }

  /** What a kWh costs in a place at a moment. */
  at(place: string, ts: number): number | null {
    return this.book(place)?.at(ts) ?? null;
  }

  in(span: Span): Group[] {
    return this.groups.map(({ only, except, stays }) => ({
      only, except,
      stretches: stays.flatMap((s, i) => {
        const part = { start: Math.max(span.start, s.from), end: Math.min(span.end, stays[i + 1]?.from ?? Infinity) };
        return part.start < part.end ? (this.book(s.place)?.stretches(part) ?? [{ ...part, cents: null }]) : [];
      }),
    })).filter((g) => g.stretches.length);
  }
}
/** Without prices: all nodes, one stretch. */
export const unpriced = (span: Span): Group[] => [{ only: null, except: null, stretches: [{ ...span, cents: null }] }];
/** The nodes of a group, for SQL: `?n` is what `nodesOf` gives. */
export const nodeIs = (g: Group, n: number) => (g.only ? ` AND e.node_id IN (SELECT value FROM json_each(?${n}))` : g.except ? ` AND e.node_id NOT IN (SELECT value FROM json_each(?${n}))` : "");
export const nodesOf = (g: Group): string[] => (g.only ?? g.except ? [JSON.stringify(g.only ?? g.except)] : []);
