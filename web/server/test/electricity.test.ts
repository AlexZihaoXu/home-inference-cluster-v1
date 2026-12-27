// Electricity (INF-30): the price as a function of the time, whose energy it is, and the admins' reports.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as path } from "node:path";
import type { Subprocess } from "bun";
import { type App, createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Energy, type Entry, perToken } from "../src/electricity/energy.ts";
import { addRow, type Row, rowOf, split, TokenEnergy, Work } from "../src/electricity/tokens.ts";
import { Meter, type Metered, Splitter } from "../src/electricity/meter.ts";
import { migratePlaces } from "../src/electricity/migration.ts";
import { FIRST_MACHINE, FIRST_PLAN, machineOf, type Plan, planOf, Plans, type Price, type Sheet } from "../src/electricity/plan.ts";
import { PriceBook, Pricing, QUARTER } from "../src/electricity/price.ts";
import { HttpError } from "../src/http.ts";
import { Turns } from "../src/node-queue.ts";
import type { Power } from "../src/nodes/node.ts";
import { cut, Zone } from "../src/usage/calendar.ts";
import { addUser, fetchAs } from "./helpers.ts";

const H = 3_600_000;
const at = (iso: string) => Date.parse(iso);
const plain = { added: 0, losses: 0, tax: 0, rebate: 0 };
const sheet = (o: Partial<Sheet> = {}): Sheet => ({ from: "2026-01-01", weekday: [{ from: "00:00", price: 10 }, { from: "07:00", price: 20 }, { from: "19:00", price: 12 }], weekend: [{ from: "00:00", price: 5 }], ...plain, ...o });
const price = (o: Partial<Price> = {}): Price => ({ tz: "America/New_York", sheets: [sheet()], holidays: [], ...o });
/** All nodes in one place. */
const all = (p: Price) => new Pricing({ places: [{ id: "a", name: "A", price: p }], nodes: {} });

test("tokens for a kWh, and what a million of them cost", () => {
  expect(perToken({ total: { wh: 2000, cost: 0.3 }, unpricedWh: 0 }, 500_000)).toEqual({ tokensPerKwh: 250_000, perMillion: 0.6 });
  expect(perToken({ total: { wh: 2000, cost: 0.15 }, unpricedWh: 1000 }, 500_000).perMillion).toBeCloseTo(0.6, 12); // half of it from before there was a price
  expect(perToken({ total: { wh: 2000, cost: null }, unpricedWh: 2000 }, 500_000)).toEqual({ tokensPerKwh: 250_000, perMillion: null });
  for (const [wh, output] of [[2000, 0], [0, 500], [0, 0]] as const) expect(perToken({ total: { wh, cost: 0 }, unpricedWh: 0 }, output)).toEqual({ tokensPerKwh: null, perMillion: null });
});

describe("the price at a moment", () => {
  const book = new PriceBook(price({ holidays: ["2026-12-25"], sheets: [sheet(), sheet({ from: "2026-11-01", weekday: [{ from: "00:00", price: 30 }] })] }));

  test("pieces of a weekday, by the clock there; weekends and holidays", () => {
    expect(["04:00", "11:59", "12:00", "23:59"].map((t) => book.at(at(`2026-01-14T${t}:00Z`)))).toEqual([12, 10, 20, 20]); // 23:00 the day before, 6:59, 7:00, 18:59
    expect(book.at(at("2026-01-15T00:00:00Z"))).toBe(12);
    expect(book.at(at("2026-01-17T15:00:00Z"))).toBe(5); // a Saturday
    expect(book.at(at("2026-01-19T04:59:00Z"))).toBe(5); // still Sunday there
    expect(book.at(at("2026-12-25T15:00:00Z"))).toBe(5); // a Friday
  });

  test("another sheet from its first day on, and nothing before the first", () => {
    expect(book.at(at("2026-11-02T04:59:00Z"))).toBe(5);
    expect(book.at(at("2026-11-02T05:00:00Z"))).toBe(30);
    expect(book.at(at("2026-01-01T04:59:00Z"))).toBeNull();
    expect(book.at(at("2026-01-01T05:00:00Z"))).toBe(10);
  });

  test("with everything on top", () => {
    const full = new PriceBook(price({ sheets: [sheet({ weekend: [{ from: "00:00", price: 10 }], added: 2, losses: 5, tax: 13, rebate: 20 })] }));
    expect(full.at(at("2026-01-17T15:00:00Z"))).toBeCloseTo(12 * 1.05 * 0.93, 10);
  });

  test("when the clock is set: by what it shows", () => {
    const night = price({ sheets: [sheet({ weekend: [{ from: "00:00", price: 1 }, { from: "01:30", price: 2 }, { from: "02:15", price: 3 }, { from: "03:00", price: 4 }] })] });
    const b = new PriceBook(night);
    // 2026-03-08, 2:00 becomes 3:00: what begins in between never comes.
    expect(b.stretches({ start: at("2026-03-08T05:00:00Z"), end: at("2026-03-08T09:00:00Z") })).toEqual([
      { start: at("2026-03-08T05:00:00Z"), end: at("2026-03-08T06:30:00Z"), cents: 1 }, { start: at("2026-03-08T06:30:00Z"), end: at("2026-03-08T07:00:00Z"), cents: 2 }, { start: at("2026-03-08T07:00:00Z"), end: at("2026-03-08T09:00:00Z"), cents: 4 }]);
    // 2026-11-01, 2:00 becomes 1:00: the hour from 1:00 comes twice, each time with its prices.
    expect(b.stretches({ start: at("2026-11-01T04:00:00Z"), end: at("2026-11-01T07:15:00Z") }).map((s) => [new Date(s.start).toISOString().slice(11, 16), s.cents])).toEqual([["04:00", 1], ["05:30", 2], ["06:00", 1], ["06:30", 2]]);
  });

  test("stretches say the same as each quarter of an hour by itself", () => {
    for (const tz of ["America/New_York", "Asia/Kathmandu", "Australia/Lord_Howe", "Africa/Cairo", "Pacific/Kiritimati", "UTC"]) {
      const b = new PriceBook(price({ tz, holidays: ["2026-04-22"], sheets: [sheet({ from: "2026-03-10" }), sheet({ from: "2026-04-20", weekday: [{ from: "00:00", price: 7 }, { from: "00:15", price: 8 }, { from: "23:45", price: 9 }] })] }));
      for (const [start, end] of [["2026-03-05T13:15:00Z", "2026-05-02T09:45:00Z"], ["2026-10-01T00:00:00Z", "2026-11-05T00:00:00Z"]].map((s) => s.map(at)) as Array<[number, number]>) {
        const stretches = b.stretches({ start, end });
        expect([stretches[0]!.start, stretches.at(-1)!.end]).toEqual([start, end]);
        stretches.forEach((s, i) => i && expect([s.start, s.cents === stretches[i - 1]!.cents]).toEqual([stretches[i - 1]!.end, false]));
        let i = 0;
        for (let t = start; t < end; t += QUARTER) {
          while (stretches[i]!.end <= t) i++;
          if (stretches[i]!.cents !== b.at(t)) throw new Error(`${tz} ${new Date(t).toISOString()}: ${stretches[i]!.cents}, not ${b.at(t)}`);
        }
      }
    }
  });
});

