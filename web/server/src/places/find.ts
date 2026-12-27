// Where a place is, by its name (docs/maps.md): from places.sqlite, which lies beside the map files, and without it only towns, from
// the list in places.ts. Nobody else hears what is looked up, and nothing here logs it.

import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { join } from "node:path";
import { markOf } from "../maps/tile-file.ts";
import { columnOf, INDEX_FILE, INDEX_VERSION, reachOf, rowOf, SURE_KM } from "./index-file.ts";
import { kindsOf, sayKind } from "./kinds.ts";
import { areaKind, countryOf, findTowns, hasRegion, isIn, kmBetween, nameOf, splitName, type Town } from "./places.ts";
import { isCommon, isRoad, isSide, wordsIn } from "./words.ts";

const LOOK_MS = 30_000;
/** Farther than this from a town, something isn't there any more (and from its edge). */
const AROUND_KM = 40;
/** Kinds that are known without a town. */
const WIDE = new Set(["city", "town", "village", "state", "country", "lake", "river", "sea", "bay", "strait", "island", "national_park", "nature_reserve", "protected_area", "university", "aerodrome"]);
/** So near to each other, two of the same name are the same place on a map. */
const SAME_KM = 1;

export interface Found {
  name: string;
  kind: string;
  /** "Reykjavík, Capital Region, Iceland"; for a town without itself. */
  where: string;
  lat: number;
  lon: number;
  /** To what it was asked to be near. */
  km?: number;
}
export interface Answer {
  /** The best first. With `kind`: the nearest ones. */
  found: Found[];
  /** "one": this is it. "several": others fit as well. "weak": nothing is called so; this is the closest. "elsewhere": it is, but not
   * where it was asked for. */
  sure: "one" | "several" | "weak" | "elsewhere" | "none";
  /** It was a kind of place ("library"), and these are the nearest. */
  kind?: string;
  /** What to know about it, for the model. */
  notes: string[];
  /** Not found, and it may be because it's where only towns are known. */
  outside?: true;
}

export interface Point { lat: number; lon: number }
/** Where to look: a town, a part of one, a point. */
interface Spot extends Point { km: number; label: string; /** With its region and country. */ full: string; country?: string; /** Its region is called the same: New York. */ same?: boolean }
/** `spots`: one of them; `areas`: regions and countries, each of them. */
interface Where { spots: Spot[]; areas: string[]; unknown: string[]; /** The spots' name is also that of a region or country ("Victoria", "New York"). */ also?: string }
interface Row { id: number; name: string; kind: string; lat: number; lon: number; weight: number; words: number; tname: string | null; region: string; country: string; tlat: number; tlon: number; people: number; /** Found by its name in another language. */ also?: true }
interface Hit extends Row { score: number; exact: boolean; /** In or near which of the spots; -1: in the region that is called as the town is. */ spot: number }

const TOWNS = ["city", "town", "village", "hamlet", "locality", "isolated_dwelling", "farm", "neighbourhood"];
const FEW = 200;
const ROW = `SELECT p.id, p.name, k.name AS kind, p.lat / 1e5 AS lat, p.lon / 1e5 AS lon, p.weight, p.words, t.name AS tname, coalesce(t.region, '') AS region, coalesce(t.country, '') AS country,
  t.lat AS tlat, t.lon AS tlon, coalesce(t.people, 0) AS people`;

export class PlaceFinder {
  private db: Database | null = null;
  private seen = "";
  private at = -Infinity;
  private kinds = new Set<string>();
  /** Where the streets and buildings are: "Iceland". "": nowhere. */
  private area = "";

  /** `folder`: the one with the map files. */
  constructor(private readonly folder: string | null, private readonly clock: () => number = () => performance.now()) {}

  close() {
    this.db?.close();
    this.db = null;
  }

