// Which town is near a point, and where a town is: from a list on this server, so that nobody else hears what was asked.
// The list is towns.txt.zst, made by make-list.ts from GeoNames (CC BY 4.0): about 65,000 towns with 5,000 people or more, and
// seats of a region. It's read when it's needed for the first time (some 100 ms).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import list from "./towns.txt.zst" with { type: "file" };

export interface Town {
  name: string;
  /** "" where the country has none. */
  region: string;
  country: string;
  lat: number;
  lon: number;
  /** About how many live there; 0: not known. */
  people: number;
}
export interface Near { town: Town; km: number }

let towns: Town[] | null = null;
function all(): Town[] {
  if (towns) return towns;
  const out: Town[] = [];
  let [country, region] = ["", ""];
  // (Bundled, its path is the one beside the bundle.)
  for (const line of Bun.zstdDecompressSync(readFileSync(resolve(import.meta.dir, list))).toString("utf8").split("\n")) {
    const c = line.split("\t");
    if (c.length === 4) out.push({ name: c[0]!, region, country, lat: Number(c[1]) / 1000, lon: Number(c[2]) / 1000, people: Number(c[3]) });
    else if (line.startsWith("=")) country = line.slice(1);
    else if (line.startsWith("-")) region = line.slice(1);
  }
  return (towns = out);
}

const RAD = Math.PI / 180;
/** Along the ground. */
export function kmBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const h = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** About how far a town goes from its middle, by its people: 2 million, 8 km. */
const FAR_KM = 15;
const reach = (t: Town) => Math.min(FAR_KM, Math.sqrt(t.people) / 180);

/** The town a point is in or nearest to: the one whose edge is nearest, so that a place in a large city isn't said to be in the
 * suburb whose middle happens to be closer. `km`: to its middle. */
export function nearestTown(at: { lat: number; lon: number }): Near {
  let best: (Near & { edge: number }) | null = null;
  for (const town of all()) {
    // (Farther north or south than that: no need to work it out.)
    if (best && Math.abs(town.lat - at.lat) * 111 - FAR_KM > best.edge) continue;
    const km = kmBetween(at, town), edge = km - reach(town);
    if (!best || edge < best.edge) best = { town, km, edge };
  }
  return { town: best!.town, km: best!.km };
}

const plain = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
let names: string[] | null = null;

/** Towns by name, the largest first: "Springfield", or with the region or country behind it, "Springfield, Illinois". Those that
 * only begin with it come after those that are called so. */
export function findTowns(query: string, limit = 5): Town[] {
  const [name, ...where] = query.split(",").map(plain).filter(Boolean);
  if (!name) return [];
  names ??= all().map((t) => plain(t.name));
  const hits: Array<{ town: Town; whole: boolean }> = [];
  names.forEach((n, i) => {
    if (!n.startsWith(name)) return;
    const town = all()[i]!;
    if (where.every((w) => plain(town.region) === w || plain(town.country) === w)) hits.push({ town, whole: n === name });
  });
  return hits.sort((a, b) => Number(b.whole) - Number(a.whole) || b.town.people - a.town.people).slice(0, limit).map((h) => h.town);
}

/** "Springfield, Illinois, United States". */
export const nameOf = (t: Pick<Town, "name" | "region" | "country">) => [t.name, t.region, t.country].filter(Boolean).filter((p, i, a) => p !== a[i - 1]).join(", ");
