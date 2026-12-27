// Which town is near a point, and where a town is: from a list on this server, so that nobody else hears what was asked.
// The list is towns.txt.zst, made by make-list.ts from GeoNames (CC BY 4.0): about 65,000 towns with 5,000 people or more, and
// seats of a region. It's read when it's needed for the first time (some 100 ms).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SHORT } from "./short-names.ts";
import list from "./towns.txt.zst" with { type: "file" };
import { wordsIn } from "./words.ts";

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
export const allTowns = (): readonly Town[] => all();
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

/** The names that one is written with: "Biel/Bienne" and "Kempten (Allgäu)" are found by each part, too. */
export function splitName(name: string): string[] {
  const parts = name.split(/ *\/ */).flatMap((p) => [p, p.replace(/ *\([^)]*\)/g, "")]);
  return [...new Set([name, ...parts])].filter(Boolean);
}

let byName: Array<{ words: string; town: Town }> | null = null;

/** Towns by name, the largest first: "Springfield", or with the region or country behind it, "Springfield, Illinois". Those that
 * only begin with it come after those that are called so. */
export function findTowns(query: string, limit = 5): Town[] {
  const [name, ...where] = query.split(",").map((p) => p.trim()).filter(Boolean);
  const words = wordsIn(name ?? "").join(" ");
  if (!words) return [];
  byName ??= all().flatMap((town) => splitName(town.name).map((n) => ({ words: wordsIn(n).join(" "), town })));
  const hits = new Map<Town, boolean>();
  for (const { words: w, town } of byName) {
    if (w.startsWith(words) && where.every((x) => isIn(town, x))) hits.set(town, hits.get(town) || w === words);
  }
  return [...hits].sort(([a, x], [b, y]) => Number(y) - Number(x) || b.people - a.people).slice(0, limit).map(([t]) => t);
}

/** Whether that is its region or country, also in short: "BC", "USA". */
export function isIn(t: Pick<Town, "region" | "country">, area: string): boolean {
  const w = areaWords(area);
  return !!w && (areaWords(t.region) === w || areaWords(t.country) === w);
}
let there: { regions: Map<string, Set<string>>; countries: Set<string> } | null = null;
function areasThere() {
  if (there) return there;
  const regions = new Map<string, Set<string>>();
  for (const t of all()) (regions.get(areaWords(t.region)) ?? regions.set(areaWords(t.region), new Set()).get(areaWords(t.region))!).add(t.country);
  return (there = { regions, countries: new Set(all().map((t) => areaWords(t.country))) });
}
/** Whether there is a region or a country of that name; null: neither. */
export function areaKind(name: string): "region" | "country" | null {
  const w = areaWords(name), { regions, countries } = areasThere();
  return !w ? null : countries.has(w) ? "country" : regions.has(w) ? "region" : null;
}
/** The country that is called so, or that alone has a region called so. */
export function countryOf(area: string): string | null {
  const w = areaWords(area), { regions, countries } = areasThere();
  if (countries.has(w)) return all().find((t) => areaWords(t.country) === w)!.country;
  const having = regions.get(w);
  return w && having?.size === 1 ? [...having][0]! : null;
}
/** Whether that country has a region of that name. */
export const hasRegion = (country: string, region: string) => areasThere().regions.get(areaWords(region))?.has(country) ?? false;
const areas = new Map<string, string>();
function areaWords(area: string): string {
  let w = areas.get(area);
  if (w === undefined) {
    if (areas.size > 10_000) areas.clear();
    w = wordsIn(area).join(" ");
    areas.set(area, (w = Object.hasOwn(SHORT, w) ? wordsIn(SHORT[w]!).join(" ") : w));
  }
  return w;
}

/** "Springfield, Illinois, United States". */
export const nameOf = (t: Pick<Town, "name" | "region" | "country">) => [t.name, t.region, t.country].filter(Boolean).filter((p, i, a) => p !== a[i - 1]).join(", ");
