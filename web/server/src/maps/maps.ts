// The map files of this server (docs/maps.md): world.pmtiles, the whole world with less detail, and detail.pmtiles, an area with
// its streets. Either can be missing. Both are looked at again now and then, so new ones take their place without a restart.

import { statSync } from "node:fs";
import { join } from "node:path";
import { PlaceFinder } from "../places/find.ts";
import { markOf, TileFile } from "./tile-file.ts";

const FILES = ["detail.pmtiles", "world.pmtiles"] as const;
const LOOK_MS = 30_000;
/** A replaced file stays open for the reads that are on their way. */
const CLOSE_MS = 60_000;

export interface MapSet {
  /** Goes into the tiles' addresses: with other files they are others. */
  id: string;
  /** The deepest zoom that a place can have. */
  zoom: number;
  /** The deepest one that every place has. */
  world: number;
}

export class Maps {
  private files: Array<TileFile | null> = [null, null];
  private seen: string[] = ["", ""];
  private at = -Infinity;
  private set: MapSet | null = null;

  /** Finds places by name, from the list beside the files, or only towns. */
  readonly places: PlaceFinder;

  constructor(private readonly folder: string, private readonly clock: () => number = () => performance.now()) {
    this.places = new PlaceFinder(folder, clock);
  }

  /** What there is to draw from; null: nothing. */
  get now(): MapSet | null {
    if (this.clock() - this.at < LOOK_MS) return this.set;
    this.at = this.clock();
    FILES.forEach((name, i) => {
      const path = join(this.folder, name);
      const s = statSync(path, { throwIfNoEntry: false });
      const mark = s ? markOf(s) : "";
      if (mark === this.seen[i]) return;
      this.seen[i] = mark;
      const old = this.files[i];
      if (old) setTimeout(() => old.close(), CLOSE_MS).unref();
      this.files[i] = null;
      if (!s) return;
      try {
        this.files[i] = new TileFile(path);
      } catch (err) {
        console.warn(`maps: ${name} can't be used: ${(err as Error).message}`);
      }
    });
    const there = this.files.filter((f) => f !== null);
    this.set = there.length
      ? { id: Bun.hash(there.map((f) => f.mark).join()).toString(36), zoom: Math.max(...there.map((f) => f.maxZoom)), world: this.files[1]?.maxZoom ?? 0 }
      : null;
    return this.set;
  }

  /** A tile, packed with gzip. A number: it isn't there, and this is the zoom of the closest one that holds its place (-1: none). */
  async tile(z: number, x: number, y: number): Promise<Buffer | number> {
    void this.now;
    const files = this.files.filter((f) => f !== null);
    for (let up = z; up >= 0; up--) {
      for (const f of files) {
        const place = await f.find(up, x >> (z - up), y >> (z - up));
        if (place) return up === z ? f.tile(place) : up;
      }
    }
    return -1;
  }
}
