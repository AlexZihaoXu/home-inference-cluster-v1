// The maths of a map: places on the flat map that everybody knows (Web Mercator), which part of it holds them all, and where
// a place is on the screen. x and y go from 0 to 1, from the west to the east and from the north to the south; at zoom z the
// whole world is 512 * 2^z pixels wide, as MapLibre counts it.

import type { Circle, MapContent, Point } from "./places";

/** The middle, and the zoom. */
export interface View {
  x: number;
  y: number;
  zoom: number;
}
export interface Size {
  w: number;
  h: number;
}
export type XY = [number, number];

/** No map goes further to the poles. */
const TOP = 85.0511;
const EARTH_KM = 40_075;
const WORLD = 512;
/** The zoom of one place alone, and of several that are close to each other. */
const ONE = 13;
const NEAR = 15;
export const MAX_ZOOM = 17;

export const xOf = (lon: number) => (lon + 180) / 360;
export const yOf = (lat: number) => {
  const s = Math.sin((Math.max(-TOP, Math.min(TOP, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
export const lonOf = (x: number) => (x - Math.floor(x)) * 360 - 180;
export const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
export const xy = ([lat, lon]: Point): XY => [xOf(lon), yOf(lat)];
export const scaleOf = (zoom: number) => WORLD * 2 ** zoom;

/** As large as it is there: towards the poles this map stretches. */
export const radiusOf = (c: Circle) => c.km / (EARTH_KM * Math.max(0.09, Math.cos((c.at[0] * Math.PI) / 180)));

/** The same place, in the copy of the world closest to `x0`. */
export const near = (x: number, x0: number) => x - Math.round(x - x0);

/** A way that goes on over the edge of the map instead of back across the whole world. */
export function unrolled(way: Point[], x0: number): XY[] {
  let last = x0;
  return way.map((p) => {
    const [x, y] = xy(p);
    last = near(x, last);
    return [last, y];
  });
}

/** From where to where all of it goes. Around the back of the world where that is shorter. */
export function boundsOf(c: MapContent): { x0: number; x1: number; y0: number; y1: number } | null {
  const spans: Array<[number, number]> = [];
  let [y0, y1] = [Infinity, -Infinity];
  const add = ([x, y]: XY, r = 0) => {
    spans.push([x - r, x + r]);
    y0 = Math.min(y0, y - r);
    y1 = Math.max(y1, y + r);
  };
  for (const m of c.markers) add(xy(m.at));
  for (const way of c.ways) {
    const flat = unrolled(way, xOf(way[0]![1]));
    const xs = flat.map((p) => p[0]);
    spans.push([Math.min(...xs), Math.max(...xs)]);
    for (const [, y] of flat) [y0, y1] = [Math.min(y0, y), Math.max(y1, y)];
  }
  for (const o of c.circles) add(xy(o.at), radiusOf(o));
  if (!spans.length) return null;
  // Start behind the widest gap.
  const on = spans.map(([a, b]) => ({ a: a - Math.floor(a), l: Math.min(1, b - a) })).sort((p, q) => p.a - q.a);
  let [best, start, end] = [-Infinity, on[0]!.a, on[0]!.a];
  on.forEach(({ a }, i) => {
    // What starts here, seen as the first one: how far do all go?
    const to = Math.max(...on.map((s, j) => (j < i ? s.a + 1 : s.a) + s.l));
    if (1 - (to - a) > best + 1e-12) [best, start, end] = [1 - (to - a), a, to];
  });
  return { x0: start, x1: Math.max(start, end), y0: Math.max(0, y0), y1: Math.min(1, y1) };
}

/** The least zoom: the world fills the box, never less. */
export const minZoom = ({ w, h }: Size) => Math.max(0, Math.log2(Math.max(w, h) / WORLD));

/** What to show at first. `room`: px to keep free around what is on it. */
export function fit(c: MapContent, size: Size, room: number): View {
  const b = boundsOf(c);
  const least = minZoom(size);
  const middle: XY = c.center ? xy(c.center) : b ? [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2] : [0.5, 0.5];
  let zoom: number;
  if (c.zoom !== null) zoom = c.zoom - 1; // others count tiles of 256 px, MapLibre of 512
  else if (!b) zoom = ONE - 2;
  else {
    // From the middle to the furthest side: with a centre that was asked for, both sides must have room.
    const x0 = near(b.x0, middle[0] - (b.x1 - b.x0) / 2);
    const half = [Math.max(Math.abs(middle[0] - x0), Math.abs(x0 + b.x1 - b.x0 - middle[0])), Math.max(middle[1] - b.y0, b.y1 - middle[1])] as const;
    const free = (n: number) => Math.max(20, n / 2 - Math.min(room, n / 5));
    const k = Math.min(half[0] ? free(size.w) / half[0] : Infinity, half[1] ? free(size.h) / half[1] : Infinity);
    zoom = Math.min(c.markers.length + c.circles.length + c.ways.length === 1 && !c.circles.length && !c.ways.length ? ONE : NEAR, Math.log2(k / WORLD));
  }
  return hold({ x: middle[0], y: middle[1], zoom: Math.min(MAX_ZOOM, zoom) }, size, least);
}

/** Not further out than the world, and not beyond its poles. */
export function hold(v: View, size: Size, least = minZoom(size)): View {
  const zoom = Math.max(least, v.zoom);
  const half = size.h / 2 / scaleOf(zoom);
  return { x: v.x - Math.floor(v.x), y: Math.min(1 - half, Math.max(half, v.y)), zoom };
}

/** Where a place is in the box, in px. */
export function place([x, y]: XY, v: View, { w, h }: Size): XY {
  const s = scaleOf(v.zoom);
  return [(near(x, v.x) - v.x) * s + w / 2, (y - v.y) * s + h / 2];
}

/** The tile that holds the middle. */
export function tileAt(v: View, z: number): [number, number, number] {
  const n = 2 ** z;
  const at = (t: number) => Math.min(n - 1, Math.max(0, Math.floor(t * n)));
  return [z, at(v.x), at(v.y)];
}

/** Everything of it is still in the box. */
export function inSight(c: MapContent, v: View, size: Size): boolean {
  const points = [...c.markers.map((m) => m.at), ...c.circles.map((o) => o.at), ...c.ways.flat()];
  return points.every((p) => {
    const [x, y] = place(xy(p), v, size);
    return x >= 0 && y >= 0 && x <= size.w && y <= size.h;
  });
}
