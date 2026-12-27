// Makes places.sqlite, in which find_place looks (docs/maps.md): everything that has a name in the map files, once each, and the towns
// of the world. Run it after the files were made or renewed (web/scripts/web.sh places):
//
//   bun make-index.js FOLDER [FILE]     FOLDER has detail.pmtiles and/or world.pmtiles; FILE: else places.sqlite there
//
// The tiles hold a street in pieces, one or more for each tile. So first all pieces go into a file of their own (on the disk, not in
// memory: a country has millions), and then, name by name, those that belong together become one entry.

import { Database } from "bun:sqlite";
import { existsSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { TileFile } from "../maps/tile-file.ts";
import { cellOf, INDEX_FILE, INDEX_VERSION, reachOf, SURE_KM } from "./index-file.ts";
import { type Named, namesInTile } from "./names-in-tile.ts";
import { allTowns, kmBetween, splitName, type Town } from "./places.ts";
import { wordsIn } from "./words.ts";

/** What pieces of the same name become one entry. */
const enum Join {
  /** Streets: one for each town. */
  Town,
  /** Rivers, railways: what hangs together. */
  Touch,
  /** Points: what is close together. */
  Near,
  /** Towns and villages: the same, and they are looked at first, because everything else is said to be in one. */
  Settlement,
}
interface Piece { words: string; name: string; also: string; kind: string; lat: number; lon: number; km: number; weight: number; reach: number; people: number;
  /** 0 from detail.pmtiles, 1 from world.pmtiles, 2 from the list of towns. */
  from: number }

const LAYERS = new Set(["roads", "pois", "places", "water", "earth"]);
const TOWN_KINDS = new Set(["city", "town", "village"]);
/** Not a place to look for, only a border of one, or there a second time (water and paths have layers of their own). */
const NOT_PLACES = new Set(["water", "bay", "strait", "coastline", "path", "footway", "pedestrian", "railway", "platform", "land", "administrative", "political", "census", "traditional", "construction", "service", "grass", "scrub"]);

// ---- From the tiles ----

const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;

/** What of a line is inside the tile: the margin is in the next one too. */
function inside(x1: number, y1: number, x2: number, y2: number): [number, number, number, number] | null {
  let [a, b] = [0, 1];
  for (const [p, d] of [[x1, x2 - x1], [y1, y2 - y1]] as const) {
    if (d === 0) {
      if (p < 0 || p > 1) return null;
      continue;
    }
    const [s, t] = [(0 - p) / d, (1 - p) / d];
    a = Math.max(a, Math.min(s, t));
    b = Math.min(b, Math.max(s, t));
  }
  return a >= b ? null : [x1 + a * (x2 - x1), y1 + a * (y2 - y1), x1 + b * (x2 - x1), y1 + b * (y2 - y1)];
}

/** A point on the lines, about in the middle, and how long they are (in tiles). */
function onLines(segments: number[]): { x: number; y: number; length: number } | null {
  let [length, mx, my] = [0, 0, 0];
  for (let i = 0; i < segments.length; i += 4) {
    const [x1, y1, x2, y2] = segments.slice(i, i + 4) as [number, number, number, number], l = Math.hypot(x2 - x1, y2 - y1);
    length += l;
    mx += (l * (x1 + x2)) / 2;
    my += (l * (y1 + y2)) / 2;
  }
  if (!length) return null;
  [mx, my] = [mx / length, my / length];
  let best = { x: 0, y: 0, d: Infinity };
  for (let i = 0; i < segments.length; i += 4) {
    const [x1, y1, x2, y2] = segments.slice(i, i + 4) as [number, number, number, number], [dx, dy] = [x2 - x1, y2 - y1];
    const t = Math.max(0, Math.min(1, ((mx - x1) * dx + (my - y1) * dy) / (dx * dx + dy * dy || 1))), [x, y] = [x1 + t * dx, y1 + t * dy], d = Math.hypot(x - mx, y - my);
    if (d < best.d) best = { x, y, d };
  }
  return { x: best.x, y: best.y, length };
}

/** What it is, how much it matters among others of its name (0 to 100), and how its pieces belong together. Null: left out. */
function kindOf(n: Named): { kind: string; weight: number; join: Join; km?: number } | null {
  const kind = String(n.tags.kind ?? ""), detail = String(n.tags.kind_detail ?? ""), people = Number(n.tags.population) || 0;
  // From about 8 (seen from afar) to 16.
  const seen = Math.max(0, 16 - (Number(n.tags.min_zoom) || 16));
  switch (n.layer) {
    case "roads": {
      if (kind === "highway") return { kind: "highway", weight: 42, join: Join.Town };
      if (kind === "major_road") return { kind: "street", weight: { trunk: 42, primary: 42, secondary: 38, tertiary: 34 }[detail] ?? 34, join: Join.Town };
      if (kind === "minor_road" || detail === "living_street" || detail === "pedestrian") return { kind: "street", weight: detail === "service" ? 20 : 28, join: Join.Town };
      if (kind === "path") return detail === "pier" ? { kind: "pier", weight: 15, join: Join.Near } : { kind: "path", weight: 16, join: Join.Town };
      if (kind === "rail") return { kind: "railway", weight: 25, join: Join.Touch };
      return null;
    }
    case "places": {
      if (kind === "country") return { kind, weight: 100, join: Join.Near, km: 500 };
      if (kind === "region") return { kind: detail || kind, weight: 80, join: Join.Near, km: 200 };
      if (kind === "locality") return { kind: detail || "place", weight: people ? 40 + 7 * Math.log10(people) : ({ city: 65, town: 55, village: 45 }[detail] ?? 32), join: Join.Settlement };
      return { kind: "neighbourhood", weight: detail === "suburb" || detail === "borough" ? 46 : 40, join: Join.Near, km: 3 };
    }
    case "water": {
      const k = detail === "lake" ? "lake" : kind === "water" ? detail || "lake" : kind;
      return n.type === 2 ? { kind: k, weight: 30 + seen * 2, join: Join.Touch } : { kind: k, weight: 30 + seen * 3, join: Join.Near, km: 5 };
    }
    case "earth":
      return kind === "island" ? { kind, weight: 45, join: Join.Near, km: 5 } : null;
    case "pois":
      if (!kind || NOT_PLACES.has(kind)) return null;
      return { kind, weight: 30 + seen * 5, join: Join.Near, km: LARGE.has(kind) ? 5 : 0.4 };
  }
  return null;
}
/** Things so large that they can have their name in several places. */
const LARGE = new Set(["park", "national_park", "nature_reserve", "protected_area", "forest", "wood", "military", "aerodrome", "university", "golf_course", "bay", "beach", "strait"]);

/** Its names in other languages, each as one word ("eiffel_tower"): they are only found whole, or words of different ones would mix. */
function otherNames(tags: Named["tags"], words: string): string {
  const out = new Set<string>();
  for (const k in tags) {
    if (!/^(name:|name[23]$)/.test(k)) continue;
    const w = wordsIn(String(tags[k])).join("_");
    if (w && w !== words.replaceAll(" ", "_")) out.add(w);
  }
  return [...out].join(" ");
}

async function* pieces(file: TileFile, from: number): AsyncGenerator<Piece & { join: Join }> {
  const z = file.maxZoom;
  let done = 0;
  const start = performance.now();
  for await (const t of file.each(z)) {
    if (++done % 1_000_000 === 0) say(`${done / 1e6} million tiles, ${Math.round((performance.now() - start) / 1000)} s`);
    if (t.length < 60) continue; // only land, or only sea
    const lines = new Map<string, { n: Named; k: NonNullable<ReturnType<typeof kindOf>>; segments: number[] }>();
    const wide = 40_075 * Math.cos((latOf(t.y + 0.5, z) * Math.PI) / 180) / 2 ** z; // km
    const at = (x: number, y: number) => ({ lat: latOf(t.y + y, z), lon: lonOf(t.x + x, z) });
    const base = (n: Named, k: NonNullable<ReturnType<typeof kindOf>>) => {
      const name = String(n.tags.name).replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 150), words = wordsIn(name).join(" ");
      return { words, name, also: otherNames(n.tags, words), kind: k.kind, weight: k.weight, join: k.join, from, people: k.join === Join.Settlement ? Number(n.tags.population) || 0 : 0 };
    };
    for (const n of namesInTile(gunzipSync(await file.tile(t)), LAYERS)) {
      const k = kindOf(n);
      if (!k) continue;
      if (n.type === 2) {
        const id = `${k.join} ${k.join === Join.Town ? "" : k.kind} ${n.tags.name}`;
        const l = lines.get(id) ?? lines.set(id, { n, k, segments: [] }).get(id)!;
        if (k.weight > l.k.weight) l.k = k;
        for (const p of n.parts) for (let i = 2; i < p.length; i += 2) l.segments.push(...(inside(p[i - 2]!, p[i - 1]!, p[i]!, p[i + 1]!) ?? []));
        continue;
      }
      const [x, y] = n.parts[0] ?? [-1, -1];
      if (n.type !== 1 || !(x! >= 0 && x! < 1 && y! >= 0 && y! < 1)) continue;
      const b = base(n, k);
      if (b.words) yield { ...b, ...at(x!, y!), km: 0, reach: k.km ?? 8 };
    }
    for (const { n, k, segments } of lines.values()) {
      const p = onLines(segments);
      if (!p) continue;
      const b = base(n, k);
      // (A piece in the next tile but one still belongs to it: a street can miss one.)
      if (b.words) yield { ...b, ...at(p.x, p.y), km: p.length * wide, reach: k.join === Join.Near ? 1 : wide * (from ? 1.5 : 2.5) };
    }
  }
}