describe("a plan", () => {
  const good = (): Plan => ({ currency: "USD", places: [{ id: "a", name: "Home", price: price() }, { id: "b", name: "Cabin", price: null }] });
  const refused = (field: string, what: () => void) => {
    try {
      what();
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      expect([field, (err as HttpError).status, (err as HttpError).field]).toEqual([field, 400, field]);
      expect((err as HttpError).message).toMatch(/^[A-Z].*\.$/);
      return (err as HttpError).message;
    }
    throw new Error(`${field}: taken`);
  };
  const wrong = (field: string, change: (p: any) => void) => {
    const p = good();
    change(p);
    refused(field, () => planOf(p));
  };

  test("is kept as it is, its sheets and holidays in order, nothing unknown in it", () => {
    expect(planOf(good())).toEqual(good());
    const p = planOf({ ...good(), more: 1, places: [{ id: "a", name: "  My\n home ", price: price({ sheets: [sheet({ from: "2026-05-01" }), sheet()], holidays: ["2026-07-01", "2026-01-01", "2026-07-01"] }) }] });
    expect(p.places[0]!.name).toBe("My home");
    expect(p.places[0]!.price!.sheets.map((s) => s.from)).toEqual(["2026-01-01", "2026-05-01"]);
    expect(p.places[0]!.price!.holidays).toEqual(["2026-01-01", "2026-07-01"]);
    expect(p).not.toHaveProperty("more");
  });

  test("says which field is wrong", () => {
    const at = "places.0.price";
    const first = (change: (price: any) => void) => (p: any) => change(p.places[0].price);
    wrong("currency", (p) => (p.currency = "usd"));
    wrong("places", (p) => (p.places = []));
    wrong("places.1", (p) => (p.places[1].id = "a"));
    wrong("places.1", (p) => (p.places[1].id = "a b"));
    wrong("places.1.name", (p) => (p.places[1].name = " "));
    wrong("places.1.name", (p) => (p.places[1].name = "home"));
    wrong("places.1.name", (p) => (p.places[1].name = "x".repeat(41)));
    wrong(at, (p) => delete p.places[0].price);
    wrong(`${at}.tz`, first((p) => (p.tz = "Nowhere/Town")));
    wrong(`${at}.sheets`, first((p) => (p.sheets = [])));
    wrong(`${at}.sheets`, first((p) => (p.sheets = Array(61).fill(sheet()))));
    wrong(`${at}.sheets.1.from`, first((p) => p.sheets.push(sheet())));
    wrong(`${at}.sheets.0.from`, first((p) => (p.sheets[0].from = "2026-02-30")));
    wrong(`${at}.sheets.0.weekend`, first((p) => (p.sheets[0].weekend = [])));
    wrong(`${at}.sheets.0.weekday`, first((p) => (p.sheets[0].weekday = Array(25).fill({ from: "00:00", price: 1 }))));
    wrong(`${at}.sheets.0.weekday.0.from`, first((p) => (p.sheets[0].weekday[0].from = "01:00")));
    wrong(`${at}.sheets.0.weekday.1.from`, first((p) => (p.sheets[0].weekday[1].from = "07:10")));
    wrong(`${at}.sheets.0.weekday.2.from`, first((p) => (p.sheets[0].weekday[2].from = "07:00")));
    wrong(`${at}.sheets.0.weekday.1.price`, first((p) => (p.sheets[0].weekday[1].price = 1.00001)));
    wrong(`${at}.sheets.0.weekday.1.price`, first((p) => (p.sheets[0].weekday[1].price = NaN)));
    wrong(`${at}.sheets.0.added`, first((p) => (p.sheets[0].added = 1001)));
    for (const f of ["losses", "tax", "rebate"]) wrong(`${at}.sheets.0.${f}`, first((p) => (p.sheets[0][f] = 101)));
    wrong(`${at}.holidays`, first((p) => delete p.holidays));
    wrong(`${at}.holidays.1`, first((p) => (p.holidays = ["2026-01-01", "soon"])));
  });

  test("a machine's three values", () => {
    const m = { idleW: 30, workingW: 75, efficiency: 90 };
    expect(machineOf({ ...m, more: 1 })).toEqual(m);
    refused("machine", () => machineOf(undefined));
    refused("machine.idleW", () => machineOf({ ...m, idleW: -1 }));
    refused("machine.workingW", () => machineOf({ ...m, workingW: 2001 }));
    refused("machine.efficiency", () => machineOf({ ...m, efficiency: "90" }));
  });

  test("what isn't stored yet or can't be read", () => {
    const store = new Store(":memory:");
    const plans = new Plans(store.db);
    expect(plans.get()).toEqual(FIRST_PLAN);
    expect([plans.machine("n1"), plans.placeOf("n1").name]).toEqual([FIRST_MACHINE, "Home"]);
    plans.setPlaces(good(), String);
    expect(plans.get()).toEqual({ ...good(), nodes: {} });
    store.db.exec("UPDATE settings SET value = '{' WHERE id = 'electricity'");
    const said = console.error;
    console.error = () => {};
    expect(plans.get()).toEqual(FIRST_PLAN);
    console.error = said;
    store.close();
  });

  test("a node goes to another place from the beginning of that day, by the clock there", () => {
    const store = new Store(":memory:");
    const plans = new Plans(store.db);
    const m = { idleW: 1, workingW: 2, efficiency: 100 };
    plans.setPlaces({ ...good(), places: [...good().places, { id: "c", name: "Paris", price: price({ tz: "Europe/Paris" }) }] }, String);
    plans.setNode("n1", m, "c", at("2026-01-14T23:30:00Z")); // the 15th there
    expect(plans.node("n1")).toEqual({ machine: m, stays: [{ from: 0, place: "a" }, { from: at("2026-01-14T23:00:00Z"), place: "c" }] });
    plans.setNode("n1", FIRST_MACHINE, "a", at("2026-01-15T10:00:00Z")); // back on the same day
    expect(plans.node("n1").stays).toEqual([{ from: 0, place: "a" }, { from: at("2026-01-14T23:00:00Z"), place: "c" }, { from: at("2026-01-15T05:00:00Z"), place: "a" }]);
    plans.setNode("n1", FIRST_MACHINE, "c", at("2026-01-15T11:00:00Z"));
    plans.setNode("n1", FIRST_MACHINE, "b", at("2026-01-20T11:00:00Z")); // without a price: by the clock of where it was
    expect(plans.node("n1").stays.at(-1)).toEqual({ from: at("2026-01-19T23:00:00Z"), place: "b" });
    refused("place", () => plans.setNode("n1", m, "x", 0));
    store.close();
  });

  test("a place goes only when no node is or was there, and nobody else's prices change with it", () => {
    const store = new Store(":memory:");
    const plans = new Plans(store.db);
    const [a, b] = good().places as [Plan["places"][0], Plan["places"][0]];
    const only = (...places: Plan["places"]) => () => plans.setPlaces({ ...good(), places }, (id) => id.toUpperCase());
    only(a, b)();
    for (const id of ["n1", "n2"]) store.db.query("INSERT INTO nodes (id, name, address, place, created_at) VALUES (?1, '', ?1, ?1, 1)").run(id);
    expect(refused("places", only(b))).toContain("N1 is in Home");
    for (const id of ["n1", "n2"]) plans.setNode(id, FIRST_MACHINE, "b", at("2026-01-20T11:00:00Z"));
    new Energy(store.db).add([{ at: at("2026-01-14T12:00:00Z"), node: "removed", who: "idle", wh: 1 }]);
    expect(refused("places", only(b))).toContain("Home has to stay: what REMOVED used there");
    only(b, a)(); // another first one
    expect([plans.placeOf("n1").id, plans.placeOf("removed").id]).toEqual(["b", "a"]);
    const c = { id: "c", name: "New", price: null };
    only(b, a, c)();
    plans.setNode("n2", FIRST_MACHINE, "c", at("2026-01-21T11:00:00Z"));
    plans.setNode("n2", FIRST_MACHINE, "a", at("2026-01-22T11:00:00Z"));
    only(b, a)(); // nothing was used in the new one
    expect(plans.node("n2").stays).toEqual([{ from: 0, place: "a" }]);
    expect(plans.get().places.map((p) => p.id)).toEqual(["b", "a"]);
    store.close();
  });

  test("the one price of before is the first place's, and each node has the estimates it had", () => {
    const store = new Store(":memory:");
    store.db.exec("INSERT INTO nodes (id, name, address, place, created_at) VALUES ('n1', '', 'http://a', 'a', 1)");
    const machine = { idleW: 30, workingW: 75, efficiency: 92 };
    const old = (value: unknown) => {
      store.db.query("INSERT OR REPLACE INTO settings (id, value) VALUES ('electricity', ?)").run(JSON.stringify(value));
      migratePlaces(store.db);
      return new Plans(store.db);
    };
    const plans = old({ machine, price: { ...price(), currency: "EUR" } });
    expect(plans.get()).toEqual({ currency: "EUR", places: [{ id: "first", name: "Home", price: price() }], nodes: { n1: { machine, stays: [{ from: 0, place: "first" }] } } });
    expect(plans.machine("n2")).toEqual(FIRST_MACHINE);
    expect(old({ machine, price: null }).get()).toMatchObject({ currency: "USD", places: [{ price: null }] });
    store.close();
  });
});

