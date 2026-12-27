// Reads single map tiles out of a PMTiles file (version 3: github.com/protomaps/PMTiles, spec/v3), which holds all of them behind one
// another with a list of where each one is. Only the parts that are needed are read; the file can be many GB large. The
// tiles are handed on as they are, packed with gzip.

import { closeSync, fstatSync, openSync, read, readSync, type Stats } from "node:fs";
import { gunzipSync } from "node:zlib";

const HEADER = 127;
/** The most that is believed of a file: larger means that it's damaged. */
const MOST = { list: 8_000_000, unpacked: 64_000_000, tile: 8_000_000, zoom: 20 };
/** Lists that stay in memory, of the ones that are behind the first: a few hundred kB each at most. */
const LISTS = 48;

/** Where tiles are: the one with number `id` and the `run - 1` after it have the same content. run 0: there is another list. */
interface List { ids: Float64Array; runs: Float64Array; lengths: Float64Array; offsets: Float64Array }

/** The number a tile has in the file: zoom by zoom, along a Hilbert curve. */
export function tileId(z: number, x: number, y: number): number {
  let id = (4 ** z - 1) / 3;
  for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
    const right = x & s ? 1 : 0, down = y & s ? 1 : 0;
    id += s * s * ((3 * right) ^ down);
    x &= s - 1;
    y &= s - 1;
    if (!down) {
      if (right) [x, y] = [s - 1 - x, s - 1 - y];
      [x, y] = [y, x];
    }
  }
  return id;
}

/** The other way round: which tile of zoom `z` has this number. */
export function tileAt(z: number, id: number): { x: number; y: number } {
  let rest = id - (4 ** z - 1) / 3;
  let [x, y] = [0, 0];
  for (let s = 1; s < 2 ** z; s *= 2) {
    const four = rest % 4;
    rest = (rest - four) / 4;
    const right = four > 1 ? 1 : 0, down = four === 1 || four === 2 ? 1 : 0;
    if (!down) {
      if (right) [x, y] = [s - 1 - x, s - 1 - y];
      [x, y] = [y, x];
    }
    x += s * right;
    y += s * down;
  }
  return { x, y };
}

export function readList(b: Uint8Array): List {
  let at = 0;
  const number = () => {
    let n = 0;
    for (let f = 1; ; f *= 128) {
      if (at >= b.length || f > 2 ** 56) throw new Error("a list is damaged");
      const c = b[at++]!;
      n += (c & 127) * f;
      if (c < 128) return n;
    }
  };
  const n = number();
  if (n > b.length) throw new Error("a list is damaged");
  const [ids, runs, lengths, offsets] = [0, 0, 0, 0].map(() => new Float64Array(n)) as [Float64Array, Float64Array, Float64Array, Float64Array];
  for (let i = 0, id = 0; i < n; i++) ids[i] = id += number();
  for (let i = 0; i < n; i++) runs[i] = number();
  for (let i = 0; i < n; i++) lengths[i] = number();
  for (let i = 0; i < n; i++) {
    const v = number();
    offsets[i] = v ? v - 1 : i ? offsets[i - 1]! + lengths[i - 1]! : 0;
  }
  return { ids, runs, lengths, offsets };
}

export class TileFile {
  readonly minZoom: number;
  readonly maxZoom: number;
  /** Another file under the same name has another one. */
  readonly mark: string;
  private readonly fd: number;
  private readonly first: List;
  private readonly lists = new Map<number, Promise<List>>();
  private readonly leaves: { at: number; length: number };
  private readonly tiles: { at: number; length: number };