// ---- Which town something is in ----

type Node = Town & { id: number };
/** Towns by where they are, for millions of questions. */
export class TownMap {
  private readonly cells = new Map<number, Node[]>();
  readonly nodes: Node[] = [];

  add(t: Town): Node {
    const n = { ...t, id: this.nodes.length + 1 };
    this.nodes.push(n);
    const c = this.cell(Math.floor(t.lat), Math.floor(t.lon));
    this.cells.get(c)?.push(n) ?? this.cells.set(c, [n]);
    return n;
  }
  private cell(lat: number, lon: number) {
    return (lat + 90) * 360 + ((lon + 540) % 360);
  }
  /** The one that a point is in or nearest to, measured by how large they are: beside a large city there can be a town that is nearer. */
  at(lat: number, lon: number): Node | null {
    const [row, col] = [Math.floor(lat), Math.floor(lon)], perLon = Math.max(0.02, Math.cos((Math.min(89, Math.abs(lat) + 1) * Math.PI) / 180));
    let best: Node | null = null, least = Infinity;
    for (let r = 1; r <= 40; r++) {
      const wide = Math.min(180, Math.ceil(r / perLon));
      for (let y = row - r; y <= row + r; y++) {
        for (let x = col - wide; x <= col + wide; x++) {
          if (r > 1 && Math.abs(y - row) < r && Math.abs(x - col) <= Math.ceil((r - 1) / perLon)) continue; // seen in the round before
          for (const n of this.cells.get(this.cell(y, x)) ?? []) {
            const reach = reachOf(n), far = (kmBetween({ lat, lon }, n) - reach) / (reach + 3);
            if (far < least) [best, least] = [n, far];
          }
        }
      }
      if (least < (r * 111 - 18) / 21) return best; // no other one can be nearer
    }
    return best;
  }
}

