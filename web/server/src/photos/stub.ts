// Pictures without the internet, for the mock setup and tests: a canned search and small drawn PNGs. A query with
// "nothing" finds nothing, with "broken" only pictures that don't load, with "slow" takes a while.

import { deflateSync } from "node:zlib";
import type { PictureFetch } from "./photos.ts";
import type { FoundImage, ImageSearch } from "./search.ts";

const SIZES = [[900, 600], [600, 900], [800, 800], [1280, 720], [1000, 750], [640, 960]] as const;
const TITLES = ["", " on a clear day, seen from the south side of the old harbour", ", close up", " | Placeholder Encyclopedia", " (2024)", ": everything you need to know"];
const HOSTS = ["en.wikipedia.org", "www.britannica.com", "www.nationalgeographic.com", "example.org", "commons.wikimedia.org", "www.example.com"];

export class StubImageSearch implements ImageSearch {
  constructor(private readonly delayMs = 0) {}
  async search(query: string): Promise<FoundImage[]> {
    if (this.delayMs) await Bun.sleep(this.delayMs * (query.includes("slow") ? 6 : 1));
    if (query.includes("nothing")) return [];
    const kind = query.includes("broken") ? "broken" : "ok";
    return SIZES.map(([w, h], i) => ({
      url: `https://www.example.org/${kind}/${encodeURIComponent(query)}/${i}/${w}x${h}.png`,
      title: `${query[0]!.toUpperCase()}${query.slice(1)}${TITLES[i]}`,
      page: `https://${HOSTS[i]}/${encodeURIComponent(query)}`,
    }));
  }
}

export const stubPicture: PictureFetch = async (url) => {
  const m = /\/ok\/.*\/(\d+)\/(\d+)x(\d+)\.png$/.exec(url);
  if (!m) throw new Error("stub: this picture doesn't load");
  const [, i, w, h] = m.map(Number) as [number, number, number, number];
  return { body: drawPng(w, h, i + url.length), truncated: false };
};

/** Hills under a sky, in colours that depend on `seed`. */
export function drawPng(w: number, h: number, seed = 0): Uint8Array {
  const hue = (seed * 67) % 360;
  const rgb = (hh: number, s: number, l: number) => [0, 8, 4].map((n) => {
    const k = (n + hh / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  });
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let x = 0; x < w; x++) {
    const hill = [0.5, 0.65, 0.8].map((y, k) => h * (y + 0.07 * Math.sin((x / w) * (5 + k * 2) + seed + k)));
    for (let y = 0; y < h; y++) {
      const layer = hill.filter((t) => y > t).length;
      const c = layer ? rgb(hue, 0.35, 0.6 - layer * 0.14) : rgb((hue + 180) % 360, 0.5, 0.72 + 0.16 * (y / h));
      rows.set(c, y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type: string, data: Uint8Array) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, "latin1");
    b.set(data, 8);
    b.writeUInt32BE(Bun.hash.crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]));
}
