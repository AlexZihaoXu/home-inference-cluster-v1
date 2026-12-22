// Pictures in answers (INF-5): the tag, the picture's bytes, the choice, the files, and the whole way over HTTP.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PHOTO_ANSWERS, PHOTO_LINES } from "../../dev/photo-cases.ts";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { MIGRATIONS, Store } from "../src/db.ts";
import { type NodeClient, systemPrompt } from "../src/llm.ts";
import { readImage, unfit } from "../src/photos/image.ts";
import { Photos, type PictureFetch } from "../src/photos/photos.ts";
import { type FoundImage, ParallelImageSearch, parseImages, rankImages } from "../src/photos/search.ts";
import { drawPng } from "../src/photos/stub.ts";
import { photoTags, readPhotoTag } from "../src/photos/tag.ts";
import { proxiedSafeFetch } from "../src/web/node-proxy.ts";
import { addUser, fetchAs } from "./helpers.ts";

const root = mkdtempSync(join(tmpdir(), "web-photos-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const later: Array<() => unknown> = [];
afterEach(async () => {
  for (const f of later.splice(0).reverse()) await f();
});
const until = async (what: () => unknown, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};
const bytes = (s: string) => new TextEncoder().encode(s.padEnd(64));

describe("the tag", () => {
  for (const [line, want] of PHOTO_LINES) {
    test(line, () => {
      const t = readPhotoTag(line);
      expect(t && [t.query, t.count]).toEqual(want);
    });
  }
  test("in an answer: not in code, each query once, four at most", () => {
    for (const [text, want] of PHOTO_ANSWERS) expect(photoTags(text).map((t) => t.query)).toEqual(want);
    expect(photoTags('<photos query="a"/>\n<photos query="a" count="3"/>')).toEqual([{ query: "a", count: 2 }]);
    expect(photoTags(Array.from({ length: 9 }, (_, i) => `<photos query="q${i}"/>`).join("\n"))).toHaveLength(4);
  });
  test("taught to the model only with web access, in about 120 tokens", () => {
    const now = new Date("2026-12-22T00:00:00Z");
    expect(systemPrompt(now, true)).toContain("<photos query=");
    expect(systemPrompt(now, false, true, true)).not.toContain("<photos");
  });
});

describe("a picture's bytes", () => {
  const jpeg = (w: number, h: number) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 6, 1, 2, 3, 4, 0xff, 0xff, 0xc4, 0, 3, 9, 0xff, 0xc2, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, ...Array(20).fill(0)]);
  const riff = (kind: string, at: number, more: number[]) => {
    const b = new Uint8Array(40);
    b.set(bytes(`RIFF    WEBP${kind}`).subarray(0, 16));
    b.set(more, at);
    return b;
  };
  const avif = (brand: string, ...sizes: Array<[number, number]>) => {
    const b = Buffer.alloc(32 + sizes.length * 24 + 32);
    b.writeUInt32BE(24, 0);
    b.write(`ftyp${brand}`, 4, "latin1");
    sizes.forEach(([w, h], i) => {
      b.write("ispe", 36 + i * 24, "latin1");
      b.writeUInt32BE(w, 44 + i * 24);
      b.writeUInt32BE(h, 48 + i * 24);
    });
    return new Uint8Array(b);
  };
  const gif = new Uint8Array(40);
  gif.set([...bytes("GIF89a").subarray(0, 6), 0x40, 0x01, 0xf0, 0x00]);

  test("type and size from the header", () => {
    expect(readImage(drawPng(640, 480))).toEqual({ mime: "image/png", width: 640, height: 480 });
    expect(readImage(jpeg(1000, 700))).toEqual({ mime: "image/jpeg", width: 1000, height: 700 });
    expect(readImage(gif)).toEqual({ mime: "image/gif", width: 320, height: 240 });
    expect(readImage(riff("VP8X", 24, [0xff, 3, 0, 0xff, 1, 0]))).toEqual({ mime: "image/webp", width: 1024, height: 512 });
    expect(readImage(riff("VP8 ", 23, [0x9d, 0x01, 0x2a, 0x20, 0x03, 0x58, 0x02]))).toEqual({ mime: "image/webp", width: 800, height: 600 });
    expect(readImage(riff("VP8L", 20, [0x2f, 0x1f, 0xc3, 0x95, 0]))).toEqual({ mime: "image/webp", width: 800, height: 600 });
    expect(readImage(avif("avif", [160, 120], [1200, 800]))).toEqual({ mime: "image/avif", width: 1200, height: 800 });
  });
  test("anything else is nothing, whatever it's called", () => {
    for (const s of ['<svg xmlns="http://www.w3.org/2000/svg" width="500" height="500"/>', "<!doctype html><script>alert(1)</script>", '<?xml version="1.0"?><svg/>', "%PDF-1.7", "GIF8 but not", "\x00\x00\x00\x18ftypmp42", "\x00\x00\x00\x18ftypheic", "RIFF    WAVEfmt ", ""]) {
      expect(readImage(bytes(s))).toBeNull();
    }
    expect(readImage(jpeg(1000, 700).subarray(0, 20))).toBeNull();
    expect(readImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, ...Array(60).fill(0)]))).toBeNull();
    // Lengths that lead out of the file or nowhere.
    expect(readImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, ...Array(60).fill(0)]))).toBeNull();
    for (let n = 0; n < 60; n++) expect(() => readImage(drawPng(300, 300).subarray(0, n))).not.toThrow();
  });
  test("too small, too long, too many pixels", () => {
    const fit = (width: number, height: number) => unfit({ mime: "image/png", width, height });
    expect([fit(1200, 800), fit(300, 200), fit(6000, 4000)]).toEqual([null, null, null]);
    expect([fit(1, 1), fit(250, 188), fit(900, 100)]).toEqual(["too small", "too small", "too small"]);
    expect([fit(65000, 65000), fit(8000, 6000), fit(20000, 400)]).toEqual(["too many pixels", "too many pixels", "too many pixels"]);
    expect(fit(1600, 400)).toBe("too long");
  });
});