describe("whose energy it is", () => {
  const machine = { idleW: 30, workingW: 80, efficiency: 100 };
  /** Times in seconds after `start`. What comes out is added up in Ws, by person or by quarter of an hour. */
  const setup = (start = at("2026-01-14T12:00:00Z")) => {
    const out: Array<Omit<Entry, "node">> = [];
    const s = new Splitter(() => machine, (e) => out.push(e));
    const sums = (key: "who" | "at" = "who") => {
      const n: Record<string, number> = {};
      for (const e of out) {
        const k = key === "who" ? e.who : (e.at - at("2026-01-14T12:00:00Z")) / QUARTER;
        n[k] = (n[k] ?? 0) + e.wh * 3600;
      }
      return Object.fromEntries(Object.entries(n).map(([k, ws]) => [k, Math.round(ws * 1e6) / 1e6]));
    };
    return {
      out, sums, s,
      sample: (sec: number, card: number, busy: boolean | null = null) => s.sample({ card, busy }, sec * 1000, start + sec * 1000),
      turn: (sec: number, ...who: Array<string | null>) => s.turn(who.map((w) => ({ who: w })), sec * 1000, start + sec * 1000),
    };
  };

  test("one person: what is above idle; the time before is idle", () => {
    const { sample, turn, sums } = setup();
    sample(0, 10); // 40 W, all idle
    expect(turn(10, "a")).toBe(true);
    sample(10, 220); // 300 W
    sample(12, 220);
    turn(14);
    sample(14, 220, true); // the node isn't quite done
    expect(sums()).toEqual({ idle: 14 * 40, a: 4 * 260 });
  });

  test("two at once share each moment, one with two requests has two parts", () => {
    const { sample, turn, sums } = setup();
    sample(0, 10);
    sample(1, 10);
    turn(10, "a");
    sample(10, 220);
    turn(11, "a", "b"); // a had 1 s alone
    turn(12, "a", "b", "b");
    sample(15, 220);
    expect(sums()).toEqual({ idle: 15 * 40, a: 260 * (1 + 0.5 + 1), b: 260 * (0.5 + 2) });
  });

  test("the 6 seconds after a reply are its person's, then it's other until all is quiet", () => {
    const { sample, turn, sums } = setup();
    sample(0, 10);
    turn(10, "a");
    sample(10, 220);
    turn(12, "b");
    turn(14);
    sample(14, 220, true); // from here on 250 W: the rest of the machine doesn't work any more
    expect(sums()).toEqual({ idle: 14 * 40, a: 260 * 2, b: 260 * 2 });
    sample(16, 220, false);
    expect(sums().b).toBe(260 * 2 + ((260 + 210) / 2) * 2);
    sample(18, 220);
    sample(24, 220); // 4 s of these 6 are after
    expect(sums()).toEqual({ idle: 24 * 40, a: 260 * 2, b: 260 * 2 + 235 * 2 + 210 * 2 + 210 * 2, other: 210 * 4 });
  });

  test("someone else at the node, and a request nobody is known for", () => {
    const { sample, turn, sums, s } = setup();
    sample(0, 10);
    sample(10, 220, true); // 300 W: both ends of a stretch count half
    expect(s.active(10_000)).toBe(true);
    sample(20, 220, true);
    turn(20, null);
    sample(22, 220);
    expect(sums()).toEqual({ idle: 22 * 40, other: 130 * 10 + 260 * 12 });
  });

  test("a quiet card's ups and downs are idle; what it draws then is learned, up to a limit", () => {
    const { sample, turn, sums } = setup();
    for (const [i, w] of [20, 26, 18, 24].entries()) sample(i * 12, w);
    expect(sums()).toEqual({ idle: 36 * 30 + 12 * (23 + 22 + 21) });
    turn(36, "a");
    sample(36, 218); // idle is 48 W now: the least was 18
    sample(37, 218);
    expect(sums().a).toBe(298 - 48);
    const hot = setup();
    for (const t of [0, 10]) hot.sample(t, 200);
    expect(hot.sums()).toEqual({ idle: 10 * 90, other: 10 * 140 }); // 60 W at most
  });

  test("a stretch over a quarter of an hour is cut there, to the ms", () => {
    const { sample, turn, sums } = setup(at("2026-01-14T12:14:50Z"));
    sample(0, 10);
    turn(5, "a");
    sample(5, 220);
    turn(8, "a", "b");
    sample(15, 220);
    expect(sums("at")).toEqual({ 0: 5 * 40 + 5 * 300, 1: 5 * 300 });
    expect(sums()).toEqual({ idle: 15 * 40, a: 260 * (3 + 3.5), b: 260 * 3.5 });
  });

  test("a gap of more than a minute isn't counted, also when replies begin in it", () => {
    const { sample, turn, sums, s } = setup();
    sample(0, 10);
    turn(30, "a");
    turn(40);
    turn(55, "b");
    sample(61, 220);
    expect(sums()).toEqual({});
    sample(121, 220); // exactly one
    expect(sums()).toEqual({ idle: 60 * 40, b: 60 * 260 });
    expect(s.watts(181_000)).toBe(300);
    expect(s.watts(181_001)).toBeNull();
  });

  test("at the end, what is open goes on as it was", () => {
    const { sample, turn, sums, s } = setup();
    sample(0, 10);
    turn(10, "a");
    sample(10, 220);
    s.end(11_000, at("2026-01-14T12:00:11Z"));
    expect(sums()).toEqual({ idle: 11 * 40, a: 260 });
  });

  test("whatever happens: the sum of the parts is all of the energy", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const { sample, turn, sums } = setup(at("2026-01-14T12:10:00Z"));
    let all = 0;
    let last: { t: number; w: number } | null = null;
    let holds: string[] = [];
    for (let t = 0; t < 4000; t += random() * 9) {
      if (random() < 0.6) {
        // Never from nothing to something: there a stretch is cut in two, with a power of its own.
        holds = random() < 0.5 && holds.length > 1 ? holds.slice(1) : [...holds, "abc"[Math.floor(random() * 3)]!].slice(-4);
        turn(t, ...holds);
      }
      const card = random() * 300;
      if (!holds.length) continue;
      sample(t, card);
      if (last) all += ((last.w + card + 80) / 2) * (t - last.t);
      last = { t, w: card + 80 };
    }
    const parts = Object.values(sums());
    expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(all, 2);
    expect(Object.values(sums("at")).reduce((a, b) => a + b, 0)).toBeCloseTo(all, 2);
  });
});

