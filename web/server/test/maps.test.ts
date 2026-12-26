// The map files and the route that hands out their tiles, with small made-up files (made-map.ts).

import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { systemPrompt } from "../src/llm.ts";
import { Maps } from "../src/maps/maps.ts";
import { TileFile, tileId } from "../src/maps/tile-file.ts";
import { fetchAs } from "./helpers.ts";
import { madeMap, madeTile } from "./made-map.ts";

let dir = "";
let logs: Array<Mock<(...a: any[]) => void>> = [];
const open: Array<() => void | Promise<void>> = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "web-maps-"));
  logs = (["log", "warn", "error", "info"] as const).map((k) => spyOn(console, k).mockImplementation(() => {}));
});
afterEach(async () => {
  for (const f of open.splice(0).reverse()) await f();
  logs.forEach((l) => l.mockRestore());
  rmSync(dir, { recursive: true, force: true });
});
const said = () => logs.flatMap((l) => l.mock.calls.map((c) => c.join(" "))).join("\n");

const every = (from: number, to: number) => {
  const out = [];
  for (let z = from; z <= to; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) out.push({ z, x, y, name: `${z}/${x}/${y}` });
  return out;
};
/** The world to zoom 3, and a part of it from there to zoom 6: what is in tile 3/4/2. */
function files() {
  madeMap(join(dir, "world.pmtiles"), every(0, 3), { max: 3 });
  madeMap(join(dir, "detail.pmtiles"), every(4, 6).filter((t) => t.x >> (t.z - 3) === 4 && t.y >> (t.z - 3) === 2), { min: 4, max: 6, leaf: 7 });
}

describe("a file of tiles", () => {
  test("numbers them as PMTiles does", () => {
    // From the examples of the specification, and the largest one of zoom 12.
    expect([[0, 0, 0], [1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0], [2, 0, 0], [12, 3423, 1763]].map(([z, x, y]) => tileId(z!, x!, y!))).toEqual([0, 1, 2, 3, 4, 5, 19078479]);
    const all = every(0, 5).map((t) => tileId(t.z, t.x, t.y)).sort((a, b) => a - b);
    expect(all).toEqual(all.map((_, i) => i));
  });

  test("finds each one, also in lists behind the first", async () => {
    for (const leaf of [0, 5]) {
      const path = join(dir, `${leaf}.pmtiles`);
      madeMap(path, every(0, 3), { max: 3, leaf });
      const f = new TileFile(path);
      for (const t of every(0, 3)) expect(gunzipSync(await f.tile((await f.find(t.z, t.x, t.y))!))).toEqual(Buffer.from(madeTile(t.name)));
      expect(await f.find(4, 0, 0)).toBeNull();
      f.close();
    }
  });

  test("a file that is damaged or something else is refused, not read", () => {
    const path = join(dir, "x.pmtiles");
    writeFileSync(path, "PMTiles? no");
    expect(() => new TileFile(path)).toThrow("not a PMTiles file");
    madeMap(path, every(0, 2), { max: 2 });
    truncateSync(path, 400);
    expect(() => new TileFile(path)).toThrow("isn't whole");
  });
});

describe("the two files together", () => {
  test("the one with streets first, else the world, else how far up its place is", async () => {
    files();
    const maps = new Maps(dir);
    expect(maps.now).toMatchObject({ zoom: 6, world: 3 });
    const at = async (z: number, x: number, y: number) => {
      const t = await maps.tile(z, x, y);
      return typeof t === "number" ? t : gunzipSync(t).equals(Buffer.from(madeTile(`${z}/${x}/${y}`)));
    };
    expect(await at(0, 0, 0)).toBe(true);
    expect(await at(3, 7, 7)).toBe(true);
    expect(await at(6, 32, 16)).toBe(true);
    expect(await at(6, 0, 0)).toBe(3); // not in the detailed part
    expect(await at(9, 32 * 8, 16 * 8)).toBe(6);
  });

  test("new files count without a restart, one that can't be read is as if it weren't there", async () => {
    let now = 0;
    const maps = new Maps(dir, () => now);
    expect(maps.now).toBeNull();
    files();
    expect(maps.now).toBeNull();
    now += 31_000;
    const first = maps.now!;
    expect(first.zoom).toBe(6);
    madeMap(join(dir, "new"), every(0, 2), { max: 2 });
    renameSync(join(dir, "new"), join(dir, "world.pmtiles"));
    writeFileSync(join(dir, "detail.pmtiles"), "nothing");
    now += 31_000;
    expect(maps.now).toMatchObject({ zoom: 2, world: 2 });
    expect(maps.now!.id).not.toBe(first.id);
    expect(said()).toContain("detail.pmtiles can't be used");
  });
});

describe("the route", () => {
  function site(maps?: Maps) {
    const data = mkdtempSync(join(tmpdir(), "web-maps-app-"));
    const app = createApp(parseConfig({ data_dir: data, ui_dir: data, web_tools: "off", allowed_hosts: ["hic.test"] }, () => ""), { maps });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
    open.push(async () => {
      server.stop(true);
      await app.shutdown();
      rmSync(data, { recursive: true, force: true });
    });
    const f = fetchAs(app, "ada");
    const url = (p: string) => `http://127.0.0.1:${server.port}${p}`;
    return { get: (p: string) => f(url(p), { headers: { host: "hic.test" } }), stranger: (p: string) => fetch(url(p), { headers: { host: "hic.test" } }) };
  }

  test("hands out tiles to people who are signed in, and says where a missing one's place is", async () => {
    files();
    const { get, stranger } = site(new Maps(dir));
    const { map } = (await (await get("/api/maps")).json()) as { map: { id: string; zoom: number } };
    expect(map.zoom).toBe(6);
    const r = await get(`/api/maps/${map.id}/6/32/16`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/x-protobuf");
    expect(r.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(Buffer.from(await r.arrayBuffer())).toEqual(Buffer.from(madeTile("6/32/16")));
    const none = await get(`/api/maps/${map.id}/6/0/0`);
    expect([none.status, none.headers.get("x-map-zoom")]).toEqual([204, "3"]);
    for (const p of ["/api/maps", `/api/maps/${map.id}/0/0/0`]) expect((await stranger(p)).status).toBe(401);
  });

  test("only numbers of tiles that can be are looked for", async () => {
    files();
    const { get } = site(new Maps(dir));
    for (const p of ["3/8/0", "21/0/0", "a/0/0", "1e1/0/0", "3/0/0x1", "3/0/..%2f..%2fworld"]) expect((await get(`/api/maps/x/${p}`)).status).toBe(404);
  });

  test("nothing about which tile is logged, also when a file breaks", async () => {
    files();
    const maps = new Maps(dir);
    const { get } = site(maps);
    await get("/api/maps/x/6/33/17");
    truncateSync(join(dir, "detail.pmtiles"), 300);
    expect((await get("/api/maps/x/6/35/19")).status).toBe(500);
    expect(said()).toContain("maps: a tile can't be read");
    expect(said()).not.toMatch(/33|35|\/17|\/19|pmtiles/);
  });

  test("without files there are none, and the model isn't told of maps", async () => {
    const { get } = site();
    expect(await (await get("/api/maps")).json()).toEqual({ map: null });
    expect((await get("/api/maps/x/0/0/0")).status).toBe(404);
    expect(systemPrompt(false, true)).not.toContain("<map");
    expect(systemPrompt(false, true, false, [], true)).toContain("<map markers=");
    expect(systemPrompt(false, false, false, [], true)).not.toContain("<map");
  });
});