  /** The list, if there is one. A new one takes the place of the old one by itself. */
  private get list(): Database | null {
    if (!this.folder || this.clock() - this.at < LOOK_MS) return this.db;
    this.at = this.clock();
    const path = join(this.folder, INDEX_FILE), s = statSync(path, { throwIfNoEntry: false }), mark = s ? markOf(s) : "";
    if (mark === this.seen) return this.db;
    this.seen = mark;
    this.close();
    [this.area, this.kinds] = ["", new Set()];
    if (!s) return null;
    let db: Database | null = null;
    try {
      db = new Database(path, { readonly: true });
      const version = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
      if (version !== INDEX_VERSION) throw new Error(`it's of version ${version}, not ${INDEX_VERSION}: make it again`);
      db.run("PRAGMA cache_size = -16000");
      this.area = (db.query("SELECT value FROM about WHERE what = 'area'").get() as { value: string } | null)?.value ?? "";
      this.kinds = new Set((db.query("SELECT name FROM kind").all() as Array<{ name: string }>).map((k) => k.name));
      this.db = db;
    } catch (err) {
      db?.close();
      console.warn(`maps: ${INDEX_FILE} can't be used: ${(err as Error).message}`);
    }
    return this.db;
  }

  /** What it knows more of than towns; "" when there is only their list. */
  get streets(): string {
    void this.list;
    return this.area;
  }

  /** "Hyde Park, London"; a kind of place with where, "library, London". `near`: a place, or "51.51, -0.13". */
  find(text: string, near = ""): Answer {
    const notes: string[] = [];
    const center = near ? this.spot(near) : null;
    if (near && !center) notes.push(`"near" wasn't found, so it wasn't used.`);
    const parts = text.replace(/ (?:near|close to|around) /i, ", ").split(",").map((p) => p.trim()).filter(Boolean);
    if (!parts.length || !wordsIn(parts[0]!).length) return { found: [], sure: "none", notes: ["That isn't a name."] };
    if (pointIn(text)) return { found: [], sure: "none", notes: ["These are coordinates already."] };
    const [name, rest] = [parts[0]!, parts.slice(1)];
    const where = rest.length ? this.where(rest) : null;
    const answer = this.kindNear(name, where, center, notes) ?? this.named(name, where, center, notes);
    if (center) for (const f of answer.found) f.km = kmBetween(center, f);
    return answer;
  }

  /** What stands before the first comma, and the country of what follows. */
  parts(text: string): { street: string; rest: string; country: string | null } {
    const [street = "", ...rest] = text.split(",").map((p) => p.trim()).filter(Boolean);
    if (!rest.length) return { street, rest: "", country: null };
    const w = this.where(rest);
    return { street, rest: rest.join(", "), country: w.spots[0]?.country || (w.areas.map(countryOf).find((c) => c !== null) ?? null) };
  }
  /** Where "near" is. */
  center(near: string): Point | null {
    return near ? this.spot(near) : null;
  }

  // ---- Where to look ----

  private spot(text: string): Spot | null {
    const p = pointIn(text);
    if (p) return { ...p, km: 0, label: "", full: "" };
    const parts = text.split(",").map((x) => x.trim()).filter(Boolean);
    if (!parts.length) return null;
    const whole = this.where(parts);
    if (!whole.unknown.includes(parts[0]!) && whole.spots[0]) return whole.spots[0];
    const a = this.named(parts[0]!, parts.length > 1 ? this.where(parts.slice(1)) : null, null, []);
    return a.found[0] && (a.sure === "one" || a.sure === "several") ? { ...a.found[0], km: 0.5, label: a.found[0].name, full: a.found[0].name } : (whole.spots[0] ?? null);
  }

  /** What stands behind the commas, from the largest: a country, a region, a town, a part of it. */
  private where(parts: string[]): Where {
    const w: Where = { spots: [], areas: [], unknown: [] };
    for (const part of parts.toReversed()) {
      const area = areaKind(part) !== null;
      // "Victoria" and "New York" are both. As the last one with something before it, it's the region.
      const towns = area && (part !== parts[0] || part.length < 4) ? [] : this.towns(part, w);
      if (towns.length) w.spots = towns;
      else if (area) w.areas.push(part);
      else if (!/^[\dA-Z]{2,4}[ -]?[\dA-Z]{2,4}$|^\d+$/.test(part)) w.unknown.push(part); // (a postal code is no loss)
      if (towns.length) w.also = area ? part : undefined;
    }
    return w;
  }