describe("what a token needs", () => {
  /** Requests that need `start + a x new + b x cached` Wh (for 1,000 tokens), each off by about a third. */
  const many = (n: number, [start, a, b]: [number, number, number], prompt: (random: () => number) => [number, number]): Row => {
    let seed = 11;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let sum: Row | null = null;
    for (let i = 0; i < n; i++) {
      const [fresh, cached] = prompt(random).map(Math.round) as [number, number];
      const row = rowOf({ fresh, cached, output: 500 }, { read: (start + (a * fresh + b * cached) / 1000) * (0.4 + 1.2 * random()), wrote: 0.6 });
      if (sum) addRow(sum, row);
      else sum = row;
    }
    return sum!;
  };
  const agent = (r: () => number): [number, number] => [100 + Math.exp(4 + r() * 4), Math.exp(9 + r() * 4)];
  const near = (got: number | undefined, to: number, part: number) => expect(Math.abs((got ?? NaN) / to - 1)).toBeLessThan(part);

  test("new, cached and written tokens are told apart; together they are all that was drawn", () => {
    const sum = many(500, [0.006, 0.03, 0.0006], agent);
    const { input, cached, output } = split(sum);
    near(cached?.wh, 0.6, 0.15);
    near(input?.wh, 30 + (0.006 * 500) / (sum.fresh / 1e6), 0.2); // the start of each is in it
    expect(cached?.most).toBeUndefined();
    expect(output!.wh).toBeCloseTo(1200, 6);
    expect((input!.wh * sum.fresh + cached!.wh * sum.cached) / 1e6).toBeCloseTo(sum.read_wh, 9);
  });

  test("a few huge prompts don't decide it", () => {
    const sum = many(500, [0.006, 0.03, 0.0006], agent);
    for (let i = 0; i < 3; i++) addRow(sum, rowOf({ fresh: 1000, cached: 400_000, output: 500 }, { read: 1.5, wrote: 0.6 })); // six times as much as it should be
    near(split(sum).cached?.wh, 0.6, 0.25);
  });

  test("cached input that needs next to nothing: less than something, not nothing", () => {
    const { cached, input } = split(many(300, [0.006, 0.03, 0], agent));
    expect(cached).toEqual({ wh: expect.any(Number), most: true });
    expect(cached!.wh).toBeGreaterThan(0);
    expect(cached!.wh).toBeLessThan(input!.wh / 10);
  });

  test("no number where it isn't known", () => {
    const few = split(many(19, [0.006, 0.03, 0.0006], agent));
    expect(few).toEqual({ input: null, cached: null, output: { wh: expect.closeTo(1200, 6) } });
    // All alike: it could be the new ones or the cached ones.
    expect(split(many(500, [0.006, 0.03, 0.003], () => [500, 5000]))).toMatchObject({ input: null, cached: null });
    expect(split(many(500, [0.006, 0.03, 0.003], (r) => [1000 + 20 * r(), 10_000 + 200 * r()]))).toMatchObject({ input: null, cached: null });
    // Nothing was ever cached: that's simple.
    const fresh = many(100, [0, 0.03, 0], (r) => [500 + 5000 * r(), 0]);
    expect(split(fresh)).toMatchObject({ cached: null, input: { wh: expect.closeTo((fresh.read_wh / fresh.fresh) * 1e6, 9) } });
    expect(split(rowOf({ fresh: 10, cached: 0, output: 0 }, { read: 0, wrote: 0 }))).toEqual({ input: null, cached: null, output: null });
  });

  describe("a request's own part", () => {
    const setup = () => {
      const done: Array<{ model: string; read: number; wrote: number; at: number }> = [];
      const s = new Splitter(() => ({ idleW: 30, workingW: 80, efficiency: 100 }), () => {}, (w, at) => done.push({ model: w.model, read: Math.round(w.wh.read * 3600 * 1e6) / 1e6, wrote: Math.round(w.wh.wrote * 3600 * 1e6) / 1e6, at }));
      return {
        done,
        sample: (sec: number, card: number) => s.sample({ card, busy: null }, sec * 1000, sec * 1000),
        turn: (sec: number, ...works: Work[]) => s.turn(works.map((work) => ({ who: "a", work, writing: work.writing })), sec * 1000, sec * 1000),
        end: (sec: number) => s.end(sec * 1000, sec * 1000),
        kept: () => (s as unknown as { works: Set<Work> }).works.size,
      };
    };
    const over = (w: Work) => ((w.over = true), (w.tokens = { fresh: 1, cached: 0, output: 1 }));

    test("nothing is kept of the requests of a node that never says what it draws", () => {
      const { done, turn, kept } = setup();
      for (let i = 0; i < 100; i++) {
        const w = new Work("m");
        turn(1000 + i * 10, w);
        turn(1005 + i * 10);
        over(w);
      }
      turn(3000);
      expect([done.length, kept()]).toEqual([0, 0]);
    });

    test("until its first token it's reading, then writing, also after a pause; shared with who else is there", () => {
      const { done, sample, turn } = setup();
      const [a, b] = [new Work("m"), new Work("m2")];
      sample(0, 10); // 40 W, all idle
      turn(10, a);
      sample(10, 220); // 300 W
      a.writing = true;
      turn(12, a);
      turn(13, a, b); // half each
      turn(15, b);
      sample(16, 220);
      turn(17, b, a); // it goes on
      over(a);
      turn(18, b);
      expect(done).toEqual([]); // the last stretch is still open
      sample(20, 220);
      expect(done).toEqual([{ model: "m", read: 260 * 2, wrote: 260 * (1 + 1 + 0.5), at: 0 }]);
      over(b);
      turn(21);
      sample(22, 220); // the 6 seconds after it are its person's, but not the token's
      expect(done[1]).toEqual({ model: "m2", read: 260 * (1 + 2 + 0.5 + 2) + 235, wrote: 0, at: 0 });
    });

    test("one that was stopped, or wasn't measured all along, says nothing", () => {
      const { done, sample, turn, end } = setup();
      const [stopped, gap, early, good] = ["stopped", "gap", "early", "good"].map((m) => new Work(m)) as [Work, Work, Work, Work];
      turn(0, early); // nothing was measured yet
      over(early);
      turn(1);
      sample(1, 220);
      turn(2, stopped, gap);
      stopped.over = true;
      turn(3, gap);
      sample(4, 220);
      sample(70, 220);
      over(gap);
      turn(71, good);
      sample(72, 220);
      over(good);
      turn(73);
      end(74);
      expect(done.map((d) => d.model)).toEqual(["good"]);
      expect(done[0]!.read).toBe(258 * 2);
    });
  });

  test("stored by quarter of an hour, added up over a period, at the price of the time they worked", () => {
    const store = new Store(":memory:");
    const tokens = new TokenEnergy(store.db);
    const seven = at("2026-01-14T12:00:00Z"); // 10 cents become 20
    const span = { start: at("2026-01-14T00:00:00Z"), end: at("2026-01-15T00:00:00Z") };
    expect(tokens.report(span, all(price()))).toEqual([]);
    const row = many(100, [0, 0.03, 0], (r) => [500 + 5000 * r(), 0]);
    tokens.add([{ at: seven - QUARTER, node: "n1", model: "m", row }, { at: seven, node: "n1", model: "m", row }, { at: seven, node: "n2", model: "small", row: rowOf({ fresh: 5, cached: 0, output: 2000 }, { read: 0, wrote: 1 }) }]);
    tokens.add([{ at: seven, node: "n1", model: "m", row }]); // more of the same
    expect(store.db.query("SELECT n FROM token_energy WHERE model = 'm' ORDER BY at").values()).toEqual([[100], [200]]);
    const whole = row.read_wh + row.wrote_wh;
    const cents = (whole * 10 + (2 * whole + 1) * 20) / (3 * whole + 1);
    const wh = (row.read_wh / row.fresh) * 1e6;
    expect(tokens.report(span, all(price()))).toEqual([
      { id: "m", input: { wh: expect.closeTo(wh, 6), cost: expect.closeTo((wh / 1000) * (cents / 100), 9) }, cached: null, output: { wh: expect.closeTo(1200, 6), cost: expect.closeTo(1.2 * (cents / 100), 9) } },
      { id: "small", input: null, cached: null, output: { wh: 500, cost: expect.closeTo(0.5 * (cents / 100), 9) } },
    ]);
    expect(tokens.report(span, null)[0]!.output).toEqual({ wh: expect.closeTo(1200, 6), cost: null });
    expect(tokens.report({ start: seven + QUARTER, end: span.end }, all(price()))).toEqual([]);
    store.close();
  });
});

