// What the electricity section shows: who is a part of their own in the chart, in which colour, and the numbers.

import type { ElectricityReport, Energy } from "@/lib/api";
import type { Part } from "./ColumnChart";

/** kWh or money. */
export type Measure = "kwh" | "cost";
/** Which of them is shown: in the address, like the period. */
export const measureIn = (q: URLSearchParams): Measure => (q.get("electricity") === "cost" ? "cost" : "kwh");
export const measureText = (m: Measure) => ({ electricity: m === "cost" ? m : undefined });
export const amountOf = (e: Energy | undefined, m: Measure) => (!e ? 0 : m === "kwh" ? e.wh / 1000 : (e.cost ?? 0));

/** One line of the list, and one part of the columns. */
export interface User extends Part, Energy {
  /** The keys of the report's parts that are in it. */
  keys: string[];
  /** Has a page of its own. */
  page: boolean;
  /** A few words after the name. */
  about?: string;
  /** Those it stands for, with the most first. */
  members?: User[];
}

/** As many people have a colour of their own; the others share one. */
const MOST = 5;
const COLOURS = ["var(--wg-s1)", "var(--wg-s2)", "var(--wg-s3)", "var(--wg-s4)", "var(--wg-s5)", "var(--wg-s6)"];
const OTHERS = "var(--wg-quiet)";
const IDLE = "var(--use-idle)";

const KEY = "electricity-colours";
/** What an earlier visit kept: person to number of colour. */
export function readColours(saved: string | null): Map<string, number> {
  try {
    return new Map(Object.entries(JSON.parse(saved ?? "{}") as Record<string, unknown>).filter((e): e is [string, number] => COLOURS[e[1] as number] !== undefined));
  } catch {
    return new Map();
  }
}
/** A person keeps their colour in this browser, whatever the period shows and whoever used the most. */
let kept: Map<string, number> | undefined;
function earlier(): Map<string, number> {
  try {
    return readColours(localStorage.getItem(KEY));
  } catch {
    return new Map(); // Storage is blocked: while the page is open, then.
  }
}
export function coloursFor(ids: readonly string[]): Map<string, string> {
  kept ??= earlier();
  const taken = new Set<number>();
  const mine = new Map<string, number>();
  for (const id of [...ids].sort()) {
    const c = kept.get(id);
    if (c !== undefined && !taken.has(c)) taken.add(c), mine.set(id, c);
  }
  // Rather one that nobody had yet.
  const had = new Set(kept.values());
  const free = COLOURS.map((_, i) => i).filter((i) => !taken.has(i)).sort((a, b) => Number(had.has(a)) - Number(had.has(b)) || a - b);
  for (const id of [...ids].sort()) if (!mine.has(id)) mine.set(id, free.shift()!);
  if ([...mine].some(([id, c]) => kept!.get(id) !== c)) {
    for (const [id, c] of mine) kept.set(id, c);
    try {
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
    } catch {
      // Blocked or full.
    }
  }
  return new Map([...mine].map(([id, c]) => [id, COLOURS[c]!]));
}

const both = (list: readonly Energy[]): Energy => ({ wh: list.reduce((a, e) => a + e.wh, 0), cost: list.every((e) => e.cost === null) ? null : list.reduce((a, e) => a + (e.cost ?? 0), 0) });

/** Who used it: the people with the most, the others together, and last what nobody caused. */
export function usersOf(r: Pick<ElectricityReport, "people" | "removed" | "other" | "idle">): User[] {
  const people = r.people.filter((p) => p.wh > 0);
  const [own, more] = [people.slice(0, MOST), people.slice(MOST)];
  const colours = coloursFor(own.map((p) => p.id));
  const user = (id: string, name: string, e: Energy, colour: string, page: boolean, about?: string): User => ({ id, name, wh: e.wh, cost: e.cost, colour, keys: [id], page, about });
  const others = [
    ...more.map((p) => user(p.id, p.name, p, OTHERS, true)),
    ...(r.removed && r.removed.wh > 0 ? [user("removed", "Removed accounts", r.removed, OTHERS, true)] : []),
    ...(r.other && r.other.wh > 0 ? [user("other", "Direct use", r.other, OTHERS, false, "not through this app")] : []),
  ].sort((a, b) => b.wh - a.wh);
  return [
    ...own.map((p) => user(p.id, p.name, p, colours.get(p.id)!, true)),
    ...(others.length > 1 ? [{ id: "others", name: "Others", ...both(others), colour: OTHERS, keys: others.flatMap((o) => o.keys), page: false, members: others }] : others),
    ...(r.idle && r.idle.wh > 0 ? [user("idle", "Idle", r.idle, IDLE, false, "what the machine always draws")] : []),
  ];
}

const place = (u: User) => (u.id === "idle" ? COLOURS.length + 1 : u.colour === OTHERS ? COLOURS.length : COLOURS.indexOf(u.colour));
/** From the bottom of a column to its top: the people in the order of their colours, so that they can be compared, and
 * idle over them. */
export const piled = (users: readonly User[]): User[] => [...users].sort((a, b) => place(a) - place(b));

const formats = new Map<string, Intl.NumberFormat>();
function format(v: number, digits: number, currency?: string): string {
  const key = `${digits}${currency ?? ""}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits, ...(currency ? { style: "currency", currency } : {}) })));
  const least = 10 ** -digits;
  return v > 0 && v < least ? `<${f.format(least)}` : f.format(v);
}
/** How numbers are written that belong together, by the largest of them: all with as many decimals. */
export function kwhLike(most: number): (kwh: number) => string {
  const digits = most >= 1000 ? 0 : most >= 100 ? 1 : most >= 1 ? 2 : 3;
  return (v) => `${format(v, digits)} kWh`;
}
export function costLike(most: number, currency: string): (v: number) => string {
  const digits = most >= 1000 ? 0 : most >= 1 || most === 0 ? 2 : most >= 0.05 ? 3 : 4;
  return (v) => format(v, digits, currency);
}
/** One that stands alone. */
export const costAlone = (v: number, currency: string) => costLike(v >= 0.1 ? Math.max(1, v) : v, currency)(v);
/** The numbers of an axis: as many decimals as its steps need. */
export function axisLike(all: readonly number[], currency?: string): (v: number) => string {
  const digits = Math.max(...all.map((v) => (String(v).split(".")[1] ?? "").length));
  return (v) => format(v, currency && digits ? Math.max(2, digits) : digits, currency);
}

/** For a million written tokens: money where there's a price, else kWh. Null: nothing was written. Energy from before
 * there was a price counts at the average of the rest. */
export function perMillion(r: Pick<ElectricityReport, "total" | "unpricedWh" | "output" | "currency">): { cost: number } | { kwh: number } | null {
  if (r.output <= 0 || r.total.wh <= 0) return null;
  const kwh = (r.total.wh / r.output) * 1000;
  const priced = r.total.wh - r.unpricedWh;
  return r.currency && r.total.cost !== null && priced > 0 ? { cost: ((r.total.cost / priced) * r.total.wh * 1e6) / r.output } : { kwh };
}
