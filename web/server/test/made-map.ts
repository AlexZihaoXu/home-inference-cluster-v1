// Small made-up map files (PMTiles, version 3) for the tests: a square of land in water, a road and a town in each tile.

import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tileId } from "../src/maps/tile-file.ts";

const varint = (n: number): number[] => {
  const out: number[] = [];
  for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128);
  return [...out, n];
};
const bytes = (field: number, b: number[]) => [...varint(field * 8 + 2), ...varint(b.length), ...b];
const text = (s: string) => [...new TextEncoder().encode(s)];
const zigzag = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);

/** One layer of a vector tile with one shape. `type`: 1 a point, 2 a line, 3 an area. */
function layer(name: string, type: 1 | 2 | 3, points: Array<[number, number]>, tags: Record<string, string | number>): number[] {
  let [x, y] = [0, 0];
  const step = ([a, b]: [number, number]) => {
    const out = [...varint(zigzag(a - x)), ...varint(zigzag(b - y))];
    [x, y] = [a, b];
    return out;
  };
  const shape = [9, ...step(points[0]!), ...(type > 1 ? [...varint((points.length - 1) * 8 + 2), ...points.slice(1).flatMap(step)] : []), ...(type === 3 ? [15] : [])];
  const names = Object.keys(tags);
  const feature = [...bytes(2, names.flatMap((_, i) => [i, i])), ...varint(24), type, ...bytes(4, shape)];
  return bytes(3, [...varint(120), 2, ...bytes(1, text(name)), ...bytes(2, feature), ...names.flatMap((k) => bytes(3, text(k))), ...names.flatMap((k) => bytes(4, typeof tags[k] === "number" ? [...varint(40), ...varint(tags[k])] : bytes(1, text(tags[k]!)))), ...varint(40), ...varint(4096)]);
}

export const madeTile = (name: string): Uint8Array => Uint8Array.from([
  ...layer("earth", 3, [[400, 400], [3700, 400], [3700, 3700], [400, 3700]], { kind: "earth" }),
  ...layer("roads", 2, [[400, 2000], [3700, 2000]], { kind: "major_road" }),
  ...layer("places", 1, [[2048, 2048]], { kind: "locality", name }),
]);

/** A tile with these things: `at` from 0 to 1 across it, one place for a point, several for a line. */
export const tileOf = (things: Array<{ layer: string; at: Array<[number, number]>; tags: Record<string, string | number> }>): Uint8Array =>
  Uint8Array.from(things.flatMap((t) => layer(t.layer, t.at.length > 1 ? 2 : 1, t.at.map(([x, y]) => [Math.round(x * 4096), Math.round(y * 4096)]), t.tags)));

/** Its lists: all in the first one, or `leaf` in each of others behind it. */
export function madeMap(path: string, tiles: Array<{ z: number; x: number; y: number; name: string; tile?: Uint8Array }>, { min = 0, max, leaf = 0 }: { min?: number; max: number; leaf?: number }): void {
  const data: Buffer[] = [];
  let at = 0;
  const all = tiles.map((t) => ({ id: tileId(t.z, t.x, t.y), b: gzipSync(t.tile ?? madeTile(t.name)) })).sort((a, b) => a.id - b.id)
    .map(({ id, b }) => {
      data.push(b);
      return { id, run: 1, length: b.length, at: (at += b.length) - b.length };
    });
  const list = (es: typeof all) => {
    return gzipSync(Uint8Array.from([...varint(es.length), ...es.flatMap((e, i) => varint(e.id - (es[i - 1]?.id ?? 0))), ...es.flatMap((e) => varint(e.run)), ...es.flatMap((e) => varint(e.length)), ...es.flatMap((e) => varint(e.at + 1))]));
  };
  const leaves: Buffer[] = [];
  let root = all;
  if (leaf) {
    root = [];
    for (let i = 0, to = 0; i < all.length; i += leaf) {
      const b = list(all.slice(i, i + leaf));
      root.push({ id: all[i]!.id, run: 0, length: b.length, at: to });
      leaves.push(b);
      to += b.length;
    }
  }
  const head = Buffer.alloc(127);
  head.write("PMTiles", "latin1");
  head[7] = 3;
  const parts = [list(root), gzipSync("{}"), Buffer.concat(leaves), Buffer.concat(data)];
  let from = 127;
  parts.forEach((p, i) => {
    head.writeBigUInt64LE(BigInt(from), 8 + i * 16);
    head.writeBigUInt64LE(BigInt(p.length), 16 + i * 16);
    from += p.length;
  });
  [head[96], head[97], head[98], head[99], head[100], head[101]] = [1, 2, 2, 1, min, max];
  writeFileSync(path, Buffer.concat([head, ...parts]));
}