describe("the meter", () => {
  /** A node whose power is what `p` says, with real turns and a clock of its own. */
  const setup = (slots = 2) => {
    const store = new Store(":memory:");
    const energy = new Energy(store.db);
    const turns = new Turns(slots);
    const state = { p: { card: 10, busy: null } as Power | null, asked: 0, most: 0, now: 0, t: 0, answer: async () => {} };
    const node: Metered & { reachable: boolean } = {
      id: "n1", queue: { turns }, reachable: true,
      power: async () => {
        state.asked++;
        state.most = Math.max(state.most, ++state.now);
        await state.answer();
        state.now--;
        return state.p;
      },
    };
    const nodes = [node];
    const meter = new Meter({ nodes: () => nodes, energy, machine: () => ({ idleW: 30, workingW: 80, efficiency: 100 }), clock: () => state.t, now: () => at("2026-01-14T12:00:00Z") + state.t, everyMs: 0, quietMs: 0 });
    const rows = () => store.db.query<{ at: number; node_id: string; who: string; wh: number }, []>("SELECT * FROM energy ORDER BY who, at").all().map((r) => [r.who, Math.round(r.wh * 3600 * 1e6) / 1e6] as const);
    return { store, energy, turns, state, node, nodes, meter, rows };
  };
  const asks = async (state: { asked: number }, n = 2) => {
    for (const to = state.asked + n, end = Date.now() + 5000; state.asked < to && Date.now() < end; ) await Bun.sleep(2);
  };
  const never = new AbortController().signal;

  test("counts who holds a slot, not who waits, and saves it", async () => {
    const { store, turns, state, meter, rows } = setup(1);
    const [a, b] = [addUser(store, "A").id, addUser(store, "B").id];
    await asks(state);
    void turns.take({ chat: "c1", person: a, short: false, goesOn: false }, never, () => {});
    void turns.take({ chat: "c2", person: b, short: false, goesOn: false }, never, () => {});
    state.p = { card: 220, busy: true };
    await asks(state);
    state.t = 4000;
    turns.give("c1"); // now b's
    state.t = 6000;
    await asks(state);
    meter.stop();
    expect(Object.fromEntries(rows())).toEqual({ [a]: 260 * 4, [b]: 260 * 2, idle: 40 * 6 });
    expect(turns.onHeld).toBeNull();
    store.close();
  });

  test("an account that is removed: what it used, stored or not yet, is only a part of all removed ones", async () => {
    const { store, turns, state, meter, rows, energy } = setup();
    const [a, b] = [addUser(store, "A").id, addUser(store, "B").id];
    energy.add([{ at: at("2026-01-14T12:00:00Z"), node: "n1", who: a, wh: 1 }, { at: at("2026-01-14T12:00:00Z"), node: "n1", who: b, wh: 2 }, { at: 0, node: "n1", who: b, wh: 2 }]);
    state.p = { card: 220, busy: true };
    void turns.take({ chat: "c1", person: b, short: false, goesOn: false }, never, () => {});
    await asks(state);
    const { Accounts } = await import("../src/accounts/store.ts");
    addUser(store, "Boss", "admin");
    const accounts = new Accounts(store.db);
    accounts.remove(a);
    accounts.remove(b);
    expect(rows().map(([who, ws]) => [who, ws / 3600])).toEqual([["removed", 2], ["removed", 3]]);
    state.t = 1800;
    await asks(state);
    meter.stop();
    expect(Object.fromEntries(rows()).removed).toBeCloseTo(3 * 3600 + 258 * 1.8, 5);
    expect(JSON.stringify(store.db.query("SELECT * FROM energy").all())).not.toContain(b);
    store.close();
  });

  test("one question at a time, none to a node that is down; failures and a full database do nothing to replies", async () => {
    const { store, turns, state, node, nodes, meter, rows, energy } = setup();
    let go = () => {};
    state.answer = () => new Promise((r) => (go = r));
    await asks(state, 1);
    await turns.take({ chat: "c", short: false, goesOn: false }, never, () => {});
    await Bun.sleep(40);
    expect([state.asked, state.most]).toEqual([2, 1]); // the first came before that
    state.answer = () => Promise.reject(new Error("no"));
    go();
    await asks(state, 3);
    node.reachable = false;
    await Bun.sleep(10);
    const n = state.asked;
    await Bun.sleep(30);
    expect(state.asked).toBe(n);
    node.reachable = true;
    state.answer = async () => {};
    await asks(state);
    state.t += 3600;
    await asks(state);
    const said = console.error;
    const lines: string[] = [];
    console.error = (...l) => void lines.push(l.join(" "));
    const add = energy.add.bind(energy);
    energy.add = () => { throw new Error("database is locked"); };
    meter.save();
    energy.add = add;
    console.error = said;
    expect(lines).toEqual(["electricity: not measured: database is locked"]);
    expect(rows()).toEqual([]);
    expect([meter.wattsOf("n1"), meter.wattsOf("n2")]).toEqual([meter.watts, null]);
    expect([meter.tempOf("n1"), meter.tempOf("n2")]).toEqual([null, null]);
    state.p = { card: 10, busy: null, temp: 78 };
    await asks(state);
    expect(meter.tempOf("n1")).toBe(78);
    nodes.length = 0; // removed
    for (let i = 0; i < 100 && turns.onHeld; i++) await Bun.sleep(2);
    expect([meter.watts, meter.wattsOf("n1"), meter.tempOf("n1")]).toEqual([null, null, null]);
    meter.stop();
    expect(Object.keys(Object.fromEntries(rows()))).toContain("idle");
    turns.give("c");
    store.close();
  });
});