  /** Towns and parts of towns of that name, the largest first. */
  private towns(name: string, inside: Where): Spot[] {
    const words = wordsIn(name);
    if (!words.length) return [];
    if (!this.list) {
      return findTowns(name, 50).filter((t) => isCalled(t, words) && inside.areas.every((a) => isIn(t, a))).slice(0, 5).map((t) => ({ lat: t.lat, lon: t.lon, km: reachOf(t), label: t.name, full: nameOf(t), country: t.country }));
    }
    const rows = this.rows(words, { ...inside, unknown: [] }, TOWNS).filter((r) => r.words <= words.length && inside.areas.every((a) => isIn(r, a)));
    const best = rows.sort((a, b) => b.weight - a.weight).slice(0, 5);
    // (A hamlet isn't meant beside a town.)
    return best.filter((r) => r.weight >= best[0]!.weight - 25).map((r) => ({ lat: r.lat, lon: r.lon, km: r.kind === "neighbourhood" ? 2 : reachOf({ people: 10 ** ((r.weight - 40) / 7) }), label: r.name, full: nameOf(r), country: r.country, same: isIn(r, name) }));
  }

  // ---- By name ----

  /** Everything with these words: near the spots, or in the whole list. */
  private rows(words: string[], where: Where | null, kinds?: readonly string[]): Row[] {
    const db = this.list;
    if (!db || !words.length) return [];
    const all = words.map((w) => `"${w}"`).join(" AND ");
    const only = kinds ? `AND k.name IN (${kinds.map((k) => `'${k}'`).join(",")})` : "";
    const from = `FROM names JOIN place p ON p.id = names.rowid JOIN kind k ON k.id = p.kind LEFT JOIN town t ON t.id = p.town WHERE names MATCH ? ${only}`;
    const out = new Map<number, Row>();
    // In its own name first; a name in another language only counts with all its words.
    for (const [i, match] of [`name : (${all})`, `also : "${words.join("_")}"`].entries()) {
      const found: Row[] = [];
      if (where?.spots.length) {
        for (const s of where.spots) {
          const [dy, dx] = [(s.km + AROUND_KM) / 111, (s.km + AROUND_KM) / 111 / Math.max(0.05, Math.cos((s.lat * Math.PI) / 180))];
          found.push(...(db.query(`${ROW} ${from} AND p.lat BETWEEN ? AND ? AND p.lon BETWEEN ? AND ? ORDER BY min(p.words, ${words.length + 3}), p.weight DESC LIMIT ${FEW}`)
            .all(match, Math.round((s.lat - dy) * 1e5), Math.round((s.lat + dy) * 1e5), Math.round((s.lon - dx) * 1e5), Math.round((s.lon + dx) * 1e5)) as Row[]));
        }
      } else found.push(...(db.query(`${ROW} ${from} ORDER BY min(p.words, ${words.length + 3}), p.weight DESC LIMIT ${where?.areas.length ? 3000 : FEW}`).all(match) as Row[]));
      for (const r of found) if (!out.has(r.id)) out.set(r.id, i ? { ...r, words: words.length, also: true } : r);
    }
    return [...out.values()];
  }

  private ranked(words: string[], where: Where | null, center: Spot | null): Hit[] {
    if (where?.also) {
      const inTown = this.ranked(words, { ...where, also: undefined }, center);
      return inTown.length ? inTown : this.ranked(words, { spots: [], areas: [...where.areas, where.also], unknown: [] }, center).map((r) => ({ ...r, spot: -1 }));
    }
    // Near a point: what is there goes first, and only then the rest of the world.
    const nearby = center && !where ? this.rows(words, { spots: [{ ...center, km: center.km + 60 }], areas: [], unknown: [] }) : [];
    const rows = nearby.some((r) => r.words <= words.length + 1) ? nearby : this.rows(words, where);
    const out: Hit[] = [];
    for (const r of rows) {
      // (Of some the region isn't known: they are far from every town.)
      const notIn = where?.areas.filter((a) => !isIn(r, a) && !isIn({ region: r.name, country: r.name }, a)) ?? [];
      if (notIn.some((a) => regionOf(r) || !hasRegion(r.country, a))) continue;
      // "Main Street" is also "Main Street North".
      const own = r.also ? words : wordsIn(r.name), more = own.filter((w) => !words.includes(w));
      const exact = more.length === 0, sides = !exact && more.every((w) => isSide(w) || (r.tname && r.tname !== r.name && wordsIn(r.tname).includes(w)));
      let score = r.weight + (exact ? 40 : sides ? 34 : more.length === 1 ? 14 : 0) + (own[0] === words[0] ? 5 : 0) - (r.also ? 4 : 0) - (notIn.length ? 20 : 0);
      let spot = 0;
      if (where?.spots.length) {
        const [i, far] = where.spots.map((s, i) => [i, Math.max(0, kmBetween(s, r) - s.km)] as const).reduce((a, b) => (b[1] + b[0] * 8 < a[1] + a[0] * 8 ? b : a));
        if (far > AROUND_KM) continue;
        spot = i;
        // What is said to be in that town goes before what is only near it.
        score += (r.tname && wordsIn(r.tname).join() === wordsIn(where.spots[i]!.label).join() ? 12 : 0) - 12 * Math.log2(1 + far / 4) - i * 8;
      }
      if (center) score -= 8 * Math.log2(1 + kmBetween(center, r) / 3);
      out.push({ ...r, score, exact: exact || sides, spot });
    }
    return out.sort((a, b) => b.score - a.score);
  }