  /** Throws when it isn't there or isn't what it should be. */
  constructor(path: string) {
    this.fd = openSync(path, "r");
    try {
      const stat = fstatSync(this.fd);
      this.mark = markOf(stat);
      const h = Buffer.alloc(HEADER);
      readSync(this.fd, h, 0, HEADER, 0);
      if (h.toString("latin1", 0, 7) !== "PMTiles" || h[7] !== 3) throw new Error("not a PMTiles file of version 3");
      if (h[97] !== 2 || h[98] !== 2 || h[99] !== 1) throw new Error("not vector tiles packed with gzip");
      const part = (o: number) => {
        const [at, length] = [Number(h.readBigUInt64LE(o)), Number(h.readBigUInt64LE(o + 8))];
        if (at + length > stat.size) throw new Error("the file isn't whole");
        return { at, length };
      };
      const root = part(8);
      this.leaves = part(40);
      this.tiles = part(56);
      [this.minZoom, this.maxZoom] = [h[100]!, h[101]!];
      if (this.maxZoom > MOST.zoom || root.length > MOST.list) throw new Error("the file is damaged");
      const packed = Buffer.alloc(root.length);
      readSync(this.fd, packed, 0, root.length, root.at);
      this.first = readList(gunzipSync(packed, { maxOutputLength: MOST.unpacked }));
    } catch (err) {
      closeSync(this.fd);
      throw err;
    }
  }

  close() {
    closeSync(this.fd);
  }

  /** Where a tile is; null when the file doesn't have it. */
  async find(z: number, x: number, y: number): Promise<{ at: number; length: number } | null> {
    if (z < this.minZoom || z > this.maxZoom) return null;
    const id = tileId(z, x, y);
    let list = this.first;
    for (let depth = 0; depth < 4; depth++) {
      let [lo, hi] = [0, list.ids.length - 1];
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (list.ids[mid]! <= id) lo = mid + 1;
        else hi = mid - 1;
      }
      if (hi < 0) return null;
      const [run, at, length] = [list.runs[hi]!, list.offsets[hi]!, list.lengths[hi]!];
      if (run > 0) return id - list.ids[hi]! < run ? { at: this.tiles.at + at, length } : null;
      list = await this.behind(at, length);
    }
    return null;
  }

  /** All tiles of a zoom, in the file's order. One that is there several times (sea, forest) comes only once. */
  async *each(z: number): AsyncGenerator<{ x: number; y: number; at: number; length: number }> {
    const [from, to] = [tileId(z, 0, 0), tileId(z + 1, 0, 0)];
    let newest = -1;
    const walk = async function* (this: TileFile, list: List): AsyncGenerator<{ x: number; y: number; at: number; length: number }> {
      for (let i = 0; i < list.ids.length; i++) {
        const id = list.ids[i]!;
        if (id >= to) return;
        if (list.runs[i] === 0) {
          if ((list.ids[i + 1] ?? Infinity) > from) yield* walk.call(this, await this.behind(list.offsets[i]!, list.lengths[i]!));
        } else if (id >= from && list.offsets[i]! > newest) {
          newest = list.offsets[i]!;
          yield { ...tileAt(z, id), at: this.tiles.at + newest, length: list.lengths[i]! };
        }
      }
    };
    yield* walk.call(this, this.first);
  }

  async tile(place: { at: number; length: number }): Promise<Buffer> {
    if (place.length > MOST.tile || place.at + place.length > this.tiles.at + this.tiles.length) throw new Error("the file is damaged");
    return this.bytes(place.at, place.length);
  }

  private behind(at: number, length: number): Promise<List> {
    let l = this.lists.get(at);
    this.lists.delete(at); // to the end: the one used longest ago goes first
    if (!l) {
      if (length > MOST.list || at + length > this.leaves.length) throw new Error("the file is damaged");
      l = this.bytes(this.leaves.at + at, length).then((b) => readList(gunzipSync(b, { maxOutputLength: MOST.unpacked })));
      l.catch(() => this.lists.delete(at));
    }
    this.lists.set(at, l);
    if (this.lists.size > LISTS) this.lists.delete(this.lists.keys().next().value!);
    return l;
  }

  private bytes(at: number, length: number): Promise<Buffer> {
    const b = Buffer.alloc(length);
    return new Promise((ok, no) => read(this.fd, b, 0, length, at, (err, n) => (err ? no(err) : n < length ? no(new Error("the file isn't whole")) : ok(b))));
  }
}

export const markOf = (s: Stats) => `${s.ino}-${s.size}-${Math.round(s.mtimeMs)}`;
