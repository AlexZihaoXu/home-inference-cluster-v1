import { expect, test } from "bun:test";
import { amountOf, axisLike, coloursFor, costAlone, costLike, kwhLike, perMillion, piled, readColours, usersOf } from "./energy";

const person = (id: string, wh: number, cost: number | null = wh / 1000) => ({ id, name: id.toUpperCase(), wh, cost });
const people = (n: number) => Array.from({ length: n }, (_, i) => person(`p${i}`, 100 - i));
const none = { removed: null, other: null, idle: null };

test("a person keeps their colour, whoever used the most", () => {
  const before = coloursFor(["a", "b", "c"]);
  expect(new Set(before.values()).size).toBe(3);
  expect(coloursFor(["c", "a"])).toEqual(new Map([["a", before.get("a")!], ["c", before.get("c")!]]));
  const other = coloursFor(["a", "d", "e", "f", "g"]); // more than there are colours in all
  expect(other.get("a")).toBe(before.get("a")!);
  expect(new Set(other.values()).size).toBe(5);
});

test("the colours of an earlier visit", () => {
  expect(readColours('{"a":2,"b":9,"c":"1x"}')).toEqual(new Map([["a", 2]]));
  for (const broken of [null, "", "{", "null", "[]"]) expect(readColours(broken).size).toBe(0);
});

test("a few people, then the others, then idle", () => {
  const few = usersOf({ people: people(3), removed: person("removed", 5), other: null, idle: person("idle", 900) });
  expect(few.map((u) => u.name)).toEqual(["P0", "P1", "P2", "Removed accounts", "Idle"]);
  const many = usersOf({ people: people(8), removed: person("removed", 5), other: person("other", 500, null), idle: person("idle", 900) });
  expect(many.map((u) => u.id)).toEqual(["p0", "p1", "p2", "p3", "p4", "others", "idle"]);
  const others = many[5]!;
  expect(others.members!.map((u) => u.id)).toEqual(["other", "p5", "p6", "p7", "removed"]);
  expect(others.wh).toBe(500 + 95 + 94 + 93 + 5);
  expect(others.cost).toBeCloseTo(0.287);
  expect(others.keys).toEqual(["other", "p5", "p6", "p7", "removed"]);
  expect(piled(many).map((u) => u.id).slice(-2)).toEqual(["others", "idle"]);
  expect(usersOf({ people: people(6), ...none }).map((u) => u.id)).toEqual(["p0", "p1", "p2", "p3", "p4", "p5"]); // one alone keeps its name
  expect(usersOf({ people: [], ...none })).toEqual([]);
});

test("numbers that belong together have as many decimals", () => {
  expect([48.312, 0.4, 0.001, 0].map(kwhLike(48.312))).toEqual(["48.31 kWh", "0.40 kWh", "<0.01 kWh", "0.00 kWh"]);
  expect([kwhLike(1234.5)(1234.5), kwhLike(123.45)(123.45), kwhLike(0.0421)(0.0421)]).toEqual(["1,235 kWh", "123.5 kWh", "0.042 kWh"]);
  expect([costLike(6, "USD")(6.104), costLike(6, "CAD")(0.001), costLike(0.2, "EUR")(0.1834), costLike(0.01, "USD")(0.0123), costLike(1500, "USD")(1500.4)]).toEqual(["$6.10", "<CA$0.01", "€0.183", "$0.0123", "$1,500"]);
  expect([costAlone(0.933, "USD"), costAlone(0.0421, "USD"), costAlone(12.5, "USD")]).toEqual(["$0.93", "$0.0421", "$12.50"]);
  const axis = (all: number[], currency?: string) => all.map(axisLike(all, currency));
  expect(axis([0, 0.5, 1])).toEqual(["0.0", "0.5", "1.0"]);
  expect(axis([0, 0.5, 1], "USD")).toEqual(["$0.00", "$0.50", "$1.00"]);
  expect(axis([0, 0.005, 0.01], "USD")).toEqual(["$0.000", "$0.005", "$0.010"]);
  expect(axis([0, 1, 2], "CAD")).toEqual(["CA$0", "CA$1", "CA$2"]);
});

test("for a million written tokens", () => {
  expect(perMillion({ total: { wh: 2000, cost: 0.3 }, unpricedWh: 0, output: 500_000, currency: "USD" })).toEqual({ cost: 0.6 });
  expect(perMillion({ total: { wh: 2000, cost: 0.15 }, unpricedWh: 1000, output: 500_000, currency: "USD" })).toEqual({ cost: 0.6 }); // half of it from before there was a price
  expect(perMillion({ total: { wh: 2000, cost: null }, unpricedWh: 2000, output: 500_000, currency: null })).toEqual({ kwh: 4 });
  expect(perMillion({ total: { wh: 2000, cost: 0.3 }, unpricedWh: 0, output: 0, currency: "USD" })).toBeNull();
});

test("an amount in kWh or money", () => {
  expect([amountOf({ wh: 1500, cost: 0.2 }, "kwh"), amountOf({ wh: 1500, cost: 0.2 }, "cost"), amountOf({ wh: 1500, cost: null }, "cost"), amountOf(undefined, "kwh")]).toEqual([1.5, 0.2, 0, 0]);
});
