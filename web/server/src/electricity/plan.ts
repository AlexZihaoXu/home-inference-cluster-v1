// What an admin sets about electricity (INF-30, INF-40): the prices of each place, and for each node its place and what its
// machine draws that nobody measures. Stored as JSON in the table `settings`, beside the whole numbers of settings.ts.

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
  sheets: Sheet[];
  /** Days with the prices of a weekend. */
  holidays: Day[];
}
/** Where nodes are: those in the same place have the same prices. `id`: whoever adds it makes one up. */
export interface Place { id: string; name: string; price: Price | null }
/** What an admin changes together. One currency for all, or there would be no sum. */
export interface Plan { currency: string; places: Place[] }
/** Where a node was from a moment on, in order. The first is from 0. */
export interface Stay { from: number; place: string }
export interface NodePlan { machine: Machine; stays: Stay[] }
export interface FullPlan extends Plan {
  /** By node, also those that were removed: their past still costs what it did. One that isn't here has the first estimates and is in the first place. */
  nodes: Record<string, NodePlan>;
}

export const FIRST_MACHINE: Machine = { idleW: 20, workingW: 45, efficiency: 90 };
export const FIRST_PLAN: FullPlan = { currency: "USD", places: [{ id: "first", name: "Home", price: null }], nodes: {} };
const [PLACES, MAX_NAME] = [20, 40];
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

function priceOf(v: unknown, field: string): Price {
  const p = object(v, field);
  const { tz } = p;
  try {
    if (typeof tz !== "string" || !tz || tz.length > 64) throw new RangeError();
    new Zone(tz);
  } catch {
    no(`${field}.tz`, "This time zone isn't known.");
  }
  const days = new Set<Day>();
  const sheets = list(p.sheets, `${field}.sheets`, 1, SHEETS, "price sheet").map((raw, i): Sheet => {
    const at = `${field}.sheets.${i}`;
    const s = object(raw, at);
    const from = day(s.from, `${at}.from`);
    if (days.has(from)) no(`${at}.from`, "Other prices begin on this day already.");
    days.add(from);
    return {
      from, weekday: pieces(s.weekday, `${at}.weekday`), weekend: pieces(s.weekend, `${at}.weekend`), added: price(s.added, `${at}.added`),
      losses: number(s.losses, `${at}.losses`, 0, 100), tax: number(s.tax, `${at}.tax`, 0, 100), rebate: number(s.rebate, `${at}.rebate`, 0, 100),
    };
  });
  const holidays = list(p.holidays, `${field}.holidays`, 0, HOLIDAYS, "holiday").map((d, i) => day(d, `${field}.holidays.${i}`));
  return { tz: tz as string, sheets: sheets.sort((a, b) => (a.from < b.from ? -1 : 1)), holidays: [...new Set(holidays)].sort() };
}

/** The places and their prices as someone sent them. Throws an HttpError that names the field ("places.0.price.sheets.0.weekday.1.from"). */
export function planOf(v: unknown): Plan {
  const p = object(v, "plan");
  if (typeof p.currency !== "string" || !/^[A-Z]{3}$/.test(p.currency)) no("currency", "Use the three capital letters of a currency, such as USD.");
  const [ids, names] = [new Set<string>(), new Set<string>()];
  const places = list(p.places, "places", 1, PLACES, "place").map((raw, i): Place => {
    const at = `places.${i}`;
    const o = object(raw, at);
    if (typeof o.id !== "string" || !/^[\w-]{1,40}$/.test(o.id) || ids.has(o.id)) no(at, "This place can't be told from the others.");
    ids.add(o.id);
    const name = typeof o.name === "string" ? o.name.normalize("NFC").replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim() : "";
    if (!name) no(`${at}.name`, "Give the place a name.");
    if ([...name].length > MAX_NAME) no(`${at}.name`, `Use at most ${MAX_NAME} characters.`);
    if (names.has(name.toLowerCase())) no(`${at}.name`, "Another place has this name.");
    names.add(name.toLowerCase());
    return { id: o.id, name, price: o.price === null ? null : priceOf(o.price, `${at}.price`) };
  });
  return { currency: p.currency, places };
}

export function machineOf(v: unknown): Machine {
  const m = object(v, "machine");
  return { idleW: number(m.idleW, "machine.idleW", 0, 2000), workingW: number(m.workingW, "machine.workingW", 0, 2000), efficiency: number(m.efficiency, "machine.efficiency", 50, 100) };
}

/** What a node has that nobody set anything for. */
const firstOf = (p: Plan): NodePlan => ({ machine: FIRST_MACHINE, stays: [{ from: 0, place: p.places[0]!.id }] });