  private named(name: string, where: Where | null, center: Spot | null, notes: string[]): Answer {
    if (!this.list) return this.townOnly(name, where, notes);
    const words = wordsIn(name);
    const done = (rows: Hit[], sure: Answer["sure"] | "" = rows[0]!.exact ? "" : "weak"): Answer => {
      const weak = sure !== "";
      const found: Hit[] = [];
      for (const r of rows) if (found.length < 4 && !found.some((f) => sameThing(f, r))) found.push(r);
      const [first, second] = found;
      const several = !!second && second.exact === first!.exact && second.score > first!.score - 15;
      // The others: only those that somebody could mean as well.
      const others = found.slice(1).filter((r) => (weak || several ? r.score > first!.score - 30 : r.exact && r.score > first!.score - 40));
      if (first!.kind === "street" && !notes.some((n) => n.startsWith("The data has no house"))) notes.push("For a street the point is about in the middle of it.");
      if (!where && !center && !weak && !WIDE.has(first!.kind)) notes.push(`No town was given, so this may be another one of that name: the data has streets and buildings only for ${this.area}.`);
      // "Hyde Park, London" is in a smaller London, because the data has no streets of the large one.
      const other = where && first!.spot > 0 ? where.spots[first!.spot]! : null;
      if (other && !sure) notes.push(elsewhere(other, where!.spots[0]!));
      // "Central Park, New York" is a part of a small town in that state, because the data doesn't have the one in the city.
      if (first!.spot < 0 && where!.spots[0]?.same && !sure && !TOWNS.slice(0, 3).includes(first!.kind)) notes.push(`That is somewhere in the region ${where!.also}, not in the city ${where!.spots[0]!.full}. If the one in the city was meant, this isn't it.`);
      return { found: [first!, ...others].map((r) => this.show(r)), sure: sure || (several ? "several" : "one"), notes };
    };
    if (where?.unknown.length) notes.push(`${where.unknown.map((u) => `"${u}"`).join(" and ")} isn't in the data, so it was left out.`);

    let rows = this.ranked(words, where, center);
    if (rows.length) return done(rows);

    // "120 King Street West": there are no house numbers.
    const number = /^\d+[a-z]?(?:[-–/]\d+)?\s+(?=\S)/i.exec(name)?.[0];
    if (number) {
      rows = this.ranked(wordsIn(name.slice(number.length)), where, center).filter((r) => r.kind === "street" || r.kind === "highway");
      if (rows.length) {
        notes.push(`The data has no house numbers: the point is somewhere on the street${rows[0]!.exact ? "" : ", not at number " + number.trim()}.`);
        return done(rows);
      }
    }
    // "Hyde Park London": without the comma.
    const single = name.split(/\s+/);
    if (!where && single.length > 1) {
      for (let n = Math.min(3, single.length - 1); n >= 1; n--) {
        const w = this.where([single.slice(-n).join(" ")]);
        if (!w.spots.length) continue;
        rows = this.ranked(wordsIn(single.slice(0, -n).join(" ")), w, center);
        if (rows.length) return done(rows);
      }
    }
    // Without the words that say little: "Old Harbour Museum Building" is "Old Harbour Museum" there. What is left must
    // still say which one it is.
    if ((where?.spots.length || center) && words.length > 1) {
      const towns = new Set(where?.spots.flatMap((s) => wordsIn(s.label)) ?? []);
      const often = words.filter((w) => towns.has(w) || isCommon(w)).map((w) => ({ w, n: towns.has(w) ? Infinity : this.often(w) }));
      // The ones that aren't there at all first, then the most common ones.
      often.sort((a, b) => Number(b.n === 0) - Number(a.n === 0) || b.n - a.n);
      for (let drop = 1; drop <= often.length; drop++) {
        const left = words.filter((w) => !often.slice(0, drop).some((o) => o.w === w));
        if (left.every(isCommon) && left.length < 2) break;
        // (One that also has a word that was left out goes first: "Harbour Island" before "South Harbour" for "Harbour Island Market".)
        const kept = (r: Hit) => { const own = wordsIn(r.name); return words.filter((w) => !left.includes(w) && own.includes(w)).length; };
        rows = this.ranked(left, where, center).filter((r) => r.words <= words.length + 2 && (r.kind !== "street" || words.some(isRoad)))
          .map((r) => ({ ...r, score: r.score + 30 * kept(r) })).sort((a, b) => b.score - a.score);
        if (rows.length) return done(rows, "weak");
      }
    }
    // Somewhere else.
    if (where) {
      rows = this.ranked(words, null, where.spots[0] ?? center).filter((r) => r.exact && r.kind !== "street" && r.kind !== "path");
      if (rows.length) {
        return done(rows, "elsewhere");
      }
    }
    return { found: [], sure: "none", ...this.missing(where, center, notes) };
  }