// ---- Pieces that belong together ----

/** Groups of pieces of which each is within reach of another one of its group. */
export function groups<T extends { lat: number; lon: number; reach: number }>(all: T[]): T[][] {
  const parent = all.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const size = Math.max(...all.map((p) => p.reach)) / 111; // in degrees
  const cells = new Map<string, number[]>();
  const place = (p: T) => [Math.floor(p.lat / size), Math.floor((p.lon * Math.cos((Math.round(p.lat) * Math.PI) / 180)) / size)] as const;
  all.forEach((p, i) => {
    const [y, x] = place(p);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -2; dx <= 2; dx++) {
      for (const j of cells.get(`${y + dy} ${x + dx}`) ?? []) if (root(i) !== root(j) && kmBetween(p, all[j]!) <= Math.max(p.reach, all[j]!.reach)) parent[root(i)] = root(j);
    }
    const c = cells.get(`${y} ${x}`);
    if (c) c.push(i);
    else cells.set(`${y} ${x}`, [i]);
  });
  const out = new Map<number, T[]>();
  all.forEach((p, i) => (out.get(root(i)) ?? out.set(root(i), []).get(root(i))!).push(p));
  return [...out.values()];
}

/** One entry of a group: the one in the middle for lines, the one that matters most for points. */
function one(group: Piece[], line: boolean): Piece {
  const top = group.reduce((a, b) => (b.weight > a.weight || (b.weight === a.weight && b.km > a.km) ? b : a));
  const also = group.reduce((a, b) => (b.also.length > a.length ? b.also : a), "");
  const km = group.reduce((s, p) => s + p.km, 0);
  let at = group.reduce((a, b) => (b.from < a.from || (b.from === a.from && b.weight > a.weight) ? b : a)); // the most exact one
  if (line && group.length > 1) {
    const [lat, lon] = [group.reduce((s, p) => s + p.lat * p.km, 0) / km, group.reduce((s, p) => s + p.lon * p.km, 0) / km];
    at = group.reduce((a, b) => (kmBetween(b, { lat, lon }) < kmBetween(a, { lat, lon }) ? b : a));
  }
  return { ...top, also, km, lat: at.lat, lon: at.lon, people: Math.max(...group.map((p) => p.people)) };
}