const titles = (l: Array<{ title: string }>) => l.map((x) => x.title);
const img = (n: number | string, more: Partial<FoundImage> = {}): FoundImage => ({ url: `https://img.example.org/${n}.png`, title: `Red panda ${n}`, page: `https://example.org/${n}`, ...more });

describe("the search", () => {
  test("Parallel's list: only web addresses, with a title, no SVG; titles as plain text", () => {
    const r = (o: object) => ({ title: "T", image_url: "https://a.org/1.jpg", source_page_url: "https://a.org/p", width: null, height: null, ...o });
    const list = [
      r({ title: "  Red\n panda &amp; cub\u202e " }),
      ...["http://10.0.0.1/x.png", "http://localhost/x.png", "file:///etc/passwd", "data:image/png;base64,AA", "https://u:p@a.org/x.png", "https://a.org/x.svg", "https://a.org:22/x.png", 5].map((image_url) => r({ image_url })),
      ...["javascript:alert(1)", "http://100.100.1.2:8090/", null].map((source_page_url) => r({ source_page_url })),
      r({ title: "" }), r({ title: null }), null,
    ];
    expect(parseImages(JSON.stringify({ results: list }))).toEqual([{ url: "https://a.org/1.jpg", page: "https://a.org/p", title: "Red panda & cub" }]);
    for (const bad of ["", "[]", "{}", "<html>"]) expect(() => parseImages(bad)).toThrow("unknown format");
  });

  test("the request holds the query and nothing else", async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    const text = JSON.stringify({ results: [] });
    const f = (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } }));
    }) as unknown as typeof fetch;
    expect(await new ParallelImageSearch({ fetch: f }).search("red panda")).toEqual([]);
    expect(sent!.url).toBe("https://mcp.parallel.ai/mcp");
    expect(JSON.parse(String(sent!.init.body)).params).toEqual({ name: "image_search", arguments: { objective: "red panda", search_queries: ["red panda"], mode: "fast" } });
  });

  test("the order: watermarks, small ads, drawn and AI pictures later, other subjects last; one of each", () => {
    const names = (q: string, l: FoundImage[], shown?: Set<string>) => rankImages(q, l, shown).map((g) => titles(g));
    const stock = img("stock", { page: "https://www.alamy.com/x" });
    const other = img("x", { title: "A giraffe" });
    const same = [img(3), img(4, { title: "Red panda 3" }), img("3", { title: "Another title", url: "https://img.example.org/3.png?w=200" })];
    expect(names("red panda", [stock, other, ...same, img(5)])).toEqual([["Red panda 3", "Red panda 5"], ["Red panda stock"], ["A giraffe"]]);
    const made = ["Photorealistic red panda", "Red panda vector", "Red Panda Coloring Pages"].map((title, i) => img(`m${i}`, { title }));
    expect(names("the red panda", [...made, img(7, { title: "The end" }), img(5)])).toEqual([["Red panda 5"], titles(made), ["The end"]]);
    expect(names("red panda vector", [made[1]!, img(1)])).toEqual([["Red panda vector", "Red panda 1"]]);
    const page = "https://example.org/all";
    expect(names("red panda", [img(1, { page }), img(2, { page }), img(3)])).toEqual([["Red panda 1", "Red panda 3", "Red panda 2"]]);
    expect(names("red panda", [img(1), img(2)], new Set([img(1).url]))).toEqual([["Red panda 2"]]);
    expect(names("レッサーパンダ", [img(1)])).toEqual([["Red panda 1"]]);
  });
});

