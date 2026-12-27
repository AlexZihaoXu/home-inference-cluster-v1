// What has a name in a map tile (Mapbox Vector Tile, version 2, with the layers of Protomaps), and where it is in the tile.
// Only for making the list of places (make-index.ts): the page reads tiles itself.

export interface Named {
  layer: string;
  tags: Record<string, string | number>;
  /** 1 a point, 2 a line, 3 an area. */
  type: number;
  /** x, y, x, y, … of each line, or of the points, from 0 to 1 across the tile. Beyond that is the margin, which the next tile has too. */
  parts: number[][];
}

const decoder = new TextDecoder();
const latin = (b: Uint8Array, from: number, to: number) => {
  // Most keys and values are short and plain: this is several times as quick as a TextDecoder.
  let s = "";
  for (let i = from; i < to; i++) {
    if (b[i]! > 127) return decoder.decode(b.subarray(from, to));
    s += String.fromCharCode(b[i]!);
  }
  return s;
};

/** Goes through the fields of a message. */
class Reader {
  at: number;
  field = 0;
  /** The number, or for a part with a length where it ends. */
  value = 0;
  constructor(readonly b: Uint8Array, from: number, readonly end: number) {
    this.at = from;
  }
  number(): number {
    let n = 0;
    for (let f = 1; ; f *= 128) {
      if (this.at >= this.end) throw new Error("a tile is damaged");
      const c = this.b[this.at++]!;
      n += (c & 127) * f;
      if (c < 128) return n;
    }
  }
  /** The next field; false at the end. A part with a length must be read or skipped (`at = value`). */
  next(): number | false {
    if (this.at >= this.end) return false;
    const k = this.number(), wire = k & 7;
    this.field = Math.floor(k / 8);
    if (wire === 0) this.value = this.number();
    else if (wire === 2) {
      const n = this.number();
      this.value = this.at + n;
      if (this.value > this.end) throw new Error("a tile is damaged");
    } else if (wire === 1 || wire === 5) this.at += wire === 1 ? 8 : 4;
    else throw new Error("a tile is damaged");
    return wire;
  }
}

function valueAt(b: Uint8Array, from: number, to: number): string | number {
  const r = new Reader(b, from, to);
  let out: string | number = "";
  for (let w = r.next(); w !== false; w = r.next()) {
    if (w === 2) {
      out = r.field === 1 ? latin(b, r.at, r.value) : "";
      r.at = r.value;
    } else if (w === 0) out = r.field === 6 ? (r.value % 2 ? -(r.value + 1) / 2 : r.value / 2) : r.value;
  }
  return out;
}

function shape(b: Uint8Array, from: number, to: number, extent: number): number[][] {
  const r = new Reader(b, from, to);
  const parts: number[][] = [];
  let [x, y] = [0, 0], part: number[] = [];
  while (r.at < to) {
    const c = r.number(), op = c & 7;
    if (op === 7) continue;
    for (let n = c >> 3; n > 0; n--) {
      const dx = r.number(), dy = r.number();
      x += dx % 2 ? -(dx + 1) / 2 : dx / 2;
      y += dy % 2 ? -(dy + 1) / 2 : dy / 2;
      if (op === 1) parts.push((part = []));
      part.push(x / extent, y / extent);
    }
  }
  return parts;
}

/** `layers`: only these. */
export function namesInTile(b: Uint8Array, layers: ReadonlySet<string>): Named[] {
  const out: Named[] = [];
  const tile = new Reader(b, 0, b.length);
  for (let w = tile.next(); w !== false; w = tile.next()) {
    if (w !== 2) continue;
    const end = tile.value;
    if (tile.field === 3) layer(tile.at, end);
    tile.at = end;
  }
  return out;

  function layer(from: number, to: number) {
    const keys: string[] = [], values: Array<[number, number]> = [], features: Array<[number, number]> = [];
    let [name, extent] = ["", 4096];
    const l = new Reader(b, from, to);
    for (let w = l.next(); w !== false; w = l.next()) {
      if (w === 0 && l.field === 5) extent = l.value;
      if (w !== 2) continue;
      if (l.field === 1 && !layers.has((name = latin(b, l.at, l.value)))) return;
      if (l.field === 2) features.push([l.at, l.value]);
      if (l.field === 3) keys.push(latin(b, l.at, l.value));
      if (l.field === 4) values.push([l.at, l.value]);
      l.at = l.value;
    }
    const named = keys.indexOf("name");
    if (named < 0) return;
    const read: Array<string | number | undefined> = [];
    for (const [a, z] of features) {
      const f = new Reader(b, a, z);
      const tags: number[] = [];
      let type = 0, has = false, lines: [number, number] | null = null;
      for (let w = f.next(); w !== false; w = f.next()) {
        if (w === 0 && f.field === 3) type = f.value;
        if (w !== 2) continue;
        const stop = f.value;
        if (f.field === 2) {
          while (f.at < stop) {
            const k = f.number();
            tags.push(k, f.number());
            if (k === named) has = true;
          }
        } else if (f.field === 4) lines = [f.at, stop];
        f.at = stop;
      }
      if (!has || !lines) continue;
      const all: Record<string, string | number> = {};
      for (let i = 0; i < tags.length; i += 2) {
        const v = tags[i + 1]!, k = keys[tags[i]!], where = values[v];
        if (k !== undefined && where) all[k] = read[v] ??= valueAt(b, ...where);
      }
      out.push({ layer: name, tags: all, type, parts: shape(b, ...lines, extent) });
    }
  }
}