// ---- All of it ----

const say = (text: string) => console.log(`places: ${text}`);

export async function makeIndex(folder: string, out = join(folder, INDEX_FILE), towns: readonly Town[] = allTowns()): Promise<Record<string, number>> {
  const names = ["detail", "world"] as const;
  const files = names.filter((n) => existsSync(join(folder, `${n}.pmtiles`)));
  if (!files.length) throw new Error(`no map files in ${folder}`);
  const [rawPath, part] = [`${out}.pieces`, `${out}.part`];
  const clean = () => [rawPath, `${rawPath}-journal`, part, `${part}-journal`].forEach((f) => rmSync(f, { force: true }));
  clean();
  const raw = new Database(rawPath), db = new Database(part);
  try {
    for (const d of [raw, db]) for (const p of ["journal_mode = OFF", "synchronous = OFF", "cache_size = -64000"]) d.run(`PRAGMA ${p}`);
    raw.run("CREATE TABLE piece (part INT, words TEXT, name TEXT, also TEXT, kind TEXT, lat REAL, lon REAL, km REAL, weight REAL, reach REAL, people INT, source INT)");
    const put = raw.prepare("INSERT INTO piece VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
    const keep = (p: Piece & { join: Join }) => put.run(p.join, p.words, p.name, p.also, p.kind, p.lat, p.lon, p.km, p.weight, p.reach, p.people, p.from);
    raw.run("BEGIN");
    for (const t of towns) {
      for (const [i, name] of splitName(t.name).entries()) {
        const words = wordsIn(name).join(" ");
        if (words) keep({ words, name: i ? name : t.name, also: "", kind: t.people >= 100_000 ? "city" : "town", from: 2, lat: t.lat, lon: t.lon, km: 0, weight: 40 + 7 * Math.log10(Math.max(100, t.people)), reach: 8, people: t.people, join: Join.Settlement });
      }
    }
    const counts: Record<string, number> = {};
    for (const n of files) {
      const file = new TileFile(join(folder, `${n}.pmtiles`));
      let count = 0;
      say(`reading ${n}.pmtiles`);
      for await (const p of pieces(file, n === "world" ? 1 : 0)) {
        keep(p);
        count++;
      }
      file.close();
      counts[`${n} pieces`] = count;
    }
    raw.run("COMMIT");
    say("putting the pieces together");
    raw.run("CREATE INDEX by_words ON piece (part DESC, words)");

    db.run(`CREATE TABLE town (id INTEGER PRIMARY KEY, name TEXT, region TEXT, country TEXT, lat REAL, lon REAL, people INT);
      CREATE TABLE kind (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE place (id INTEGER PRIMARY KEY, name TEXT, kind INT, lat INT, lon INT, town INT, weight INT, words INT, cell INT);
      CREATE VIRTUAL TABLE names USING fts5 (name, also, content='', columnsize=0, detail=column, tokenize='unicode61 remove_diacritics 0 tokenchars ''&_''');
      BEGIN`);
    const map = new TownMap();
    for (const t of towns) map.add(t);
    const [kinds, areas] = [new Map<string, number>(), new Map<string, number>()];
    const addPlace = db.prepare("INSERT INTO place VALUES (?,?,?,?,?,?,?,?,?)"), addName = db.prepare("INSERT INTO names (rowid, name, also) VALUES (?,?,?)");
    let id = 0;
    const write = (p: Piece, town: Node | null) => {
      if (!kinds.has(p.kind)) kinds.set(p.kind, kinds.size + 1);
      addPlace.run(++id, p.name, kinds.get(p.kind)!, Math.round(p.lat * 1e5), Math.round(p.lon * 1e5), town?.id ?? null, Math.round(Math.min(100, p.weight)), p.words.split(" ").length, cellOf(p.lat, p.lon));
      addName.run(id, p.words, p.also);
    };
    const finish = (join: Join, all: Piece[]) => {
      if (join === Join.Town) {
        const by = new Map<Node | null, Piece[]>();
        for (const p of all) {
          const t = map.at(p.lat, p.lon);
          (by.get(t) ?? by.set(t, []).get(t)!).push(p);
        }
        for (const [town, group] of by) {
          const p = one(group, true);
          // Where many live a street is meant more often, and a long one too.
          p.weight += Math.min(10, 3 * Math.log2(1 + p.km)) + Math.min(10, 1.5 * Math.log10(1 + (town?.people ?? 0)));
          if (town && !p.kind.startsWith("path")) areas.set(`${town.region}\t${town.country}`, (areas.get(`${town.region}\t${town.country}`) ?? 0) + 1);
          write(p, town);
        }
        return;
      }
      const same = join === Join.Settlement ? [all] : [...Map.groupBy(all, (p) => p.kind).values()];
      for (const k of same) for (const g of groups(k)) {
        const p = one(g, join === Join.Touch);
        let town = map.at(p.lat, p.lon);
        // One of the detailed area that isn't on the list of towns: from now on things can be in it. (Those of the whole world would only
        // be there with their names in their own languages.)
        if (join === Join.Settlement && TOWN_KINDS.has(p.kind) && g.some((x) => x.from === 0) && !g.some((x) => x.from === 2)) {
          // (Far from the towns that are known by their region, the nearest one can be in another one.)
          const sure = !!town?.region && kmBetween(town, p) < reachOf(town) + SURE_KM;
          town = map.add({ name: p.name, region: sure ? town!.region : "", country: town?.country ?? "", lat: p.lat, lon: p.lon, people: p.people || (p.kind === "village" ? 300 : 3000) });
        }
        if (join === Join.Touch) p.weight += Math.min(15, 2 * Math.log2(1 + p.km));
        write(p, town);
      }
    };
    let now: { join: Join; words: string; all: Piece[] } | null = null;
    for (const r of raw.query(`SELECT *, source AS "from" FROM piece ORDER BY part DESC, words`).iterate() as Iterable<Piece & { part: Join }>) {
      if (now && (now.join !== r.part || now.words !== r.words)) {
        finish(now.join, now.all);
        now = null;
      }
      now ??= { join: r.part, words: r.words, all: [] };
      now.all.push(r);
    }
    if (now) finish(now.join, now.all);
    for (const n of map.nodes) db.run("INSERT INTO town VALUES (?,?,?,?,?,?,?)", [n.id, n.name, n.region, n.country, n.lat, n.lon, n.people]);
    for (const [name, k] of kinds) db.run("INSERT INTO kind VALUES (?,?)", [k, name]);
    db.run("COMMIT");
    db.run("INSERT INTO names (names) VALUES ('optimize')");
    db.run("CREATE INDEX place_cell ON place (cell, kind)");
    db.run("CREATE TABLE about (what TEXT PRIMARY KEY, value TEXT)");
    db.run("INSERT INTO about VALUES ('area', ?)", [areaOf(areas)]);
    db.run("ANALYZE");
    db.run(`PRAGMA user_version = ${INDEX_VERSION}`);
    db.close();
    raw.close();
    renameSync(part, out);
    return { ...counts, places: id, towns: map.nodes.length, bytes: statSync(out).size };
  } finally {
    clean();
  }
}

/** Where the streets are, for people: the countries, or the regions of one that isn't there as a whole. */
function areaOf(areas: Map<string, number>): string {
  const all = [...areas].map(([k, n]) => ({ region: k.split("\t")[0]!, country: k.split("\t")[1]!, n }));
  const total = all.reduce((s, a) => s + a.n, 0), most = (by: (a: (typeof all)[number]) => string) => {
    const m = new Map<string, number>();
    for (const a of all) if (by(a)) m.set(by(a), (m.get(by(a)) ?? 0) + a.n);
    return [...m].filter(([, n]) => n > total * 0.05).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  };
  const regions = most((a) => a.region && `${a.region}, ${a.country}`), countries = most((a) => a.country);
  return (countries.length === 1 && regions.length === 1 ? regions : countries).slice(0, 5).join("; ");
}

if (import.meta.main) {
  const [folder, out] = process.argv.slice(2);
  if (!folder) throw new Error("usage: bun make-index.js FOLDER [FILE]");
  const start = performance.now();
  const c = await makeIndex(resolve(folder), out ? join(resolve(dirname(out)), out.split("/").pop()!) : undefined);
  say(`${Object.entries(c).map(([k, v]) => `${k} ${v.toLocaleString("en-US")}`).join(", ")}; ${Math.round((performance.now() - start) / 1000)} s, ${Math.round(process.resourceUsage().maxRSS / 1024)} MB of memory at most`);
}