/** A chat with a question and an answer, and pictures from `found`. */
function setUp(found: FoundImage[] | (() => Promise<FoundImage[]>), fetch: PictureFetch, more: { maxDiskBytes?: number; keepMs?: number; totalMs?: number } = {}) {
  const dir = mkdtempSync(join(root, "s"));
  const store = new Store(join(dir, "web.sqlite"));
  const user = addUser(store).id;
  const chat = store.createChat(user, false, 600).id;
  const add = (role: "user" | "assistant", parent_id: string | null, content = "") =>
    store.insertMessage({ chat_id: chat, parent_id, role, content, thinking: "", thinking_ms: null, status: "done", error: null, effort: null, usage: null }).id;
  const q = add("user", null);
  const a = add("assistant", q);
  const asked: string[] = [];
  const got: string[] = [];
  const make = () => new Photos({
    store, dir: join(dir, "photos"),
    search: { search: async (query) => (asked.push(query), typeof found === "function" ? found() : found) },
    fetch: async (u, o) => (got.push(u), fetch(u, o)),
    ...more,
  });
  const photos = make();
  later.push(() => (photos.shutdown(), store.close()));
  const get = (id = a, query = "red panda", count = 2) => photos.get(chat, id, `<photos query="${query}" count="${count}"/>`, query);
  return { dir, store, user, chat, q, a, add, asked, got, photos, make, get, files: () => readdirSync(join(dir, "photos")).sort() };
}
const png = (u: string) => ({ body: drawPng(400, 300, u.length + Number(/\d+/.exec(u)?.[0] ?? 0)), truncated: false });