  /** Why something may not be there. */
  private missing(where: Where | null, center: Spot | null, notes: string[]): Pick<Answer, "notes" | "outside"> {
    const s = where?.spots[0] ?? center;
    const there = `Streets, stations, parks and many buildings are in the data for ${this.area}, but not every shop, sight or address.`;
    if (s && this.detailed(s)) return { notes: [...notes, there] };
    if (!s && !where?.areas.length) return { notes: [...notes, `${there} Elsewhere it has only towns, large parks, lakes and rivers.`] };
    return { notes: [...notes, `Outside ${this.area} the data has only towns, large parks, lakes and rivers: no streets, buildings or sights.`], outside: true };
  }
  /** Whether the list has streets there. */
  private detailed(p: Point): boolean {
    return !!this.list && [-1, 0, 1].some((dy) => !!this.list!.query("SELECT 1 FROM place p JOIN kind k ON k.id = p.kind WHERE p.cell BETWEEN ? AND ? AND k.name = 'street' LIMIT 1")
      .get((rowOf(p.lat) + dy) * 10_000 + columnOf(p.lon) - 2, (rowOf(p.lat) + dy) * 10_000 + columnOf(p.lon) + 2));
  }
  private often(word: string): number {
    const db = this.list!;
    db.run("CREATE VIRTUAL TABLE IF NOT EXISTS temp.often USING fts5vocab('main', 'names', 'col')");
    return (db.query("SELECT doc FROM temp.often WHERE term = ? AND col = 'name'").get(word) as { doc: number } | null)?.doc ?? 0;
  }

  private show(r: Row): Found {
    const town = TOWNS.slice(0, 3).includes(r.kind), self = !r.tname || (town && kmBetween(r, { lat: r.tlat, lon: r.tlon }) < 6);
    const outside = !self && kmBetween(r, { lat: r.tlat, lon: r.tlon }) > reachOf(r) + 4;
    return { name: r.name, kind: sayKind(r.kind), where: [self || r.kind === "state" || r.kind === "country" ? "" : (outside ? "near " : "") + r.tname, r.kind === "state" || r.kind === "country" ? "" : regionOf(r), r.kind === "country" ? "" : r.country].filter(Boolean).filter((p, i, a) => p !== a[i - 1]).join(", "), lat: r.lat, lon: r.lon };
  }

