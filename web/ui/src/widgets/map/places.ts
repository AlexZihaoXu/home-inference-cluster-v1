// What the model wrote about places on a map, read as leniently as the rest (catalog.ts): points as [latitude, longitude],
// as { lat, lon } or as text, markers, lines and circles. What isn't a place is named, so that the map can say so.

import { isRecord, toText, type Rec, type Run, type Value } from "../expr";
import type { Tone } from "../catalog";

/** Latitude and longitude, in degrees. */
export type Point = [number, number];
export interface Marker {
  at: Point;
  label: string;
  tone: Tone | null;
}
export interface Circle extends Marker {
  km: number;
}
export interface Places<T> {
  list: T[];
  /** What couldn't be placed: its label, or "" when it has none. */
  bad: string[];
}
/** `line`: through the markers, or its own ways. */
export type Way = true | { ways: Point[][]; bad: string[] };

const MOST = { markers: 200, circles: 50, points: 2000 };

const pick = (r: Rec, ...keys: string[]): Value => {
  for (const k of keys) if (Object.hasOwn(r, k)) return r[k];
  return undefined;
};
const AT = ["at", "position", "coordinates", "coords", "location", "point", "center", "latlng", "latLng"];

/** "48.858", "48.858° N", "9°8'22\" W": degrees, and which of the two it must be when a letter says so. */
function degrees(v: Value): { n: number; is: "lat" | "lon" | null } | null {
  if (typeof v === "number") return Number.isFinite(v) ? { n: v, is: null } : null;
  if (typeof v !== "string") return null;
  const m = /^([NSEW])?\s*([-+−–]?\d+(?:\.\d+)?)\s*°?\s*(?:(\d+(?:\.\d+)?)\s*['′’]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:["″”]|'')\s*)?([NSEW])?$/i.exec(v.trim());
  if (!m) return null;
  const side = (m[1] ?? m[5])?.toUpperCase();
  const whole = Number(m[2]!.replace(/[−–]/, "-"));
  const n = (Math.abs(whole) + Number(m[3] ?? 0) / 60 + Number(m[4] ?? 0) / 3600) * (m[2]![0] === "-" || /[−–]/.test(m[2]![0]!) || side === "S" || side === "W" ? -1 : 1);
  return { n, is: side ? (side === "N" || side === "S" ? "lat" : "lon") : null };
}

/** A pair as it was written. `sure`: it's known which one is the latitude. */
type Raw = { a: number; b: number; sure: boolean };

function pair(x: Value, y: Value): Raw | null {
  const [a, b] = [degrees(x), degrees(y)];
  if (!a || !b || (a.is && a.is === b.is)) return null;
  return a.is === "lon" || b.is === "lat" ? { a: b.n, b: a.n, sure: true } : { a: a.n, b: b.n, sure: !!(a.is || b.is) };
}

function raw(v: Value, depth = 0): Raw | null {
  if (Array.isArray(v)) return v.length >= 2 ? pair(v[0], v[1]) : null;
  if (typeof v === "string") {
    const parts = v.trim().replace(/^[([]|[)\]]$/g, "").split(/\s*[,;]\s*/);
    return parts.length === 2 ? pair(parts[0], parts[1]) : null;
  }
  if (!isRecord(v) || depth > 2) return null;
  const [lat, lon] = [pick(v, "lat", "latitude"), pick(v, "lon", "lng", "long", "longitude")];
  if (lat !== undefined || lon !== undefined) {
    const p = pair(lat, lon);
    return p && { ...p, sure: true };
  }
  const inner = pick(v, ...AT);
  if (inner === undefined) return null;
  const p = raw(inner, depth + 1);
  // GeoJSON has them the other way round.
  return p && v.type === "Point" && !p.sure ? { a: p.b, b: p.a, sure: true } : p;
}

/** A latitude that can't be one: they are all the other way round, longitude first. */
const swapped = (all: Array<Raw | null>) => all.some((p) => p && !p.sure && Math.abs(p.a) > 90) && all.every((p) => !p || p.sure || Math.abs(p.b) <= 90);

function settle(p: Raw | null, swap: boolean): Point | null {
  if (!p) return null;
  const [lat, lon] = swap && !p.sure ? [p.b, p.a] : [p.a, p.b];
  // 190° east is 170° west.
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 360 ? [lat, lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon] : null;
}

export function readPoint(v: Value): Point | null {
  const p = raw(v);
  return settle(p, swapped([p]));
}

/** A list of places; one alone counts too. */
function entries(v: Value, most: number): Value[] {
  if (!Array.isArray(v)) return isRecord(v) && pick(v, "lat", "latitude", ...AT) === undefined ? Object.entries(v).slice(0, most).map(([label, at]) => (isRecord(at) ? { label, ...at } : { label, at }) as Value) : [v];
  // [48.858, 2.294] itself, not a list of two places.
  return v.length === 2 && v.every((x) => typeof x === "number") ? [v] : v.slice(0, most);
}

function read<T extends Marker>(v: Value, run: Run, tone: (v: Value) => Tone | null, most: number, more: (r: Rec | null) => Omit<T, keyof Marker> | null): Places<T> {
  const items = entries(v, most).map((x) => {
    run.spend();
    const r = isRecord(x) ? x : null;
    const label = r ? pick(r, "label", "name", "title", "text") : undefined;
    return { r, at: raw(x), label: label === undefined ? "" : toText(label, run).replace(/\s+/g, " ").trim().slice(0, 80) };
  });
  const swap = swapped(items.map((i) => i.at));
  const out: Places<T> = { list: [], bad: [] };
  for (const { r, at, label } of items) {
    const [p, rest] = [settle(at, swap), more(r)];
    if (p && rest) out.list.push({ at: p, label, tone: r ? tone(pick(r, "tone", "color")) : null, ...rest } as T);
    else out.bad.push(label);
  }
  return out;
}

export const readMarkers = (v: Value, run: Run, tone: (v: Value) => Tone | null) => read<Marker>(v, run, tone, MOST.markers, () => ({}));

export const readCircles = (v: Value, run: Run, tone: (v: Value) => Tone | null, number: (v: Value) => number) =>
  read<Circle>(v, run, tone, MOST.circles, (r) => {
    if (!r) return null;
    const m = pick(r, "m", "meters", "metres");
    const km = m === undefined ? number(pick(r, "km", "radius", "r", "radiusKm", "radius_km")) : number(m) / 1000;
    return km > 0 && km < 20_000 ? { km } : null;
  });

export function readWay(v: Value, run: Run): Way | undefined {
  if (typeof v === "boolean") return v || undefined;
  if (typeof v === "string") return /^(false|no|off|0|)$/i.test(v.trim()) ? undefined : true;
  const list = isRecord(v) ? pick(v, "points", "path", "at", "coordinates") : v;
  if (!Array.isArray(list) || !list.length) return undefined;
  // One way, or several: then its first point is a list of points itself.
  const several = Array.isArray(list[0]) && (Array.isArray(list[0][0]) || isRecord(list[0][0]));
  const ways = ((several ? list : [list]) as Value[][]).slice(0, 20).map((w) => (Array.isArray(w) ? w : []).slice(0, MOST.points).map((x) => (run.spend(), raw(x))));
  const swap = swapped(ways.flat());
  const bad: string[] = [];
  const out = ways.map((w) => w.flatMap((p): Point[] => {
    const at = settle(p, swap);
    if (!at) bad.push("");
    return at ? [at] : [];
  }));
  return { ways: out.filter((w) => w.length > 1), bad };
}

/** What a map shows. */
export interface MapContent {
  markers: Marker[];
  ways: Point[][];
  circles: Circle[];
  center: Point | null;
  /** As maps on the web count it: 3 a continent, 10 a city, 15 streets. */
  zoom: number | null;
  /** In words, what couldn't be placed. Empty: everything is there. */
  problem: string;
}

/** Where a map without a readable place could be: nowhere. */
export function contentOf(p: { markers?: Places<Marker>; line?: Way; circles?: Places<Circle>; center?: { at: Point | null }; zoom?: number }): MapContent {
  const markers = p.markers?.list ?? [];
  const ways = p.line === true ? (markers.length > 1 ? [markers.map((m) => m.at)] : []) : (p.line?.ways ?? []);
  const bad = [...(p.markers?.bad ?? []), ...(p.circles?.bad ?? [])];
  const unread = bad.length + (p.line !== true && p.line ? p.line.bad.length : 0);
  const named = [...new Set(bad.filter(Boolean))];
  const nothing = !markers.length && !ways.length && !p.circles?.list.length && !p.center?.at;
  const problem = nothing ? "This map has no place that can be shown."
    : !unread ? ""
      : named.length ? `Not on the map: ${named.slice(0, 5).join(", ")}${named.length > 5 ? ` and ${named.length - 5} more` : ""}.`
        : unread === 1 ? "One place couldn't be put on the map." : `${unread} places couldn't be put on the map.`;
  return { markers, ways, circles: p.circles?.list ?? [], center: p.center?.at ?? null, zoom: p.zoom ?? null, problem };
}
export const isEmpty = (c: MapContent) => !c.markers.length && !c.ways.length && !c.circles.length && !c.center;