describe("choosing", () => {
  test("the first ones that work, in order; refused, broken, cut off, wrong and tiny ones are passed over", async () => {
    const s = setUp([1, 2, 3, 4, 5, 6, 7, 8].map((n) => img(n)), async (u) => {
      const n = Number(/(\d)\.png/.exec(u)![1]);
      if (n === 1) throw new Error("the site answered HTTP 403");
      if (n === 2) return { body: bytes("<!doctype html><title>Hotlinking is not allowed</title>"), truncated: false };
      if (n === 3) return { ...png(u), truncated: true };
      if (n === 4) return { body: drawPng(20, 20), truncated: false };
      if (n === 5) await Bun.sleep(30);
      return png(u);
    });
    const r = await s.get();
    expect(titles(r)).toHaveLength(2);
    expect(titles(r).every((t) => /[5678]$/.test(t))).toBe(true);
    expect(titles(r)).toEqual([...titles(r)].sort());
    expect(r[0]).toMatchObject({ page: expect.stringContaining("https://example.org/"), width: 400, height: 300, src: expect.stringMatching(/^\/api\/photos\/[A-Za-z0-9]{16}\/0$/) });
    expect(JSON.stringify(r)).not.toContain("img.example.org"); // the page never learns the picture's address
    expect(s.files()).toHaveLength(2);
  });

  test("a weak one never wins by being fast, and only shows when there's no good one", async () => {
    const stock = img("stock", { page: "https://www.alamy.com/x" });
    const slow: PictureFetch = async (u) => (u.includes("stock") || (await Bun.sleep(30)), png(u));
    expect(titles(await setUp([stock, img(1)], slow).get())).toEqual(["Red panda 1"]);
    const dead: PictureFetch = async (u) => {
      if (!u.includes("stock")) throw new Error("HTTP 403");
      return png(u);
    };
    expect(titles(await setUp([stock, img(1)], dead).get())).toEqual(["Red panda stock"]);
  });

  test("stored: asked for once, also when nothing is found or the search fails", async () => {
    const s = setUp([img(1), img(2)], async (u) => png(u));
    s.photos.follow(s.chat, s.a, 'Hi\n<photos query="red panda"/>');
    s.photos.follow(s.chat, s.a, 'Hi\n<photos query="red panda"/>\nmore');
    const [x, y] = await Promise.all([s.get(), s.get()]);
    expect(x).toEqual(y);
    expect(await s.get()).toEqual(x);
    expect(s.photos.ofChat(s.chat).get(s.a)).toEqual([{ query: "red panda", items: x }]);
    expect(s.asked).toEqual(["red panda"]);
    const none = setUp([], async (u) => png(u));
    const fails = setUp(async () => { throw new Error("rate-limited"); }, async (u) => png(u));
    for (const t of [none, fails]) {
      expect([await t.get(), await t.get()]).toEqual([[], []]);
      expect(t.asked).toHaveLength(1);
    }
  });

  test("a query that isn't in the answer isn't searched", async () => {
    const s = setUp([img(1)], async (u) => png(u));
    expect(await s.photos.get(s.chat, s.a, "Hello.", "red panda")).toEqual([]);
    expect(await s.photos.get(s.chat, s.a, '<photos query="a"/>', "b")).toEqual([]);
    expect(s.asked).toEqual([]);
  });

  test("a slow site holds up nothing, and all of it has an end", async () => {
    const hang: PictureFetch = (_, o) => new Promise((_r, no) => o.signal.addEventListener("abort", () => no(new Error("cancelled"))));
    const s = setUp([img(1), img(2), img(3)], async (u, o) => (u.includes("/1.") ? hang(u, o) : png(u)));
    const t0 = Date.now();
    expect(titles(await s.get())).toEqual(["Red panda 2", "Red panda 3"]);
    expect(Date.now() - t0).toBeLessThan(1000);
    const all = setUp([img(1), img(2)], hang, { totalMs: 60 });
    expect(await all.get()).toEqual([]);
  });

  test("the same picture under two addresses comes once; two tags don't pick the same", async () => {
    const s = setUp([img(1), img(2), img(3), img(4)], async (u) => (/[12]\.png/.test(u) ? png("1") : png(u)));
    expect(await s.get(s.a, "red panda", 3)).toHaveLength(3);
    const t = setUp([img(1), img(2), img(3), img(4)], async (u) => png(u));
    const text = '<photos query="red panda one"/>\n<photos query="red panda two"/>';
    const [x, y] = await Promise.all(["one", "two"].map((w) => t.photos.get(t.chat, t.a, text, `red panda ${w}`)));
    expect(new Set([...titles(x!), ...titles(y!)]).size).toBe(4);
  });

  test("another version of the answer: the same ones; asked again later: others", async () => {
    const s = setUp([img(1), img(2), img(3), img(4), img(5)], async (u) => png(u));
    const first = await s.get();
    const retry = s.add("assistant", s.q);
    const second = await s.get(retry, "Red Panda");
    expect(titles(second)).toEqual(titles(first));
    expect(second[0]!.src).not.toBe(first[0]!.src);
    expect(s.asked).toHaveLength(1);
    const next = s.add("assistant", s.add("user", s.a));
    const third = await s.get(next);
    expect(s.asked).toHaveLength(2);
    expect(titles(third).some((t) => titles(first).includes(t))).toBe(false);
  });

  test("deleted meanwhile: nothing is stored", async () => {
    let go = () => {};
    const s = setUp(() => new Promise((r) => (go = () => r([img(1)]))), async (u) => png(u));
    const p = s.get();
    await until(() => s.asked.length);
    s.store.deleteChat(s.chat);
    go();
    expect(await p).toEqual([]);
    expect(s.files()).toEqual([]);
  });
});