  private townOnly(name: string, where: Where | null, notes: string[]): Answer {
    const hits = findTowns(name, 50).filter((t) => !where || (where.also && isIn(t, where.also)) || (where.areas.every((a) => isIn(t, a)) && (!where.spots.length || where.spots.some((s) => kmBetween(s, t) <= s.km + AROUND_KM))));
    const exact = hits.filter((t) => isCalled(t, wordsIn(name))), use = (exact.length ? exact : hits).slice(0, 4);
    if (!use.length) return { found: [], sure: "none", notes: [...notes, "This server only knows towns with about 5,000 people or more: no streets, buildings or sights."] };
    return { found: use.map((t) => ({ name: t.name, kind: t.people >= 100_000 ? "city" : "town", where: [t.region, t.country].filter(Boolean).filter((p, i, a) => p !== a[i - 1]).join(", "), lat: t.lat, lon: t.lon })), sure: !exact.length ? "weak" : use.length > 1 && use[1]!.people * 10 > use[0]!.people ? "several" : "one", notes };
  }

  // ---- By kind ----

  private kindNear(text: string, where: Where | null, center: Spot | null, notes: string[]): Answer | null {
    const db = this.list;
    if (!db) return null;
    // Of several towns of that name, the first one of which the streets are known.
    const at = where?.spots.find((s) => this.detailed(s)) ?? where?.spots[0] ?? center;
    const kinds = kindsOf(text, this.kinds);
    if (!kinds.length) return null;
    if (!at) return { found: [], sure: "none", kind: text, notes: ["This is a kind of place: say near what, as in \"library, Reykjavík\"."] };
    const ids = (db.query(`SELECT id FROM kind WHERE name IN (${kinds.map(() => "?").join(",")})`).all(...kinds) as Array<{ id: number }>).map((k) => k.id);
    let found: Array<Row & { km: number }> = [];
    for (const km of [3, 12, 40]) {
      const [rows, columns] = [Math.ceil(km / 5.5), Math.ceil(km / 5.5 / Math.max(0.05, Math.cos((at.lat * Math.PI) / 180)))];
      found = [];
      for (let y = rowOf(at.lat) - rows; y <= rowOf(at.lat) + rows; y++) {
        found.push(...(db.query(`${ROW} FROM place p JOIN kind k ON k.id = p.kind LEFT JOIN town t ON t.id = p.town WHERE p.cell BETWEEN ? AND ? AND p.kind IN (${ids.join(",")})`)
          .all(y * 10_000 + columnOf(at.lon) - columns, y * 10_000 + columnOf(at.lon) + columns) as Row[]).map((r) => ({ ...r, km: kmBetween(at, r) })).filter((r) => r.km <= km));
      }
      if (found.length >= 3) break;
    }
    found.sort((a, b) => a.km - b.km);
    if (where?.spots[0] && at !== where.spots[0]) notes.push(elsewhere(at as Spot, where.spots[0]));
    if (!found.length) return { found: [], sure: "none", kind: text, ...this.missing(where, center, notes) };
    return { found: found.slice(0, 5).map((r) => ({ ...this.show(r), km: r.km })), sure: "one", kind: text, notes: [...notes, `These are the nearest ones in the data${at.label ? ` to the middle of ${at.label}` : ""}. It doesn't have all of them.`] };
  }
}

const elsewhere = (at: Spot, larger: Spot) => `That is in ${at.full}, not in ${larger.full}. If the larger one was meant, this isn't it.`;
const isCalled = (t: Town, words: string[]) => splitName(t.name).some((n) => wordsIn(n).join() === words.join());

/** Its region, where that is certain: that of its town, if it's not far away. */
const regionOf = (r: Row) => (r.tname && kmBetween(r, { lat: r.tlat, lon: r.tlon }) < reachOf(r) + SURE_KM ? r.region : "");

/** Two entries that are the same thing: at the same place, or a town with its names in two languages. */
function sameThing(a: Row, b: Row): boolean {
  const km = kmBetween(a, b);
  return km < SAME_KM && a.name === b.name || (TOWNS.includes(a.kind) && TOWNS.includes(b.kind) && km < 6 && a.kind !== "neighbourhood" && b.kind !== "neighbourhood");
}

/** "51.51, -0.13", also in brackets. */
function pointIn(text: string): Point | null {
  const m = /^\s*[[(]?\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*[\])]?\s*$/.exec(text);
  const p = m && { lat: Number(m[1]), lon: Number(m[2]) };
  return p && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 ? p : null;
}