describe("a report", () => {
  const Q = QUARTER;
  test("adds up by column and person, with the price of each quarter of an hour", async () => {
    const store = new Store(":memory:");
    const energy = new Energy(store.db);
    const [a, b] = [addUser(store, "A").id, addUser(store, "B").id];
    const seven = at("2026-01-14T12:00:00Z"); // 7:00 there, when 10 cents become 20
    energy.add([
      { at: seven - Q, node: "n1", who: a, wh: 1000 }, { at: seven, node: "n1", who: a, wh: 1000 }, { at: seven, node: "n2", who: a, wh: 500 }, { at: seven, node: "n1", who: b, wh: 100 }, { at: seven, node: "n1", who: "idle", wh: 40 },
      { at: at("2025-12-31T12:00:00Z"), node: "n1", who: b, wh: 7 }, // before there was a price
    ]);
    const zone = new Zone("America/New_York");
    const days = cut(zone, "2026-01-13", "2026-01-15", "day");
    const r = await energy.report(days, all(price()));
    expect(r.total).toEqual({ wh: 2640, cost: expect.closeTo(0.1 + 0.2 + 0.1 + 0.02 + 0.008, 10) });
    expect(Object.fromEntries(r.by)).toEqual({ [a]: { wh: 2500, cost: expect.closeTo(0.4, 10) }, [b]: { wh: 100, cost: expect.closeTo(0.02, 10) }, idle: { wh: 40, cost: expect.closeTo(0.008, 10) } });
    expect(r.series.map((s) => [s.total.wh, Object.keys(s.parts).length])).toEqual([[0, 0], [2640, 3], [0, 0]]);
    expect(r.series[0]!.total).toEqual({ wh: 0, cost: 0 });
    expect(r.unpricedWh).toBe(0);
    const old = await energy.report(cut(zone, "2025-12-01", "2026-01-31", "month"), all(price()), b);
    expect([old.total, old.unpricedWh, old.series[0]!.total]).toEqual([{ wh: 107, cost: expect.closeTo(0.02, 10) }, 7, { wh: 7, cost: null }]);
    expect((await energy.report(days, null)).total).toEqual({ wh: 2640, cost: null });
    expect(energy.since()).toBe(at("2025-12-31T12:00:00Z"));
    store.close();
  });

  test("each node's by where it was, and by node", async () => {
    const store = new Store(":memory:");
    const [energy, tokens] = [new Energy(store.db), new TokenEnergy(store.db)];
    const flat = (cents: number) => price({ tz: "UTC", sheets: [sheet({ weekday: [{ from: "00:00", price: cents }], weekend: [{ from: "00:00", price: cents }] })] });
    const [before, after] = [at("2026-01-13T12:00:00Z"), at("2026-01-15T12:00:00Z")];
    const moved = at("2026-01-15T00:00:00Z");
    const pricing = new Pricing({
      places: [{ id: "a", name: "A", price: flat(10) }, { id: "b", name: "B", price: flat(30) }, { id: "c", name: "C", price: null }],
      nodes: { moves: { machine: FIRST_MACHINE, stays: [{ from: 0, place: "a" }, { from: moved, place: "b" }] }, free: { machine: FIRST_MACHINE, stays: [{ from: 0, place: "c" }] }, stays: { machine: FIRST_MACHINE, stays: [{ from: 0, place: "a" }] } },
    });
    const nodes = ["moves", "free", "stays", "unknown"];
    energy.add(nodes.flatMap((node) => [before, after].map((t) => ({ at: t, node, who: "idle", wh: 1000 }))));
    const days = cut(new Zone("UTC"), "2026-01-12", "2026-01-16", "day");
    const r = await energy.report(days, pricing);
    const [full, half] = [{ wh: 2000, cost: expect.closeTo(0.2, 10) }, { wh: 2000, cost: expect.closeTo(0.4, 10) }];
    expect(Object.fromEntries(r.byNode)).toEqual({ moves: half, free: { wh: 2000, cost: null }, stays: full, unknown: full });
    expect([r.total, r.unpricedWh]).toEqual([{ wh: 8000, cost: expect.closeTo(0.8, 10) }, 2000]);
    expect(r.series.map((s) => s.parts.idle?.wh ?? 0)).toEqual([0, 4000, 0, 4000, 0]);
    expect((await energy.report(days, pricing, "idle")).total).toEqual(r.total);
    const row = rowOf({ fresh: 5, cached: 0, output: 1000 }, { read: 0, wrote: 1 });
    tokens.add(["moves", "stays"].map((node) => ({ at: after, node, model: "m", row })));
    expect(tokens.report({ start: days[0]!.start, end: days.at(-1)!.end }, pricing)[0]!.output).toEqual({ wh: 1000, cost: expect.closeTo(0.2, 10) }); // half at 10, half at 30 cents
    expect([pricing.at("b", after), pricing.at("c", after)]).toEqual([30, null]);
    store.close();
  });

  test("a year of 100 people takes no more than a moment", async () => {
    const store = new Store(":memory:");
    const energy = new Energy(store.db);
    const people = Array.from({ length: 100 }, (_, i) => addUser(store, `P${i}`).id);
    const start = at("2025-01-01T00:00:00Z");
    const put = store.db.query("INSERT INTO energy VALUES (?, 'n1', ?, ?)");
    let sum = 0;
    store.db.transaction(() => {
      for (let q = 0; q < 365 * 96; q++) {
        put.run(start + q * Q, "idle", 10);
        sum += 10;
        for (let k = 0; k < 9; k++) (put.run(start + q * Q, people[(q * 7 + k * 11) % 100]!, 1 + k), (sum += 1 + k));
      }
    })();
    const plan = all(price({ sheets: [sheet({ from: "2025-01-01" }), sheet({ from: "2025-05-01" }), sheet({ from: "2025-11-01" })] }));
    const spans = cut(new Zone("UTC"), "2025-01-01", "2025-12-31", "month");
    const from = performance.now();
    const r = await energy.report(spans, plan);
    const took = performance.now() - from;
    expect(r.total.wh).toBeCloseTo(sum, 3);
    expect(r.by.size).toBe(101);
    const one = performance.now();
    expect((await energy.report(spans, plan, people[3])).total.wh).toBeCloseTo(r.by.get(people[3]!)!.wh, 6);
    console.log(`electricity: ${Math.round(took)} ms for a year, ${Math.round(performance.now() - one)} ms for one person's`);
    expect(took).toBeLessThan(3000);
    const steps = (who: string) => store.db.query<{ detail: string }, []>(`EXPLAIN QUERY PLAN WITH s AS MATERIALIZED (SELECT 1 AS a, 2 AS b) SELECT e.who, SUM(e.wh) FROM s CROSS JOIN energy e ${who ? "INDEXED BY energy_who" : "NOT INDEXED"} ON ${who} e.at >= s.a AND e.at < s.b GROUP BY e.who`).all().map((r) => r.detail).join("; ");
    expect(steps("")).toContain("SEARCH e USING PRIMARY KEY (at>? AND at<?)");
    expect(steps("e.who = 'x' AND")).toContain("SEARCH e USING COVERING INDEX energy_who (who=? AND at>? AND at<?)");
    store.close();
  });
});

