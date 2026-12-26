import { afterEach, expect, test } from "bun:test";
import { ServerLoad } from "../hic-core/src/load.ts";

const KEY = "sk-inf-made-up", sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => unknown, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(3)) if (f()) return; throw new Error("timed out"); };
const NOW = { state: "ready", slots: 4, requests: 1, waiting: 0, watts: 310, temp: 78 }, KNOWN = { slots: 4, requests: 1, watts: 310, temp: 78 };
const ends: (() => void)[] = [];
afterEach(() => { for (const e of ends.splice(0)) e(); });

/** A server with the stream, or without it. */
function setup(o: { times?: object; key?: string } = {}) {
  const open = new Set<ReadableStreamDefaultController<Uint8Array>>(), asked: string[] = [], seen: unknown[] = [];
  const is = { status: 200, now: NOW as object, key: KEY, access: o.key ?? KEY, none: false };
  const said = (l: object) => new TextEncoder().encode(`retry: 1500\n\nevent: server\ndata: ${JSON.stringify(l)}\n\n`);
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch(q) {
    asked.push(`${q.method} ${new URL(q.url).pathname} ${q.headers.get("authorization")}`);
    if (q.headers.get("authorization") !== `Bearer ${is.key}`) return new Response("{}", { status: 401 });
    if (is.status !== 200) return new Response("{}", { status: is.status, headers: is.status === 302 ? { location: "http://127.0.0.1:9/" } : {} });
    let mine!: ReadableStreamDefaultController<Uint8Array>;
    return new Response(new ReadableStream({ start: (c) => { mine = c; open.add(c); c.enqueue(said(is.now)); }, cancel: () => { open.delete(mine); } }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  } });
  const load = new ServerLoad({ access: async () => (is.none ? undefined : { address: `http://127.0.0.1:${server.port}`, key: is.access }), changed: () => seen.push(load.load), times: { pause: 20, most: 60, hold: 150, ...o.times } });
  ends.push(() => { load.end(); server.stop(true); });
  return { load, open, asked, seen, is, server, say: (l: object) => { is.now = l; for (const c of open) c.enqueue(said(l)); }, drop: () => { for (const c of open) { c.close(); open.delete(c); } } };
}

test("open only with a model of HIC's and while no shared session brings it; from one to the other nothing is missing", async () => {
  const s = setup(), { load } = s;
  load.update(false, undefined);
  await sleep(30);
  expect([s.asked, s.seen]).toEqual([[], []]);
  load.update(true, undefined);
  load.update(true, undefined);
  await until(() => load.load);
  expect([s.asked, s.seen]).toEqual([[`GET /v1/remote/load Bearer ${KEY}`], [KNOWN]]);
  s.say({ ...NOW, requests: 6, waiting: 2 });
  await until(() => load.load?.requests === 6);
  expect(load.load).toEqual({ ...KNOWN, requests: 6, waiting: 2 });
  // Shared: over the other connection.
  load.update(true, { ...KNOWN, requests: 2 });
  expect(load.load?.requests).toBe(2);
  await until(() => s.open.size === 0);
  // Not any more.
  load.update(true, undefined);
  expect(load.load?.requests).toBe(2);
  await until(() => load.load?.requests === 6);
  expect(s.seen).not.toContain(undefined);
  // Another model.
  load.update(false, undefined);
  expect([load.load, s.seen.at(-1)]).toEqual([undefined, undefined]);
  await until(() => s.open.size === 0);
  await sleep(100);
  expect(s.asked).toHaveLength(2);
});

test("a server that is started again: after a while nothing is shown, and then it's back; one that says it's offline is", async () => {
  const s = setup(), { load } = s;
  load.update(true, undefined);
  await until(() => load.load);
  s.is.status = 503;
  s.drop();
  await sleep(60);
  expect(load.load).toEqual(KNOWN);
  await until(() => !load.load);
  s.is.status = 200;
  await until(() => load.load);
  s.say({ state: "offline", slots: null, requests: null, waiting: null, watts: null, temp: null });
  await until(() => load.load?.state === "offline");
  s.say({ state: null, slots: null });
  await until(() => !load.load);
  // Nothing at all comes any more.
  const quiet = setup({ times: { quiet: 60 } });
  quiet.load.update(true, undefined);
  await until(() => quiet.asked.length >= 3);
});

test("an older server is asked once; a key that isn't taken only once too, until there's another", async () => {
  const old = setup();
  old.is.status = 404;
  old.load.update(true, undefined);
  await sleep(120);
  old.load.update(true, { ...KNOWN });
  old.load.update(true, undefined);
  await until(() => !old.load.load);
  expect(old.asked).toHaveLength(1);

  const s = setup(), { load } = s;
  load.update(true, undefined);
  await until(() => load.load);
  s.is.key = "sk-inf-new"; // the old one was deleted
  s.drop();
  await until(() => !load.load);
  await sleep(100);
  expect(s.asked).toHaveLength(2);
  s.is.access = "sk-inf-new";
  await until(() => load.load);

  const other = setup();
  other.is.status = 302; // the key goes nowhere else
  other.load.update(true, undefined);
  await sleep(50);
  expect(other.load.load).toBeUndefined();
  const none = setup();
  none.is.none = true;
  none.load.update(true, undefined);
  await sleep(50);
  expect(none.asked).toEqual([]);
});
