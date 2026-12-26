// Tiles from our own server (server/src/maps/routes.ts), and what is known about them: a place without streets in the files is asked
// for once, not tile by tile.

import { call } from "@/lib/api";

export interface MapSet {
  id: string;
  /** The deepest zoom that a place can have, and the one that every place has. */
  zoom: number;
  world: number;
}

let asked: Promise<MapSet | null> | null = null;
/** What this server has to draw maps from; null: nothing. Asked once. */
export function mapSet(): Promise<MapSet | null> {
  asked ??= call<{ map: MapSet | null }>("GET", "/api/maps").then((r) => r.map);
  asked.catch(() => (asked = null));
  return asked;
}

/** Kept for moving back and forth, and for a map that comes into sight again. */
const KEEP = 32_000_000;
/** ms until it's tried again when the server can't be reached or is asked too much. */
const AGAIN = [700, 3000];

export class Tiles {
  private kept = new Map<string, ArrayBuffer>();
  private size = 0;
  /** Tiles that aren't there → the zoom of the closest one that holds their place. */
  private holes = new Map<string, number>();

  constructor(readonly set: MapSet, private readonly load: typeof fetch = (...a) => fetch(...a), private readonly again = AGAIN) {}

  /** The tile, a copy that can be given away. A number: it isn't there, and this is the closest zoom at which its place is (-1: none). */
  async get(z: number, x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer | number> {
    // What is missing has nothing below it either.
    for (let up = z; up >= 0; up--) {
      const at = this.holes.get(`${up}/${x >> (z - up)}/${y >> (z - up)}`);
      if (at !== undefined) return at;
    }
    const key = `${z}/${x}/${y}`;
    const have = this.kept.get(key);
    if (have) {
      this.kept.delete(key);
      this.kept.set(key, have);
      return have.slice(0);
    }
    for (let i = 0; ; i++) {
      let r: Response | null = null;
      try {
        r = await this.load(`/api/maps/${this.set.id}/${key}`, { signal });
        if (r.status === 204) {
          const at = Number(r.headers.get("X-Map-Zoom") ?? -1);
          const top = Math.min(z, at + 1);
          this.holes.set(`${top}/${x >> (z - top)}/${y >> (z - top)}`, at);
          return at;
        }
        if (r.ok) {
          const b = await r.arrayBuffer();
          this.keep(key, b);
          return b.slice(0);
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
      if (i >= this.again.length || (r && r.status !== 429 && r.status < 500)) throw new Error("a tile of the map couldn't be loaded");
      await new Promise((ok) => setTimeout(ok, this.again[i]));
      signal?.throwIfAborted();
    }
  }

  private keep(key: string, b: ArrayBuffer) {
    this.kept.set(key, b);
    this.size += b.byteLength;
    for (const [k, v] of this.kept) {
      if (this.size <= KEEP) break;
      this.kept.delete(k);
      this.size -= v.byteLength;
    }
  }
}