describe("end to end", () => {
  const KEY = "test-key-0123456789abcdef";
  let mock: Subprocess;
  let nodeUrl = "";
  let dir = "";
  let app: App;
  let server: ReturnType<typeof Bun.serve>;
  let boss: typeof fetch;

  beforeAll(async () => {
    mock = Bun.spawn(["bun", path(import.meta.dir, "../../dev/mock-node.ts"), "--port", "0"], { env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "400", MOCK_POWER: "10,220" }, stdout: "pipe", stderr: "inherit" });
    const reader = (mock.stdout as ReadableStream<Uint8Array>).getReader();
    nodeUrl = /listening on (http:\/\/\S+)/.exec(new TextDecoder().decode((await reader.read()).value))![1]!;
    reader.releaseLock();
    dir = mkdtempSync(join(tmpdir(), "web-electricity-"));
    writeFileSync(join(dir, "key"), KEY, { mode: 0o600 });
    app = createApp(parseConfig({ node: { url: nodeUrl, key_file: join(dir, "key") }, data_dir: join(dir, "data"), web_tools: "stub" }, (p) => readFileSync(p, "utf8")), { flushMs: 50, keepMs: 50, meterTimes: { everyMs: 20, quietMs: 40 } });
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, srv) => app.fetch(req, srv) });
    await app.node.refresh();
    boss = fetchAs(app, "Boss", "admin");
  });
  afterAll(async () => {
    server?.stop(true);
    mock?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const call = async (who: typeof fetch, method: string, url: string, body?: unknown) => {
    const res = await who(`http://127.0.0.1:${server.port}${url}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };

  test("the plan: read, changed, refused; only for admins", async () => {
    const { nodes: _, ...first } = FIRST_PLAN;
    expect((await call(boss, "GET", "/api/admin/electricity/plan")).body).toMatchObject({ plan: first, now: { cents: { first: null } } });
    const placed = (p: Price) => ({ currency: "USD", places: [{ id: "first", name: "Home", price: p }] });
    const bad = await call(boss, "PUT", "/api/admin/electricity/plan", placed(price({ sheets: [sheet({ weekday: [{ from: "00:00", price: 1 }, { from: "7:00", price: 2 }] })] })));
    expect([bad.status, bad.body.error.field]).toEqual([400, "places.0.price.sheets.0.weekday.1.from"]);
    const flat = [{ from: "00:00", price: 20 }];
    const plan = placed(price({ tz: "UTC", sheets: [sheet({ weekday: flat, weekend: flat })] }));
    const saved = await call(boss, "PUT", "/api/admin/electricity/plan", plan);
    expect([saved.status, saved.body.plan, saved.body.now.cents, saved.body.nodes.first.length]).toEqual([200, plan, { first: 20 }, 1]);
    // Each node's own.
    const url = `/api/admin/nodes/${app.store.db.query<{ id: string }, []>("SELECT id FROM nodes").get()!.id}/electricity`;
    const machine = { idleW: 30, workingW: 80, efficiency: 80 };
    expect((await call(boss, "GET", url)).body).toMatchObject({ machine: FIRST_MACHINE, place: "first", places: [{ id: "first", name: "Home" }] });
    expect((await call(boss, "PUT", url, { machine, place: "first" })).body).toMatchObject({ machine, place: "first" });
    expect((await call(boss, "PUT", url, { machine: { ...machine, idleW: "x" }, place: "first" })).body.error.field).toBe("machine.idleW");
    expect((await call(boss, "PUT", url, { machine, place: "gone" })).body.error.field).toBe("place");
    expect((await call(boss, "GET", "/api/admin/nodes/none/electricity")).status).toBe(404);
    const guest = fetchAs(app, "Guest");
    for (const [m, u] of [["GET", ""], ["GET", "/plan"], ["PUT", "/plan"], ["GET", "/removed"]] as const) expect((await call(guest, m, `/api/admin/electricity${u}`, m === "PUT" ? plan : undefined)).status).toBe(403);
    expect((await call(boss, "GET", "/api/admin/electricity/nobody")).status).toBe(404);
    // The other settings don't mind.
    expect(Object.keys((await call(boss, "GET", "/api/admin/settings")).body.settings)).not.toContain("electricity");
  });

  test("a reply's energy is its person's, and the parts are the whole; the server stops with all of it stored", async () => {
    const guest = fetchAs(app, "Guest");
    const id = app.store.db.query<{ id: string }, []>("SELECT id FROM users ORDER BY rowid DESC LIMIT 1").get()!.id;
    const chat = (await call(guest, "POST", "/api/chats", { incognito: false })).body.chat.id;
    await call(guest, "POST", `/api/chats/${chat}/messages`, { text: "/table", effort: "low", parentId: null });
    let most = 0;
    for (let i = 0; i < 400; i++) {
      most = Math.max(most, (await call(boss, "GET", "/api/admin/electricity/plan")).body.now.watts ?? 0);
      if (!(await call(guest, "GET", `/api/chats/${chat}`)).body.run) break;
      await Bun.sleep(10);
    }
    expect(most).toBe((220 + 80) / 0.8);
    await Bun.sleep(100);
    const { body } = await call(boss, "GET", "/api/admin/electricity?period=today&tz=UTC");
    expect(body).toMatchObject({ days: 1, unit: "hour", tz: "UTC", currency: "USD", unpricedWh: 0, removed: null, people: [{ id, name: "Guest" }] });
    expect(body.since % QUARTER).toBe(0);
    expect(body.output).toBeGreaterThan(10);
    const parts = [body.idle, body.other, ...body.people];
    expect(parts.reduce((n, p) => n + p.wh, 0)).toBeCloseTo(body.total.wh, 9);
    expect(body.total.cost).toBeCloseTo((body.total.wh / 1000) * 0.2, 12);
    expect(body.people[0].wh).toBeGreaterThan(0);
    const column = body.series.find((s: any) => s.total.wh > 0);
    expect(Object.keys(column.parts)).toContain(id);
    const own = (await call(boss, "GET", `/api/admin/electricity/${id}?period=all&tz=UTC`)).body;
    expect(own).toMatchObject({ idle: null, other: null, people: [], removed: null, since: body.since });
    expect(own.output).toBeGreaterThanOrEqual(body.output);
    expect(own.total.wh).toBeGreaterThanOrEqual(body.people[0].wh);
    expect(own.series.every((s: any) => Object.keys(s.parts).length === 0)).toBe(true);
    expect(body.tokensPerKwh).toBeCloseTo((body.output / body.total.wh) * 1000, 6);
    expect(body.perMillion).toBeCloseTo((body.total.cost / body.output) * 1e6, 9);
    // What a token needs is the model's: the same for everyone, and only what it costs is for admins.
    const cols = app.store.db.query<any, []>("SELECT model, SUM(n) AS n, SUM(read_wh) AS read, SUM(wrote_wh) AS wrote, SUM(output) AS output, SUM(fresh + cached) AS input FROM token_energy GROUP BY model").all();
    expect(cols).toHaveLength(1);
    const use = app.store.db.query<any, []>("SELECT COUNT(*) AS n, SUM(output) AS output, SUM(input) AS input FROM usage WHERE outcome = 'done' AND estimated = 0").get();
    expect(cols[0]).toMatchObject(use);
    expect([cols[0].read > 0, cols[0].wrote > 0]).toEqual([true, true]);
    expect(cols[0].read + cols[0].wrote).toBeLessThanOrEqual(body.people[0].wh * (1 + 1e-9));
    app.store.db.exec("UPDATE token_energy SET output = 5000");
    const rate = { wh: (cols[0].wrote / 5000) * 1e6 };
    expect((await call(boss, "GET", "/api/admin/electricity?period=today&tz=UTC")).body.models).toEqual([{ id: cols[0].model, name: cols[0].model, input: null, cached: null, output: { wh: expect.closeTo(rate.wh, 6), cost: expect.closeTo((rate.wh / 1000) * 0.2, 9) } }]);
    expect((await call(guest, "GET", "/api/electricity?period=today&tz=UTC")).body.models[0].output).toEqual({ wh: expect.closeTo(rate.wh, 6), cost: null });
    // Everyone sees their own kWh; the money, and all that is about others, is for admins.
    const mine = (await call(guest, "GET", `/api/electricity?period=all&tz=UTC`)).body;
    expect(mine).toMatchObject({ currency: null, idle: null, other: null, people: [], removed: null, unpricedWh: mine.total.wh, total: { wh: own.total.wh, cost: null }, output: own.output, tokensPerKwh: own.tokensPerKwh, perMillion: null });
    expect(mine.series.every((s: any) => s.total.cost === null && Object.keys(s.parts).length === 0)).toBe(true);
    expect((await call(boss, "GET", "/api/electricity?period=all&tz=UTC")).body).toMatchObject({ currency: "USD", total: { wh: 0, cost: 0 } });
    await app.shutdown();
    const store = new Store(join(dir, "data", "web.sqlite"));
    expect(new Energy(store.db).since()).toBe(body.since);
    store.close();
  });
});