/** Everything as it was stored. */
function storedOf(v: unknown): FullPlan {
  const plan = planOf(v);
  const nodes = Object.entries(object((v as { nodes?: unknown }).nodes, "nodes")).map(([id, raw]): [string, NodePlan] => {
    const n = object(raw, `nodes.${id}`);
    const stays = (Array.isArray(n.stays) ? (n.stays as Stay[]) : []).filter((s) => Number.isFinite(s?.from) && plan.places.some((p) => p.id === s.place));
    return [id, { machine: machineOf(n.machine), stays: stays.length ? stays : firstOf(plan).stays }];
  });
  return { ...plan, nodes: Object.fromEntries(nodes) };
}

export class Plans {
  private raw: string | null = null;
  private plan = FIRST_PLAN;

  constructor(private readonly db: Database) {}

  get(): FullPlan {
    const raw = this.db.query<{ value: string }, []>("SELECT value FROM settings WHERE id = 'electricity'").get()?.value ?? null;
    if (raw === this.raw) return this.plan;
    [this.raw, this.plan] = [raw, FIRST_PLAN];
    try {
      if (raw !== null) this.plan = storedOf(JSON.parse(raw));
    } catch (err) {
      console.error("electricity: what is stored about prices can't be read:", err instanceof Error ? err.message : err);
    }
    return this.plan;
  }

  node(id: string): NodePlan {
    const plan = this.get();
    return plan.nodes[id] ?? firstOf(plan);
  }
  machine(id: string): Machine {
    return this.node(id).machine;
  }
  /** Where it is now. */
  placeOf(id: string): Place {
    const { place } = this.node(id).stays.at(-1)!;
    return this.get().places.find((p) => p.id === place)!;
  }

  /** The places as they are to be. One that a node is or was in can't go: its costs come from there. */
  setPlaces(plan: Plan, nameOf: (node: string) => string) {
    const old = this.get();
    const stays = (id: string) => (old.nodes[id] ?? firstOf(old)).stays;
    const gone = old.places.filter((p) => !plan.places.some((x) => x.id === p.id));
    const first = old.places[0]!.id !== plan.places[0]!.id;
    const nodes = { ...old.nodes };
    if (gone.length || first) {
      const there = this.db.query<{ id: string }, []>("SELECT id FROM nodes").all().map((n) => n.id);
      const measured = this.db.query<{ id: string }, []>("SELECT DISTINCT node_id AS id FROM energy").all().map((n) => n.id);
      for (const p of gone) {
        const here = there.find((id) => stays(id).at(-1)!.place === p.id);
        if (here) no("places", `${nameOf(here)} is in ${p.name}. Choose another place on its page first.`);
        const was = measured.find((id) => stays(id).some((s) => s.place === p.id));
        if (was) no("places", `${p.name} has to stay: what ${nameOf(was)} used there costs what it says.`);
        // Someone chose it, but nothing was used there: as if that never was.
        for (const [id, n] of Object.entries(nodes)) {
          if (!n.stays.some((s) => s.place === p.id)) continue;
          if (there.includes(id)) nodes[id] = { ...n, stays: [{ from: 0, place: n.stays.at(-1)!.place }] };
          else delete nodes[id];
        }
      }
      // Those that were in the first place because nobody said otherwise stay in that one.
      if (first) for (const id of [...there, ...measured]) nodes[id] ??= firstOf(old);
    }
    this.save({ ...plan, nodes });
  }

  /** Another place counts from the beginning of today, by the clock there. */
  setNode(id: string, machine: Machine, place: string, now: number) {
    const plan = this.get();
    const to = plan.places.find((p) => p.id === place);
    if (!to) no("place", "This place isn't there any more.");
    let { stays } = this.node(id);
    if (stays.at(-1)!.place !== place) {
      const zone = new Zone((to.price ?? this.placeOf(id).price)?.tz ?? "UTC");
      const from = zone.startOf(zone.dayOf(now));
      stays = stays.filter((s) => s.from < from);
      // Back on the same day: as if nothing was.
      if (stays.at(-1)?.place !== place) stays = [...stays, { from, place }];
    }
    this.save({ ...plan, nodes: { ...plan.nodes, [id]: { machine, stays } } });
  }

  private save(plan: FullPlan) {
    this.db.query("INSERT INTO settings (id, value) VALUES ('electricity', ?1) ON CONFLICT (id) DO UPDATE SET value = ?1").run(JSON.stringify(plan));
  }
}