describe("the files", () => {
  test("only for the owner, by our id", async () => {
    const s = setUp([img(1)], async (u) => png(u));
    const id = (await s.get())[0]!.src.split("/")[3]!;
    expect((await s.photos.picture(id, 0, s.user))!.mime).toBe("image/png");
    expect(await s.photos.picture(id, 0, addUser(s.store).id)).toBeNull();
    expect(await s.photos.picture(id, 1, s.user)).toBeNull();
    expect(await s.photos.picture("nothing", 0, s.user)).toBeNull();
  });

  test("gone from the cache: fetched again from its own address, once; the choice stays", async () => {
    let ok = true;
    const s = setUp([img(1), img(2)], async (u) => {
      if (!ok) throw new Error("HTTP 404");
      return png(u);
    });
    const r = await s.get();
    const id = r[0]!.src.split("/")[3]!;
    const before = s.got.length;
    for (const f of s.files()) rmSync(join(s.dir, "photos", f));
    const [x, y] = await Promise.all([s.photos.picture(id, 0, s.user), s.photos.picture(id, 0, s.user)]);
    expect([x?.mime, y?.mime]).toEqual(["image/png", "image/png"]);
    expect(s.got.slice(before)).toEqual([img(1).url]);
    ok = false;
    expect([await s.photos.picture(id, 1, s.user), await s.photos.picture(id, 1, s.user)]).toEqual([null, null]);
    expect(s.got.slice(before)).toHaveLength(2);
    expect(s.asked).toHaveLength(1);
  });

  test("a file that isn't a picture (any more) isn't served", async () => {
    const s = setUp([img(1)], async (u) => png(u));
    const id = (await s.get())[0]!.src.split("/")[3]!;
    writeFileSync(join(s.dir, "photos", `${id}-0`), "<script>alert(1)</script>".padEnd(100));
    expect(await s.photos.picture(id, 0, s.user)).toBeNull();
  });

  test("the size limit, the age limit, and files without a row", async () => {
    const one = png(img(1).url).body.length;
    const s = setUp([img(1), img(2), img(3)], async (u) => png(u), { maxDiskBytes: one * 2.5, keepMs: 1000_000 });
    const r = await s.get(s.a, "red panda", 3);
    expect(r).toHaveLength(3);
    expect(s.files()).toHaveLength(2);
    const [old] = s.files();
    utimesSync(join(s.dir, "photos", old!), 1, 1);
    writeFileSync(join(s.dir, "photos", "unknown-0"), "x");
    writeFileSync(join(s.dir, "photos", `${old}.part`), "x");
    s.make(); // a start
    expect(s.files()).toHaveLength(1);
    s.store.deleteChat(s.chat);
    s.photos.removeOrphans();
    expect(s.files()).toEqual([]);
  });

  test("a database from before gets the table", () => {
    const dir = mkdtempSync(join(root, "m"));
    const old = new Store(join(dir, "web.sqlite"));
    old.db.exec("DROP TABLE photo_sets; PRAGMA user_version = 6");
    old.close();
    const now = new Store(join(dir, "web.sqlite"));
    expect(now.photoSetIds().size).toBe(0);
    expect(now.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(MIGRATIONS.length);
    now.close();
  });
});

describe("fetching", () => {
  /** The real safe fetch, with made-up name lookups and answers. */
  const net = (hosts: Record<string, string>, answers: Record<string, () => Response>) => {
    const opened: string[] = [];
    const fetch: PictureFetch = (u, o) => proxiedSafeFetch(null, u, {
      ...o, maxRedirects: 3,
      lookup: async (h) => [{ address: hosts[h] ?? "93.184.216.34", family: 4 }],
      fetch: async (u2, init) => {
        const real = `https://${(init.headers as Record<string, string>).Host}${new URL(u2).pathname}`;
        opened.push(`${new URL(u2).hostname} ${real}`);
        return (answers[real] ?? (() => new Response(drawPng(400, 300, real.length))))();
      },
    });
    return { fetch, opened };
  };
  const to = (url: string) => () => new Response(null, { status: 302, headers: { location: url } });

  test("private addresses are never contacted: by name, by redirect, or by address", async () => {
    const n = net({ "inside.example.org": "10.0.0.5", "tail.example.org": "100.100.1.2", "meta.example.org": "169.254.169.254" }, {
      "https://img.example.org/1.png": to("http://127.0.0.1/x.png"),
      "https://img.example.org/2.png": to("https://inside.example.org/x.png"),
      "https://img.example.org/3.png": to("http://100.100.1.2:8090/v1/models"),
      "https://img.example.org/4.png": to("https://img.example.org/4b.png"),
      "https://img.example.org/4b.png": to("https://meta.example.org/latest"),
      "https://img.example.org/5.png": to("file:///etc/passwd"),
    });
    const list = [1, 2, 3, 4, 5].map((k) => img(k));
    const s = setUp([...list, img(6, { url: "https://inside.example.org/6.png" }), img(7, { url: "https://tail.example.org/7.png" }), img(8)], n.fetch);
    expect(titles(await s.get())).toEqual(["Red panda 8"]);
    expect(n.opened.every((o) => o.startsWith("93.184.216.34 "))).toBe(true);
  });

  test("a picture over the limit, an endless redirect and a wrong type in a right name", async () => {
    const n = net({}, {
      "https://img.example.org/1.png": () => new Response(new Uint8Array(5 * 1024 * 1024).fill(1)),
      "https://img.example.org/2.png": to("https://img.example.org/2.png"),
      "https://img.example.org/3.png": () => new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', { headers: { "content-type": "image/png" } }),
      "https://img.example.org/4.png": () => new Response("no", { status: 403 }),
      "https://img.example.org/5.png": () => new Response(drawPng(400, 300), { headers: { "content-type": "text/html" } }),
    });
    const s = setUp([1, 2, 3, 4, 5].map((k) => img(k)), n.fetch);
    const r = await s.get();
    expect(titles(r)).toEqual(["Red panda 5"]); // a real picture, and served as one whatever the site called it
    expect((await s.photos.picture(r[0]!.src.split("/")[3]!, 0, s.user))!.mime).toBe("image/png");
  });
});

describe("over HTTP", () => {
  const PANDA = 'It looks like this:\n\n<photos query="red panda" count="2"/>\n\nCute.';
  function site(answer = PANDA) {
    const dir = mkdtempSync(join(root, "h"));
    let release = () => {};
    const node = {
      refresh: async () => {}, status: () => ({}), pickEffort: () => "low", title: async () => null,
      generate: async (o: { history: Array<{ text: string }>; sink: { turnStart(): void; text(t: string): void; turnEnd(c: []): void } }) => {
        o.sink.turnStart();
        for (const part of answer.match(/[\s\S]{1,7}/g)!) o.sink.text(part);
        if (o.history.at(-1)!.text.includes("wait")) await new Promise<void>((r) => (release = r));
        o.sink.turnEnd([]);
        return { status: "done" };
      },
    } as unknown as NodeClient;
    const asked: string[] = [];
    const app: App = createApp(parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: dir, ui_dir: dir, web_tools: "off" }, () => "test-key-0123456789"), {
      node, flushMs: 5, keepMs: 5, images: { search: { search: async (q) => (asked.push(q), [img(1), img(2), img(3)]) }, fetch: async (u) => png(u) },
    });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
    later.push(async () => (server.stop(true), await app.shutdown()));
    const person = (name: string) => {
      const f = fetchAs(app, name);
      const raw = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
        f(`http://127.0.0.1:${server.port}${path}`, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
      const ask = async (method: string, path: string, body?: unknown) => (await (await raw(method, path, body)).json()) as any;
      const chat = async (text = "hello") => {
        const { chat } = await ask("POST", "/api/chats", {});
        const r = await ask("POST", `/api/chats/${chat.id}/messages`, { text });
        return { id: chat.id as string, message: r.messageId as string };
      };
      const photos = (c: { id: string; message: string }, query = "red panda") => ask("GET", `/api/chats/${c.id}/photos?${new URLSearchParams({ message: c.message, query })}`);
      const view = async (id: string) => (await ask("GET", `/api/chats/${id}`)).messages.at(-1);
      return { raw, ask, chat, photos, view };
    };
    return { app, dir, asked, person, release: () => release(), files: () => readdirSync(join(dir, "photos")) };
  }

  test("there while the answer is still written, then with the message; the headers", async () => {
    const s = site();
    const a = s.person("Ada");
    const c = await a.chat("wait");
    const { items } = await a.photos(c);
    expect(items).toHaveLength(2);
    expect((await a.view(c.id)).status).toBe("streaming");
    s.release();
    await until(async () => (await a.view(c.id)).status === "done");
    expect((await a.view(c.id)).photos).toEqual([{ query: "red panda", items }]);
    expect(s.asked).toEqual(["red panda"]);
    const r = await a.raw("GET", items[0].src);
    expect(r.status).toBe(200);
    const h = Object.fromEntries(["content-type", "x-content-type-options", "content-security-policy", "cache-control", "cross-origin-resource-policy", "referrer-policy"].map((k) => [k, r.headers.get(k)]));
    expect(h).toEqual({ "content-type": "image/png", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "cache-control": "private, no-cache", "cross-origin-resource-policy": "same-origin", "referrer-policy": "no-referrer" });
    expect(readImage(new Uint8Array(await r.arrayBuffer()))).toMatchObject({ width: 400, height: 300 });
    expect((await a.raw("GET", items[0].src, undefined, { "if-none-match": r.headers.get("etag")! })).status).toBe(304);
    expect((await a.photos(c, "something else")).items).toEqual([]);
    expect(s.asked).toHaveLength(1);
  });

  test("someone else's picture, message and chat", async () => {
    const s = site();
    const [a, b] = [s.person("Ada"), s.person("Bo")];
    const c = await a.chat();
    const { items } = await a.photos(c);
    const mine = await b.chat();
    await b.photos(mine);
    expect((await b.raw("GET", items[0].src)).status).toBe(404);
    expect((await b.raw("GET", `/api/chats/${c.id}/photos?message=${c.message}&query=red+panda`)).status).toBe(404);
    expect((await b.raw("GET", `/api/chats/${mine.id}/photos?message=${c.message}&query=red+panda`)).status).toBe(404);
    for (const p of ["/api/photos/x/0", `${items[0].src}0`, items[0].src.replace(/0$/, "9"), items[0].src.replace(/0$/, "a"), `${items[0].src}/..`, "/api/photos/..%2f..%2fweb.sqlite/0"]) expect((await a.raw("GET", p)).ok && p.startsWith("/api/photos/")).toBe(false);
    expect((await s.person("Cy").raw("POST", items[0].src, {})).status).toBe(405);
  });

  test("Retry and a branch show the same; deleting one keeps the other, deleting all leaves nothing", async () => {
    const s = site();
    const a = s.person("Ada");
    const c = await a.chat();
    const { items } = await a.photos(c);
    await until(() => !s.app.runs.isBusy(c.id));
    const again = await a.ask("POST", `/api/chats/${c.id}/retry`, { messageId: c.message });
    expect(titles((await a.photos({ id: c.id, message: again.messageId })).items)).toEqual(titles(items));
    await until(() => !s.app.runs.isBusy(c.id));
    const { chat } = await a.ask("POST", `/api/chats/${c.id}/branch`, { messageId: c.message });
    const branch = (await a.view(chat.id)).photos[0].items;
    expect(titles(branch)).toEqual(titles(items));
    expect(s.asked).toHaveLength(1);
    // The same bytes on disk, three names.
    expect(s.files()).toHaveLength(6);
    expect(statSync(join(s.dir, "photos", `${branch[0].src.split("/")[3]}-0`)).nlink).toBe(3);
    await a.raw("DELETE", `/api/chats/${c.id}`);
    expect(s.files()).toHaveLength(2);
    expect((await a.raw("GET", items[0].src)).status).toBe(404);
    expect((await a.raw("GET", branch[0].src)).status).toBe(200);
    await a.raw("DELETE", `/api/chats/${chat.id}`);
    expect(s.files()).toEqual([]);
  });

  test("an account's pictures go with it", async () => {
    const s = site();
    const admin = fetchAs(s.app, "Admin", "admin");
    const a = s.person("Ada");
    const c = await a.chat();
    const { items } = await a.photos(c);
    expect(s.files()).toHaveLength(2);
    const base = (await a.raw("GET", "/api/chats")).url.replace("/api/chats", "");
    const { people } = (await (await admin(`${base}/api/admin/people`)).json()) as any;
    expect((await admin(`${base}/api/admin/people/${people.find((p: any) => p.name === "Ada").id}`, { method: "DELETE" })).status).toBe(200);
    expect(s.files()).toEqual([]);
    expect((await a.raw("GET", items[0].src)).status).toBe(401);
    expect(existsSync(join(s.dir, "photos"))).toBe(true);
  });
});
