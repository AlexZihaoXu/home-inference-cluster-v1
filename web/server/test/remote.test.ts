// Remote sessions (INF-14): what passes between a pretend pi (dev/fake-pi.ts) and its owner's pages, who gets at it, and what
// a broken or lying computer, a slow page or a restart do.

import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakePi, type FakeOptions, normal } from "../../dev/fake-pi.ts";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { address, agent, agents, asks, folders, found, isPath, item, jobs, line, tree } from "../src/remote/check.ts";
import type { Times } from "../src/remote/hub.ts";
import { HELPERS, MAX_FINDS, MAX_FRAME, MAX_LIVE, MAX_LOOKS, MAX_MESSAGE, MAX_NEW, MAX_TREES, Meter, TREE } from "../src/remote/limits.ts";
import { type Load, loads, steady } from "../src/remote/load.ts";
import { MAX_ROWS, NEW_MS } from "../src/remote/rows.ts";
import { fetchAs } from "./helpers.ts";

type Json = Record<string, any>;
const root = mkdtempSync(join(tmpdir(), "web-remote-"));
const open = new Set<Site>();
const pis = new Set<FakePi>();
afterEach(async () => {
  for (const p of pis) p.leave();
  pis.clear();
  for (const s of [...open]) await s.stop();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const until = async (what: () => unknown | Promise<unknown>, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};

/** An SSE stream as a page reads it. */
class Page {
  readonly events: Array<{ event: string; data: Json }> = [];
  ended = false;
  private readonly stop = new AbortController();
  static async open(f: typeof fetch, url: string): Promise<Page> {
    const p = new Page();
    const r = await f(url, { signal: p.stop.signal });
    if (!r.ok) throw new Error(`${r.status}`);
    expect(r.headers.get("content-type")).toStartWith("text/event-stream");
    void p.read(r.body!);
    return p;
  }
  private async read(body: ReadableStream<Uint8Array>) {
    let text = "";
    const d = new TextDecoder();
    try {
      for await (const c of body as unknown as AsyncIterable<Uint8Array>) {
        text += d.decode(c, { stream: true });
        const parts = text.split("\n\n");
        text = parts.pop()!;
        for (const e of parts) {
          const m = /^event: (\w+)\ndata: (.*)$/.exec(e);
          if (m) this.events.push({ event: m[1]!, data: JSON.parse(m[2]!) });
        }
      }
    } catch {
      // closed here
    }
    this.ended = true;
  }
  close = () => this.stop.abort();
  of = (event: string) => this.events.filter((e) => e.event === event).map((e) => e.data);
  /** The items as the page has them after everything so far. */
  get items(): Json[] {
    const items = new Map<string, Json>();
    for (const { event, data } of this.events) {
      if (event === "snap") {
        if (data.n === 0) items.clear();
        for (const i of data.items) items.set(i.id, { ...i });
      } else if (event === "item") items.set(data.item.id, { ...data.item });
      else if (event === "add") items.get(data.id)!.text += data.text;
    }
    return [...items.values()];
  }
}

class Site {
  static n = 0;
  readonly app: App;
  private readonly server: ReturnType<typeof Bun.serve>;
  readonly base: string;
  readonly dir: string;
  later = 0;
  /** The time of day, for the database. */
  day = 0;
  constructor(times: Partial<Times> = {}, raw: object = {}, dir = join(root, `s${Site.n++}`), port = 0) {
    this.dir = dir;
    this.app = createApp(parseConfig({ data_dir: dir, ui_dir: dir, web_tools: "off", ...raw }, () => ""), { now: () => Date.now() + this.day, clock: () => performance.now() + this.later, remoteTimes: { rowsMs: 10, leaveMs: 100, againMs: 20, ...times }, loadTimes: { loadMs: 20, loadQuietMs: 300 } });
    this.server = Bun.serve({ hostname: "127.0.0.1", port, fetch: (q, s) => this.app.fetch(q, s), websocket: this.app.websocket });
    this.base = `http://127.0.0.1:${this.server.port}`;
    open.add(this);
  }
  async stop() {
    if (!open.delete(this)) return;
    this.server.stop(true);
    await this.app.shutdown();
  }
  person(name: string, role: "admin" | "user" = "user") {
    const f = fetchAs(this.app, name, role);
    const id = this.app.store.db.query<{ id: string }, [string]>("SELECT id FROM users WHERE name = ? ORDER BY rowid DESC").get(name)!.id;
    const ask = async (method: string, path: string, body?: unknown) => {
      const r = await f(this.base + path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as Json, headers: r.headers };
    };
    const form = async (path: string, body: FormData) => {
      const r = await f(this.base + path, { method: "POST", body });
      return { status: r.status, body: (await r.json()) as Json };
    };
    const { row, key } = this.app.outside["d"].keys.create(id, "Laptop");
    return {
      id, ask, form, key, keyId: row.id,
      rows: async () => (await ask("GET", "/api/remote")).body.rows as Json[],
      page: (row: string) => Page.open(f, `${this.base}/api/remote/${row}/stream`),
      output: (row: string, program: string) => Page.open(f, `${this.base}/api/remote/${row}/output?program=${program}`),
      agent: (row: string, agent: string) => Page.open(f, `${this.base}/api/remote/${row}/agent?agent=${agent}`),
      file: (row: string, path: string) => Page.open(f, `${this.base}/api/remote/${row}/file?path=${encodeURIComponent(path)}`),
      tree: (row: string) => Page.open(f, `${this.base}/api/remote/${row}/tree`),
      raw: (path: string, init: RequestInit = {}) => f(this.base + path, init),
      list: () => Page.open(f, `${this.base}/api/remote/stream`),
      pi: async (session = "one", o: Partial<FakeOptions> = {}) => {
        const p = new FakePi({ url: this.base, key, pace: 0, session: { id: session, name: `Session ${session}`, folder: "~/x" }, ...o });
        pis.add(p);
        await p.connect();
        return p;
      },
    };
  }
  key = (secret: string, path: string, method = "DELETE") => fetch(`${this.base}${path}`, { method, headers: { authorization: `Bearer ${secret}` } });
  rows = () => this.app.store.db.query<Json, []>("SELECT * FROM remote_sessions ORDER BY rowid").all();
}
type Person = ReturnType<Site["person"]>;
const post = (me: Person, row: string, what: string, body: object = {}) => me.ask("POST", `/api/remote/${row}/${what}`, body);
const rowOf = (p: FakePi): string => p.welcome!.row;

describe("a session", () => {
  test("shows up as a row, live, and gray when pi has gone", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const list = await ada.list();
    await until(() => list.of("rows").length);
    expect(list.of("rows")).toEqual([{ rows: [] }]);
    const p = await ada.pi();
    expect(p.welcome).toEqual({ t: "welcome", row: expect.any(String), address: `${s.base}/code/${rowOf(p)}`, person: { id: ada.id, name: "Ada" } });
    const [row] = await ada.rows();
    expect(row).toEqual({
      id: rowOf(p), name: "Session one", folder: "~/x", device: { id: expect.stringMatching(/^[0-9a-f]{32}$/), name: "Fake PC", os: "linux", new: true }, live: true, seenAt: expect.any(Number),
      state: "idle", since: expect.any(Number), ended: "done", model: "nemochonk-nano-95b", level: "medium", context: { used: 41_200, size: 300_000 }, replies: false, running: 0,
    });
    p.is("working");
    p.know({ name: "  Another\u202e name\n", level: "high" });
    await until(() => list.of("row").at(-1)?.row.name === "Another name");
    expect(list.of("row").at(-1)!.row).toMatchObject({ state: "working", ended: null, level: "high", model: "nemochonk-nano-95b" });
    p.leave();
    await until(() => list.of("row").at(-1)!.row.live === false);
    expect(await ada.rows()).toEqual([{ ...row, name: "Another name", live: false, seenAt: expect.any(Number), state: null, since: null, ended: null, model: null, level: null, context: null, replies: null, running: null }]);
    expect((await ada.ask("GET", `/api/remote/${row!.id}/stream`)).status).toBe(409);
    for (const what of ["send", "answer", "stop", "interrupt", "off"]) expect((await post(ada, row!.id, what, { text: "x" })).status).toBe(409);
    expect((await ada.ask("DELETE", `/api/remote/${row!.id}`)).status).toBe(200);
    await until(() => list.of("removed").length);
    expect(list.of("removed")).toEqual([{ id: row!.id }]);
    expect(await ada.rows()).toEqual([]);
  });

  test("sends its content only while a page has it open; a page that comes in the middle misses nothing and has nothing twice", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { pace: 0.02 });
    const said: string[] = [];
    const say = p.say.bind(p);
    p.say = (m) => (said.push(m.t), say(m));
    await p.turn(() => normal(p));
    expect(new Set(said)).toEqual(new Set(["state", "facts"]));
    const turn = p.turn(async () => { for (let i = 0; i < 5; i++) await normal(p); });
    const pages: Page[] = [];
    for (let i = 0; i < 6; i++) {
      await Bun.sleep(25);
      pages.push(await ada.page(rowOf(p)));
    }
    expect(p.watching).toBeGreaterThan(0);
    await turn;
    const want = JSON.parse(JSON.stringify(p.items));
    for (const page of pages) {
      await until(() => page.items.length === want.length && page.of("state").at(-1)?.state === "idle");
      expect(page.events.slice(0, 3).map((e) => e.event)).toEqual(["state", "facts", "replies"]);
      expect(page.items).toMatchObject(want);
      page.close();
    }
    await until(() => p.watching === 0 && p.viewers.size === 0);
  });

  test("a long history comes in parts, the newest of it", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi();
    for (let i = 0; i < 500; i++) p.item({ kind: "text", text: `${i} ${"x".repeat(10_000)}` });
    const page = await ada.page(rowOf(p));
    await until(() => page.of("snap").at(-1)?.last);
    expect(page.of("snap").every((x) => x.more && x.items.length > 0)).toBe(true);
    expect(page.items.at(-1)!.text).toStartWith("499 ");
    expect(page.items.length).toBeGreaterThan(250);
    p.item({ kind: "text", text: "after" });
    await until(() => page.items.at(-1)!.text === "after");
    p.again([p.items[0]!]); // another branch
    p.add(p.items[0]!, " and on");
    await until(() => page.items.length === 1 && page.items[0]!.text.endsWith(" and on"));
  });
});

describe("a new computer", () => {
  const pc = (id: string, name = "PC") => ({ device: { id, name, os: "linux" } });
  const news = async (me: Person) => Object.fromEntries((await me.rows()).map((r) => [r.name, r.device.new]));

  test("is one for a day, for each person", async () => {
    const s = new Site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    await ada.pi("one", pc("a"));
    s.day = NEW_MS - 60_000;
    await ada.pi("two", pc("b"));
    await bo.pi("one", pc("a"));
    expect(await news(ada)).toEqual({ "Session one": true, "Session two": true });
    s.day = NEW_MS + 1000;
    expect(await news(ada)).toEqual({ "Session one": false, "Session two": true });
    expect(await news(bo)).toEqual({ "Session one": true });
  });

  test("isn't new any more once its person has opened a session of it, without writing", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const [a] = [await ada.pi("one", { ...pc("a"), allowed: true }), await ada.pi("two", pc("b"))];
    const beside = await ada.pi("beside", pc("a")), list = await ada.list();
    expect(await news(ada)).toEqual({ "Session one": true, "Session two": true, "Session beside": true });
    await ada.page(rowOf(a));
    expect(await news(ada)).toEqual({ "Session one": false, "Session two": true, "Session beside": false });
    await until(() => list.of("row").some((e) => e.row.id === rowOf(beside) && !e.row.device.new)); // open pages hear it for all of the computer
  });

  test("is known without rows too, until HIC is removed from it", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const a = await ada.pi("a", pc("a"));
    a.leave();
    await until(async () => (await ada.rows()).every((r) => !r.live));
    expect((await ada.ask("DELETE", `/api/remote/${rowOf(a)}`)).status).toBe(200);
    s.day = NEW_MS * 2;
    const again = await ada.pi("a", pc("a"));
    expect(await news(ada)).toEqual({ "Session a": false });
    expect((await s.key(ada.key, "/v1/remote/device?id=a")).status).toBe(200);
    await until(() => !again.live);
    await ada.pi("a", pc("a"));
    expect(await news(ada)).toEqual({ "Session a": true });
  });

});

describe("replies", () => {
  test("nothing goes to a pi that takes no replies, as the package before 1.1.0 without its code", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi();
    const id = rowOf(p);
    const commands = () => p.got.filter((m) => ["send", "answer", "stop"].includes(m.t)).length;
    for (const [what, body] of [["send", { text: "hi" }], ["answer", { item: "i1", choice: 0 }], ["stop", {}]] as const) expect((await post(ada, id, what, body)).status).toBe(403);
    expect(commands()).toBe(0);
    const page = await ada.page(id);
    await until(() => page.of("snap").length);
    p.allowed = true;
    p.say({ t: "replies", allowed: true });
    await until(() => page.of("replies").at(-1)?.allowed === true);
    expect((await post(ada, id, "send", { text: "hi" })).body).toEqual({ ok: true });
    await until(() => page.items.at(-1)?.text === "hi");
    expect(page.items.at(-1)).toMatchObject({ kind: "user", from: "hic" });
    p.say({ t: "replies", allowed: false }); // taken back
    await until(() => page.of("replies").at(-1)?.allowed === false);
    expect((await post(ada, id, "send", { text: "hi" })).status).toBe(403);
  });

  test("pi can ask how far away we are, and an old one's ping stays without an answer", async () => {
    const s = new Site();
    const p = await s.person("Ada").pi();
    const pongs = () => p.got.filter((m) => m.t === "pong");
    p.say({ t: "ping" });
    p.say({ t: "ping", n: 7 });
    await until(() => pongs().length);
    p.say({ t: "ping", n: "<b>" });
    await until(() => pongs().length === 2);
    expect(pongs()).toEqual([{ t: "pong", n: 7 }, { t: "pong" }]);
  });

  test("a session gets another name in pi, and then here", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const [p, old] = [await ada.pi("one", { allowed: true }), await ada.pi("two", { allowed: true, can: [] })];
    const list = await ada.list();
    await until(() => list.of("rows").length);
    expect((await post(ada, rowOf(p), "name", { name: "  Fix\nthe login\u202e " })).body).toEqual({ ok: true });
    await until(() => list.of("row").at(-1)?.row.name === "Fix the login");
    for (const name of ["", "  ", 5]) expect((await post(ada, rowOf(p), "name", { name })).status).toBe(400);
    const r = await post(ada, rowOf(old), "name", { name: "x" });
    expect([r.status, r.body.error.message]).toEqual([409, "To rename it from here, update HIC on Fake PC: run the command in Settings > API keys there again."]);
    expect(old.got.some((m) => m.t === "name")).toBe(false);
    p.leave();
    await until(async () => !(await ada.rows()).find((x) => x.id === rowOf(p))!.live);
    expect((await ada.rows()).find((x) => x.id === rowOf(p))!.name).toBe("Fix the login");
  });

  test("slash commands: an open page gets the list, pi does them, and the page hears that no message comes of it", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { allowed: true });
    const id = rowOf(p);
    const page = await ada.page(id);
    await until(() => page.of("commands").length);
    expect(page.of("commands")[0]!.list[1]).toEqual({ name: "thinking", kind: "pi", about: "How much the model thinks", takes: "level", needs: true, now: "medium", options: ["off", "minimal", "low", "medium", "high"].map((value) => ({ value })) });
    expect((await post(ada, id, "send", { text: "/thinking high" })).body).toEqual({ ok: true, ran: true });
    await until(() => page.of("facts").at(-1)?.level === "high" && page.of("commands").at(-1)!.list[1].now === "high");
    const no = await post(ada, id, "send", { text: "/settings" });
    expect([no.status, no.body.error.message]).toEqual([409, "This command only works in pi itself, on the computer."]);
    expect((await post(ada, id, "send", { text: "/compact" })).body).toEqual({ ok: true, ran: true });
    await until(() => page.of("state").some((x) => x.state === "working" && x.room === true));
    await until(() => page.of("state").at(-1)!.state === "idle");
    expect(page.of("state").at(-1)!.room).toBeUndefined();
    expect((await post(ada, id, "send", { text: "/review it" })).body).toEqual({ ok: true });
    expect(p.items.filter((i) => i.kind === "user").map((i) => i.text)).toEqual(["/review it"]);
    // Wrong ones are left out, and nothing is made to look like something else.
    p.say({ t: "commands", list: [null, { name: "a b", kind: "pi" }, { name: "x\u202e", kind: "pi" }, { name: "x", kind: "?" }, { name: "ok", kind: "prompt", about: "a\nb", more: 1, options: [5, { value: "" }, { value: "v", label: 5 }] }] });
    await until(() => page.of("commands").at(-1)!.list.length === 1);
    expect(page.of("commands").at(-1)).toEqual({ list: [{ name: "ok", kind: "prompt", about: "a b", options: [{ value: "v" }] }] });
    p.say({ t: "commands", list: [{ name: "model", kind: "pi", options: Array.from({ length: 1200 }, (_, i) => ({ value: `a/${i}` })) }] });
    await until(() => page.of("commands").at(-1)!.list[0].name === "model");
    expect(page.of("commands").at(-1)!.list[0].options.length).toBe(1000);
  });

  test("/new: the row says which one it was begun from, but only one of the same person and computer", async () => {
    const s = new Site();
    const [ada, bob] = [s.person("Ada"), s.person("Bob")];
    const p = await ada.pi("one", { allowed: true });
    const page = await ada.page(rowOf(p));
    expect((await post(ada, rowOf(p), "send", { text: "/new" })).body).toEqual({ ok: true, ran: true });
    await until(() => page.of("gone").at(-1)?.why === "new");
    await until(() => p.next?.live);
    pis.add(p.next!);
    const row = async (me: Person, id: string) => (await me.rows()).find((r) => r.id === id)!;
    expect(await row(ada, rowOf(p.next!))).toMatchObject({ live: true, after: rowOf(p) });
    const other = await bob.pi("two", { allowed: true, session: { id: "two", name: "", folder: "", after: "one" } });
    const wrong = await ada.pi("three", { allowed: true, session: { id: "three", name: "", folder: "", after: "nope" } });
    expect([(await row(bob, rowOf(other))).after, (await row(ada, rowOf(wrong))).after]).toEqual([undefined, undefined]);
  });

  const dev = { command: "npm run\tdev\u202e", state: "running" as const, started: Date.now() - 5000, out: "ready\n" };
  test("interrupted for a message that waits: it's read at once, and an older package says what to do", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const [p, old] = [await ada.pi("one", { allowed: true, pace: 1 }), await ada.pi("two", { allowed: true, can: ["name"] })];
    let over = "";
    p.onSend = (t) => void (over = t);
    const work = p.turn(() => p.wait(60_000));
    expect((await post(ada, rowOf(p), "send", { text: "read this later" })).body).toEqual({ ok: true });
    expect([p.items.some((i) => i.text === "read this later"), over]).toEqual([false, ""]);
    // A page that is opened now knows of it.
    const page = await ada.page(rowOf(p));
    await until(() => page.of("waits").length);
    expect(page.of("waits").at(-1)).toEqual({ list: [{ text: "read this later" }] });
    expect((await post(ada, rowOf(p), "interrupt")).body).toEqual({ ok: true });
    await work;
    expect([p.items.at(-1)!.text, over]).toEqual(["read this later", "read this later"]);
    await until(() => page.of("waits").at(-1)!.list.length === 0);
    p.say({ t: "waits", list: [null, { text: 5 }, { text: "a", files: ["b\nc", 5], more: 1 }] });
    await until(() => page.of("waits").at(-1)!.list.length === 1);
    expect(page.of("waits").at(-1)).toEqual({ list: [{ text: "a", files: ["b c"] }] });
    const r = await post(ada, rowOf(old), "interrupt");
    expect([r.status, old.got.some((m) => m.t === "interrupt")]).toEqual([409, false]);
    expect(r.body.error.message).toContain("can't be interrupted from here");
  });

  test("the to-do list goes to an open page, only what it can show", async () => {
    const ada = new Site().person("Ada");
    const p = await ada.pi("one", { allowed: true });
    const page = await ada.page(rowOf(p));
    await until(() => page.of("todos").length);
    expect(page.of("todos")).toEqual([{ list: [] }]);
    p.todo([{ text: "Fix <b>\n it", now: "Fixing it", state: "now", more: 1 }, { text: "Test it", state: "open", why: "no" } as never, { text: "Ship it", state: "blocked", why: "Waiting for\n you" } as never, { text: " ", state: "open" }, { text: "x", state: "later" }, 7 as never, { text: 5, state: "done" }]);
    await until(() => page.of("todos").length === 2);
    expect(page.of("todos")[1]).toEqual({ list: [{ text: "Fix <b> it", now: "Fixing it", state: "now" }, { text: "Test it", state: "open" }, { text: "Ship it", state: "blocked", why: "Waiting for you" }] });
    p.say({ t: "todos", list: Array(80).fill({ text: "y".repeat(500), state: "done" }) });
    await until(() => page.of("todos").length === 3);
    const { list } = page.of("todos")[2]!;
    expect([list.length, list[0].text.length]).toEqual([50, 300]);
  });

  test("commands in the background: how many is in the row, which are told to an open page, what one writes only to who looks", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const [p, old] = [await ada.pi("one", { allowed: true }), await ada.pi("two", { allowed: true, can: ["name"] })];
    const id = rowOf(p);
    const running = async (row: string) => (await ada.rows()).find((r) => r.id === row)!.running;
    expect([await running(id), await running(rowOf(old))]).toEqual([0, null]);
    const one = p.program({ ...dev });
    await until(async () => (await running(id)) === 1);
    const page = await ada.page(id);
    await until(() => page.of("programs").length);
    expect(page.of("programs")).toEqual([{ list: [{ id: "bg-1", command: "npm run\tdev", state: "running", ms: expect.any(Number) }] }]);
    p.program({ ...dev, state: "failed", code: 3 });
    await until(() => page.of("programs").at(-1)!.list.length === 2);
    expect(page.of("programs").at(-1)!.list[1]).toMatchObject({ id: "bg-2", state: "failed", code: 3 });
    // Wrong ones are left out.
    p.say({ t: "programs", list: [null, 5, { id: "x" }, { id: "a\u0000", state: "running" }, { id: "y", state: "<b>" }, { id: "ok", state: "done", ms: -1, code: "1", pid: 7, command: 5, monitor: 1 }, { id: "m", state: "running", ms: 1, command: "x", monitor: true }] });
    await until(() => page.of("programs").length === 3);
    expect(page.of("programs").at(-1)).toEqual({ list: [{ id: "ok", command: "", state: "done", ms: 0 }, { id: "m", command: "x", state: "running", ms: 1, monitor: true }] });

    const look = await ada.output(id, "bg-1");
    await until(() => look.of("out").length);
    p.writes(one, "GET /<b>\n");
    await until(() => look.of("out").length === 2);
    expect(look.of("out")).toEqual([{ text: "ready\n", fresh: true }, { text: "GET /<b>\n" }]);
    expect(page.events.some((e) => e.event === "out")).toBe(false);
    look.close();
    await until(() => p.looks.size === 0);
    const none = await ada.output(id, "bg-9");
    await until(() => none.ended);
    expect(none.events).toEqual([{ event: "gone", data: {} }]);
    // The connection breaks off: the stream ends, and nobody looks any more until the page asks again.
    const cut = await ada.output(id, "bg-1");
    await until(() => cut.of("out").length);
    p.drop();
    await until(() => cut.ended);
    expect(await running(id)).toBe(null);
    await until(() => ada.output(id, "bg-1").then(() => false, (e: Error) => e.message === "409"));
    await p.connect();
    expect(await running(id)).toBe(1);
    const again = await ada.output(id, "bg-1");
    await until(() => again.of("out").length);
    expect(again.of("out")[0]!.text).toBe("ready\nGET /<b>\n");
    expect(JSON.stringify(s.rows())).not.toMatch(/npm|ready/);
  });

  test("only the owner sees and ends them, by the name that pi gave, and an old package isn't asked", async () => {
    const s = new Site();
    const [ada, eve] = [s.person("Ada"), s.person("Eve", "admin")];
    const [p, old] = [await ada.pi("one", { allowed: true }), await ada.pi("two", { allowed: true, can: ["name"] })];
    const id = rowOf(p);
    p.program({ ...dev });
    p.program({ ...dev, stays: true });
    expect((await post(eve, id, "end", { program: "bg-1" })).status).toBe(404);
    expect((await eve.ask("GET", `/api/remote/${id}/output?program=bg-1`)).status).toBe(404);
    expect(p.got.some((m) => m.t === "end" || m.t === "look")).toBe(false);
    for (const program of [undefined, "", 12, "a\nb", "x".repeat(41), { id: "bg-1" }]) expect((await post(ada, id, "end", { program })).status).toBe(400);
    expect((await ada.ask("GET", `/api/remote/${id}/output`)).status).toBe(400);
    const said = async (row: string, program: string) => { const r = await post(ada, row, "end", { program }); return [r.status, r.body.error?.message]; };
    expect(await said(id, "bg-7")).toEqual([409, "This command isn't there any more."]);
    expect(await said(id, "bg-2")).toEqual([409, "It couldn't be stopped. Look at it on the computer."]);
    expect(await said(rowOf(old), "bg-1")).toEqual([409, "This command isn't there any more."]);
    expect((await ada.ask("GET", `/api/remote/${rowOf(old)}/output?program=bg-1`)).status).toBe(409);
    expect(await said(id, "bg-1")).toEqual([200, undefined]);
    expect([p.programs[0]!.state, old.got.some((m) => m.t === "end" || m.t === "look")]).toEqual(["stopped", false]);
  });

  test("subagents: an open page is told of them, what one does goes only to who looks, and nothing is kept", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { allowed: true });
    const id = rowOf(p);
    const one = p.helper({ task: "Read the\n secret plan", state: "running", call: "i7", name: "reviewer" });
    p.does(one, { kind: "user", text: "Read the secret plan", images: 0, from: "pi" });
    p.helper({ task: "Wait", state: "waiting" });
    await until(async () => (await ada.rows())[0]!.running === 2);
    const page = await ada.page(id);
    await until(() => page.of("agents").length);
    const [first, second] = page.of("agents")[0]!.list;
    expect(first).toEqual({ id: "a1", name: "reviewer", task: "Read the secret plan", state: "running", ms: expect.any(Number), steps: 0, tokens: 0, model: "Example Nano", level: "high", call: "i7", tells: true });
    expect(second).toEqual({ id: "a2", task: "Wait", state: "waiting", ms: 0, steps: 0, tokens: 0, model: "Example Nano", level: "high", tells: true });

    const look = await ada.agent(id, "a1");
    await until(() => look.of("agent").length);
    p.does(one, { kind: "tool", tool: "read", name: "read", what: "plan.md", state: "running" });
    await until(() => look.of("agent").length === 2);
    expect(look.of("agent").map((e) => e.items.map((i: Json) => i.kind))).toEqual([["user"], ["user", "tool"]]);
    expect(page.events.some((e) => e.event === "agent")).toBe(false);
    // What isn't a list of steps, or is for a command, says nothing.
    const [to] = p.looks.keys();
    p.say({ t: "agent", to, items: "x" });
    p.say({ t: "out", to, text: "x" });
    p.say({ t: "agent", to: "another", items: [] });
    p.say({ t: "agent", to, items: [], cut: true });
    await until(() => look.of("agent").length === 3);
    expect(look.of("agent")[2]).toEqual({ items: [], cut: true });
    expect(look.events.length).toBe(3);
    look.close();
    await until(() => p.looks.size === 0);
    const none = await ada.agent(id, "a9");
    await until(() => none.ended);
    expect(none.events).toEqual([{ event: "gone", data: {} }]);
    // The connection breaks off: so does the stream.
    const cut = await ada.agent(id, "a1");
    await until(() => cut.of("agent").length);
    p.drop();
    await until(() => cut.ended);
    expect(JSON.stringify(s.rows())).not.toMatch(/plan|reviewer/);
  });

  test("scheduled jobs: an open page is told of them, only the owner removes one, and nothing is kept", async () => {
    const s = new Site();
    const [ada, eve] = [s.person("Ada"), s.person("Eve", "admin")];
    const [p, old, closed] = [await ada.pi("one", { allowed: true }), await ada.pi("two", { allowed: true, can: ["name", "programs", "agents"] }), await ada.pi("three")];
    const id = rowOf(p);
    for (const x of [p, closed]) x.job({ name: "Watch the\n secret build", when: "every 10 minutes", where: "branch", state: "waiting", at: Date.now() + 60_000, runs: 3, most: 10, last: { at: Date.now() - 5000, end: "nothing", line: "still runs" } });
    const page = await ada.page(id);
    await until(() => page.of("jobs").length);
    expect(page.of("jobs")[0]!.list).toEqual([{ id: "j1", name: "Watch the secret build", when: "every 10 minutes", where: "branch", state: "waiting", next: expect.any(Number), runs: 3, most: 10, last: { ago: expect.any(Number), end: "nothing", line: "still runs" } }]);
    expect((await ada.rows()).find((r) => r.id === id)!.running).toBe(0); // it isn't at work
    const said = async (row: string, job: unknown, who = ada) => { const r = await post(who, row, "end", { job }); return [r.status, r.body.error?.message]; };
    expect([(await said(id, "j1", eve))[0], (await said(rowOf(closed), "j1"))[0]]).toEqual([404, 403]);
    for (const job of [null, "", 12, "a\nb", "x".repeat(41), { id: "j1" }]) expect((await said(id, job))[0]).toBe(400);
    expect(await said(id, "j7")).toEqual([409, "This job isn't there any more."]);
    expect(await said(id, "j1")).toEqual([200, undefined]);
    expect(p.got.at(-1)).toEqual({ t: "end", id: expect.any(String), program: "j1" });
    await until(() => page.of("jobs").at(-1)!.list.length === 0);
    // A package without them isn't asked or believed.
    const other = await ada.page(rowOf(old));
    expect(await said(rowOf(old), "j1")).toEqual([409, "This job isn't there any more."]);
    old.say({ t: "jobs", list: [{ id: "j1", state: "waiting" }] });
    old.say({ t: "waits", list: [] });
    await until(() => other.of("waits").length >= 2);
    expect([other.of("jobs"), "jobs" in other.of("replies")[0]!, old.got.some((m) => m.t === "end")]).toEqual([[], false, false]);
    expect(JSON.stringify(s.rows())).not.toMatch(/build|still runs/);
  });

  test("a workflow: an entry with its counts, and its tree only for who opens it, until it's stopped as a whole", async () => {
    const s = new Site();
    const [ada, eve] = [s.person("Ada"), s.person("Eve", "admin")];
    const p = await ada.pi("one", { allowed: true, pace: 0.02 });
    const id = rowOf(p);
    const page = await ada.page(id);
    p.flow("Read the secret plan", async (w) => {
      w.phase("Read");
      await w.pipeline(["a.ts", "b.ts"], (w, f, i) => w.agent(`Read ${f}`, i ? [["read", f, 1e7]] : [], i ? {} : { fails: "No answer" }), (w, f) => w.agent(`Check ${f}`));
      return "";
    });
    await until(() => page.of("agents").at(-1)?.list.some((h: Json) => h.flow?.failed === 1 && h.flow.running === 1));
    const { list } = page.of("agents").at(-1)!;
    expect(list.map((h: Json) => [h.id, h.workflow, h.state])).toEqual([["w1", undefined, "running"], ["a1", "w1", "failed"], ["a2", "w1", "running"]]);
    expect(list[0].flow).toEqual({ phase: "Read", total: 2, done: 0, failed: 1, running: 1, waiting: 0 });
    expect((await ada.rows())[0]!.running).toBe(1);
    const look = await ada.agent(id, "w1");
    await until(() => look.of("agent").length);
    const seen = look.of("agent")[0]!;
    expect(seen.tree.map((n: Json) => [n.id, n.parent, n.kind, n.title, n.state, n.step])).toEqual([
      ["n1", undefined, "phase", "Read", "running", undefined], ["n2", "n1", "pipeline", "", "running", undefined],
      ["n3", "n2", "item", "a.ts", "failed", 1], ["n5", "n3", "helper", "Read a.ts", "failed", 1], ["n4", "n2", "item", "b.ts", "running", 1], ["n6", "n4", "helper", "Read b.ts", "running", 1],
    ]);
    expect([seen.tree[1].steps, seen.tree[3].error, seen.tree[3].helper, seen.tree[5].now]).toEqual([2, "No answer", "a1", { tool: "read", what: "b.ts" }]);
    expect(page.events.some((e) => "tree" in e.data)).toBe(false);
    expect((await post(eve, id, "end", { agent: "w1" })).status).toBe(404);
    expect((await eve.ask("GET", `/api/remote/${id}/agent?agent=w1`)).status).toBe(404);
    expect((await post(ada, id, "end", { agent: "w1" })).status).toBe(200);
    expect([p.flows[0]!.state, p.helpers.map((h) => h.state)]).toEqual(["stopped", ["failed", "stopped"]]);
    expect(JSON.stringify(s.rows())).not.toMatch(/plan|a\.ts/);
  });

  test("only the owner sees and stops subagents, and a package without them isn't asked or believed", async () => {
    const s = new Site();
    const [ada, eve] = [s.person("Ada"), s.person("Eve", "admin")];
    const [p, old, closed] = [await ada.pi("one", { allowed: true }), await ada.pi("two", { allowed: true, can: ["name", "programs"] }), await ada.pi("three")];
    const id = rowOf(p);
    for (const x of [p, closed]) for (const state of ["running", "waiting"] as const) x.helper({ task: "x", state });
    expect((await post(eve, id, "end", { agent: "a1" })).status).toBe(404);
    expect((await eve.ask("GET", `/api/remote/${id}/agent?agent=a1`)).status).toBe(404);
    for (const agent of [null, "", 12, "a\nb", "x".repeat(41), { id: "a1" }]) expect((await post(ada, id, "end", { agent })).status).toBe(400);
    expect((await ada.ask("GET", `/api/remote/${id}/agent`)).status).toBe(400);
    expect((await post(ada, rowOf(closed), "end", { agent: "a1" })).status).toBe(403); // replies are off there
    const said = async (row: string, agent: string) => { const r = await post(ada, row, "end", { agent }); return [r.status, r.body.error?.message]; };
    expect(await said(id, "a7")).toEqual([409, "This subagent isn't there any more."]);
    expect(await said(rowOf(old), "a1")).toEqual([409, "This subagent isn't there any more."]);
    expect((await ada.ask("GET", `/api/remote/${rowOf(old)}/agent?agent=a1`)).status).toBe(409);
    expect([await said(id, "a1"), await said(id, "a2")]).toEqual([[200, undefined], [200, undefined]]);
    expect([p, closed].map((x) => x.helpers.map((h) => h.state))).toEqual([["stopped", "stopped"], ["running", "waiting"]]);
    const page = await ada.page(rowOf(old));
    old.say({ t: "agents", list: [{ id: "a1", state: "running" }] });
    old.say({ t: "waits", list: [] });
    await until(() => page.of("waits").length >= 2);
    expect(page.of("agents")).toEqual([]);
    expect("agents" in page.of("replies")[0]!).toBe(false);
    expect(old.got.some((m) => m.t === "end" || m.t === "look")).toBe(false);
  });

  test("a subagent at work can be written to: it waits as an item at the end, and is one of the others once it's read", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { allowed: true, pace: 0.02 });
    const id = rowOf(p);
    const h = p.helper({ task: "Read the plan", state: "running" });
    p.does(h, { kind: "user", text: "Read the plan", images: 0, from: "pi" });
    const look = await ada.agent(id, "a1");
    expect((await post(ada, id, "tell", { agent: "a1", text: " look at secret.ts, too\n" })).body).toEqual({ ok: true });
    expect(p.got.at(-1)).toEqual({ t: "tell", id: expect.any(String), program: "a1", text: " look at secret.ts, too\n" });
    const last = () => look.of("agent").at(-1)?.items as Json[];
    await until(() => last()?.length === 2);
    expect(last()[1]).toEqual({ kind: "user", id: expect.any(String), at: expect.any(Number), text: " look at secret.ts, too\n", images: 0, from: "hic", waits: true });
    p.does(h, { kind: "tool", tool: "read", name: "read", what: "plan.md", state: "ok" });
    await until(() => last().length === 3);
    expect(last().map((i) => i.waits)).toEqual([undefined, undefined, true]);
    const waited = last()[2]!.id;
    expect(p.readsTold(h)).toBe(true);
    await until(() => last().every((i) => !i.waits));
    expect([last().map((i) => i.kind), last()[2]!.from, last()[2]!.id === waited]).toEqual([["user", "tool", "user"], "hic", false]);
    // One of a workflow too, by its own id. The workflow itself reads nothing.
    p.flow("Read all plans", (w) => w.agent("Read b.md", [["read", "b.md", 1e7]]).then(() => ""));
    await until(() => p.helpers.length === 2);
    expect((await post(ada, id, "tell", { agent: "a2", text: "x" })).status).toBe(200);
    expect((await post(ada, id, "tell", { agent: "w1", text: "x" })).body.error.message).toBe("This subagent isn't there any more.");
    expect(JSON.stringify(s.rows())).not.toMatch(/secret|plan/);
  });

  test("one that is ready is said so and goes on with a message; a step can be cut off for one; an older package isn't asked", async () => {
    const s = new Site();
    const [ada, eve] = [s.person("Ada"), s.person("Eve", "admin")];
    const [p, old] = [await ada.pi("one", { allowed: true, pace: 0.02 }), await ada.pi("two", { allowed: true, can: ["name", "agents", "steer"] })];
    const id = rowOf(p);
    const page = await ada.page(id);
    const h = p.helper({ task: "Learn it", state: "done", ready: true, keep: true });
    p.does(h, { kind: "user", text: "Learn it", images: 0, from: "pi", by: "agent" });
    const list = () => page.of("agents").at(-1)?.list as Json[];
    await until(() => list()?.[0]?.ready);
    expect(list()[0]).toMatchObject({ id: "a1", state: "done", ready: true, tells: true });
    const look = await ada.agent(id, "a1");
    const last = () => look.of("agent").at(-1)?.items as Json[];
    expect((await post(ada, id, "tell", { agent: "a1", text: "Why?" })).status).toBe(200);
    await until(() => p.helpers[0]!.ready && last()?.at(-1)?.kind === "text");
    expect(last().filter((i) => i.kind === "user").map((i) => [i.text, i.by, i.from])).toEqual([["Learn it", "agent", "pi"], ["Why?", undefined, "hic"]]);
    // Only done ones are ready, and only plain words are believed.
    p.say({ t: "agents", list: [{ id: "a1", state: "running", ready: true, tells: "yes" }] });
    await until(() => list()[0]!.state === "running" && !list()[0]!.tells);
    expect(list()[0]!.ready).toBeUndefined();

    const slow = p.helper({ task: "Build", state: "waiting" });
    void p.works(slow, [["run", "sleep 600", 1e9]], () => false);
    await until(() => slow.now);
    p.tells(slow, "Leave out the tests");
    expect((await post(eve, id, "interrupt", { agent: "a2" })).status).toBe(404);
    for (const agent of [null, "", 12, { id: "a2" }]) expect((await post(ada, id, "interrupt", { agent })).status).toBe(400);
    expect(slow.state).toBe("running");
    expect((await post(ada, id, "interrupt", { agent: "a2" })).body).toEqual({ ok: true });
    expect(p.got.at(-1)).toEqual({ t: "tell", id: expect.any(String), program: "a2", interrupt: true });
    await until(() => slow.state === "done");
    expect(slow.items.map((i) => [i.kind, i.state])).toEqual([["user", undefined], ["tool", "error"], ["user", undefined], ["text", undefined]]);
    expect((await post(ada, id, "interrupt", { agent: "a9" })).body.error.message).toBe("This subagent isn't there any more.");
    // pi itself would be interrupted by an older one.
    old.helper({ task: "x", state: "running" });
    const r = await post(ada, rowOf(old), "interrupt", { agent: "a1" });
    expect([r.status, old.got.some((m) => m.t === "interrupt" || m.t === "tell")]).toEqual([409, false]);
    expect(r.body.error.message).toStartWith("To interrupt a subagent from here, update HIC on");
  });

  test("only the owner writes to subagents, where replies are on and the package can; and why it isn't taken is said", async () => {
    const s = new Site();
    const [ada, eve] = [s.person("Ada"), s.person("Eve", "admin")];
    const [p, old, closed] = [await ada.pi("one", { allowed: true }), await ada.pi("two", { allowed: true, can: ["name", "agents"] }), await ada.pi("three")];
    const id = rowOf(p);
    for (const x of [p, old, closed]) x.helper({ task: "x", state: "waiting" });
    const tell = async (row: string, body: object, who = ada) => { const r = await post(who, row, "tell", body); return [r.status, r.body.error?.message]; };
    const hello = { agent: "a1", text: "hello" };
    expect((await tell(id, hello, eve))[0]).toBe(404);
    expect(await tell(rowOf(closed), hello)).toEqual([403, "Replies are off on this computer."]);
    expect(await tell(rowOf(old), hello)).toEqual([409, "To write to a subagent from here, update HIC on Fake PC: run the command in Settings > API keys there again, then type /reload in pi."]);
    for (const agent of [undefined, null, "", 12, "a\nb", "x".repeat(41), { id: "a1" }]) expect((await tell(id, { ...hello, agent }))[0]).toBe(400);
    for (const text of [undefined, null, "", " \n", 5, ["x"]]) expect((await tell(id, { ...hello, text }))[0]).toBe(400);
    expect((await tell(id, { ...hello, text: "x".repeat(64_001) }))[0]).toBe(413);
    expect([p, old, closed].some((x) => x.got.some((m) => m.t === "tell"))).toBe(false);

    expect(await tell(id, { ...hello, agent: "a7" })).toEqual([409, "This subagent isn't there any more."]);
    for (let i = 0; i < 10; i++) expect((await tell(id, hello))[0]).toBe(200);
    expect(await tell(id, hello)).toEqual([409, "This subagent hasn't read your last messages yet. Try again in a moment."]);
    p.helper(p.helpers[0]!, { state: "stopping" });
    expect(await tell(id, hello)).toEqual([409, "This subagent takes no messages any more, or is being stopped."]);
    p["hear"] = (m: Json) => p.say({ t: "ack", id: m.id, ok: false, why: m.text });
    for (const [why, message] of [["empty", "The message is empty."], ["long", "The message is too long."], ["<b>x</b>", "pi didn't take this."]] as const) expect(await tell(id, { agent: "a1", text: why })).toEqual([409, message]);
    p.leave();
    await until(async () => (await tell(id, hello))[1] === "This session isn't connected right now.");
  });

  test("looks at subagents count with those at commands", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { allowed: true });
    p.program({ ...dev });
    p.helper({ task: "x", state: "running" });
    const looks = await Promise.all(Array.from({ length: MAX_LOOKS }, (_, i) => (i % 2 ? ada.output(rowOf(p), "bg-1") : ada.agent(rowOf(p), "a1"))));
    expect((await ada.ask("GET", `/api/remote/${rowOf(p)}/agent?agent=a1`)).status).toBe(429);
    for (const l of looks) l.close();
    await until(() => p.looks.size === 0);
  });

  test("at most 8 look at one session's commands; a page that doesn't read begins again with the end", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { allowed: true });
    const id = rowOf(p);
    const one = p.program({ ...dev });
    const looks = await Promise.all(Array.from({ length: MAX_LOOKS }, () => ada.output(id, "bg-1")));
    await until(() => looks.every((l) => l.of("out").length));
    expect((await ada.ask("GET", `/api/remote/${id}/output?program=bg-1`)).status).toBe(429);
    for (const l of looks) l.close();
    await until(() => p.looks.size === 0);
    let clock = 0;
    for (const { conn } of s.app.remote["rooms"].values()) (conn as any).meter = new Meter(() => (clock += 1000)); // as if it took minutes
    const { hostname, port } = new URL(s.base);
    let text = "";
    const slow = await Bun.connect({ hostname, port: Number(port), socket: { data: (_s, d) => void (text += d.toString("latin1")) } });
    slow.pause();
    slow.write(`GET /api/remote/${id}/output?program=bg-1 HTTP/1.1\r\nHost: ${hostname}:${port}\r\nCookie: chat-session=${s.app.accounts.startSession(ada.id)}\r\n\r\n`);
    await until(() => p.looks.size === 1);
    const [first] = p.looks.keys();
    for (let i = 0; i < 200 && p.looks.has(first!); i++) { p.writes(one, "x".repeat(100_000)); await Bun.sleep(1); }
    expect(p.looks.has(first!)).toBe(false);
    expect(s.app.remote.unread).toBeLessThan(1024);
    slow.resume();
    await until(() => p.looks.size === 1);
    p.writes(one, "the end");
    await until(() => text.includes("the end"));
    slow.end();
    await until(() => p.looks.size === 0);
    expect(s.app.remote.unread).toBe(0);
  }, 20_000);

  test("a question is answered by choice or in words, and what runs can be stopped", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { allowed: true, pace: 1 });
    const id = rowOf(p);
    let got = "";
    void p.turn(async () => { got = `${await p.ask("Which?", ["A", "B"])} ${await p.ask("Name?", [], true)}`; await p.wait(60_000); });
    const q = p.items[0]!.id;
    expect((await post(ada, id, "answer", { item: "nothing", choice: 1 })).body.error.message).toBe("This question isn't open any more.");
    for (const body of [{ item: q, choice: -1 }, { item: q, choice: "B" }, { item: q }, { choice: 1 }, { item: "\u0000", choice: 1 }, { item: q, text: " " }]) expect((await post(ada, id, "answer", body)).status).toBe(400);
    expect((await post(ada, id, "answer", { item: q, choice: 1 })).status).toBe(200);
    await until(() => p.items.length === 2);
    expect((await post(ada, id, "answer", { item: p.items[1]!.id, text: "notes" })).status).toBe(200);
    await until(() => got === "B notes");
    const hear = p["hear"].bind(p);
    for (const [why, status, message] of [["permission", 403, "Replies are off on this computer."], ["model", 409, "No model is chosen in pi. Choose one there first."], ["busy", 409, "Too many messages are waiting in pi already. Try again in a moment."], ["<b>Your password?</b>", 409, "pi didn't take this."], ["constructor", 409, "pi didn't take this."]] as const) {
      p["hear"] = (m: Json) => p.say({ t: "ack", id: m.id, ok: false, why });
      const r = await post(ada, id, "stop");
      expect([r.status, r.body.error.message]).toEqual([status, message]);
    }
    p["hear"] = hear;
    expect((await post(ada, id, "stop")).status).toBe(200);
    await Bun.sleep(5);
    p.o.pace = 0;
    expect((await post(ada, id, "send", { text: "x".repeat(64_001) })).status).toBe(413);
    expect((await post(ada, id, "send", { text: "  " })).status).toBe(400);
  });

  test("a question that can't be seen whole isn't answered from here: not by us, and not if pi says so", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { allowed: true });
    const id = rowOf(p);
    const text = "Part of this question is only shown on the computer. Answer it there.";
    const refused = async (body: object) => { const r = await post(ada, id, "answer", body); expect([r.status, r.body.error?.message]).toEqual([409, text]); };
    const old = p.item({ kind: "question", title: "Go\u202e on?", options: ["Yes"], input: true });
    const page = await ada.page(id);
    await until(() => page.items.length === 1);
    expect(page.items[0]).toMatchObject({ title: "Go on?", options: [], input: false, there: true });
    const live = p.item({ kind: "question", title: "And now?", options: [], input: false, there: true });
    p.is("question");
    await until(() => page.items.length === 2 && page.of("state").at(-1)!.state === "question");
    const answers = () => p.got.filter((m) => m.t === "answer").length;
    for (const q of [old, live]) for (const a of [{ choice: 0 }, { text: "yes" }]) await refused({ item: q.id, ...a });
    expect(answers()).toBe(0);
    // Whole after all: pi is asked, and has the last word.
    p.item({ ...live, there: undefined, options: ["Yes"] });
    await until(() => page.items[1]!.options.length === 1);
    p["hear"] = (m: Json) => p.say({ t: "ack", id: m.id, ok: false, why: "there" });
    await refused({ item: live.id, choice: 0 });
    expect(answers()).toBe(1);
  });

  test("no answer, a broken connection, too many: the page is told", async () => {
    const s = new Site({ answerMs: 60 });
    const ada = s.person("Ada");
    const p = await ada.pi("one", { allowed: true });
    p["hear"] = () => {};
    expect((await post(ada, rowOf(p), "send", { text: "hi" })).status).toBe(504);
    const many = await Promise.all(Array.from({ length: 25 }, () => post(ada, rowOf(p), "send", { text: "hi" })));
    expect(many.map((r) => r.status).sort()).toEqual([...Array(5).fill(429), ...Array(20).fill(504)]);
    const slow = new Site();
    const bo = slow.person("Bo");
    const q = await bo.pi("one", { allowed: true });
    q["hear"] = (m: Json) => m.t === "send" && q.drop();
    const r = await post(bo, rowOf(q), "send", { text: "hi" });
    expect([r.status, r.body.error.message]).toEqual([409, "The connection to the computer broke off. This may not have arrived."]);
  });
});

describe("ending it", () => {
  test("from the page, also when pi doesn't leave, and without permission", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    for (const deaf of [false, true]) {
      const p = await ada.pi();
      const page = await ada.page(rowOf(p));
      if (deaf) p["hear"] = () => {};
      expect((await post(ada, rowOf(p), "off")).body).toEqual({ ok: true });
      await until(() => page.ended);
      expect(page.of("gone")).toEqual([{ why: "off" }]);
      if (deaf) await until(() => p.got.at(-1)?.t === "no" && p.got.at(-1)?.code === "off");
      expect((await ada.rows()).map((r) => r.live)).toEqual([false]);
    }
  });

  test("a live row can't be removed; removing HIC from a computer ends its sessions and removes its rows, and only its own", async () => {
    const s = new Site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const pc = { id: "the-pc", name: "PC", os: "linux" };
    const [one, two, laptop, theirs] = [await ada.pi("one", { device: pc }), await ada.pi("two", { device: pc }), await ada.pi("three"), await bo.pi("one", { device: pc })];
    expect((await ada.ask("DELETE", `/api/remote/${rowOf(one)}`)).status).toBe(409);
    two.leave();
    await until(async () => (await ada.rows()).filter((r) => r.live).length === 2);
    const device = (await ada.rows()).find((r) => r.id === rowOf(one))!.device.id;
    expect((await ada.ask("DELETE", `/api/remote/devices/${device}`)).status).toBe(200); // the gray ones
    expect((await ada.rows()).map((r) => r.id).sort()).toEqual([rowOf(one), rowOf(laptop)].sort());
    expect((await bo.ask("DELETE", `/api/remote/devices/${device}`)).status).toBe(404);
    const page = await ada.page(rowOf(one));
    expect((await s.key(ada.key, "/v1/remote/device")).status).toBe(400);
    expect((await s.key("sk-inf-wrong", "/v1/remote/device?id=the-pc")).status).toBe(401);
    expect((await s.key(ada.key, "/v1/remote/device?id=the-pc")).status).toBe(200);
    await until(() => page.ended && one.refused);
    expect([page.of("gone"), one.refused!.code, one.refused!.retry]).toEqual([[{ why: "removed" }], "off", undefined]);
    expect((await ada.rows()).map((r) => r.id)).toEqual([rowOf(laptop)]);
    expect((await bo.rows()).map((r) => [r.id, r.live])).toEqual([[rowOf(theirs), true]]);
  });
});

describe("only the owner", () => {
  test("sees a session: to others, admins too, it's the same as one that never was", async () => {
    const s = new Site();
    const [ada, bo, boss] = [s.person("Ada"), s.person("Bo"), s.person("Boss", "admin")];
    const p = await ada.pi("one", { allowed: true });
    const theirs = await bo.pi("one", { allowed: true }); // the same computer and session id
    expect(rowOf(theirs)).not.toBe(rowOf(p));
    const [a] = await ada.rows();
    expect((await bo.rows()).map((r) => r.id)).toEqual([rowOf(theirs)]);
    expect((await bo.rows())[0]!.device.id).not.toBe(a!.device.id);
    expect(await boss.rows()).toEqual([]);
    const list = await boss.list();
    const said = p.got.length;
    for (const who of [bo, boss]) {
      for (const [method, path, body] of [
        ["GET", "ID/stream"], ["POST", "ID/send", { text: "hi" }], ["POST", "ID/answer", { item: "i1", choice: 0 }],
        ["POST", "ID/stop", {}], ["POST", "ID/name", { name: "x" }], ["POST", "ID/off", {}], ["DELETE", "ID"], ["DELETE", `devices/${a!.device.id}`],
      ] as const) {
        const got = await who.ask(method, `/api/remote/${path.replace("ID", a!.id)}`, body);
        expect([path, got.status]).toEqual([path, 404]);
        expect(got.body).toEqual((await who.ask(method, `/api/remote/${path.replace("ID", "nothing").replace(a!.device.id, "nothing")}`, body)).body);
      }
    }
    p.is("working");
    await Bun.sleep(50);
    expect(list.of("row")).toEqual([]);
    expect(p.got.length).toBe(said);
    expect(p.live).toBe(true);
  });

  test("ids of another session lead nowhere: viewers and answers to commands", async () => {
    const s = new Site({ answerMs: 150 });
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const p = await ada.pi("one", { allowed: true });
    const evil = await bo.pi("one", { allowed: true });
    const hear = p["hear"].bind(p);
    p["hear"] = (m: Json) => (m.t === "open" ? p.viewers.add(m.viewer) : m.t === "send" ? undefined : hear(m)); // slow to answer
    const page = await ada.page(rowOf(p));
    await until(() => p.viewers.size);
    const [viewer] = p.viewers;
    evil.say({ t: "snap", to: viewer, n: 0, items: [{ id: "x", at: 1, kind: "text", text: "forged" }], more: false, last: true });
    const send = post(ada, rowOf(p), "send", { text: "hi" });
    await until(() => p.got.some((m) => m.t === "send"));
    evil.say({ t: "ack", id: p.got.find((m) => m.t === "send")!.id, ok: true });
    evil.say({ t: "item", item: { id: "x", at: 1, kind: "text", text: "forged" } });
    expect((await send).status).toBe(504);
    expect(page.of("snap")).toEqual([]);
    expect(page.of("item")).toEqual([]);
  });

  test("a key that stops working ends its connections at once, for good; another key's stay", async () => {
    const s = new Site();
    const boss = s.person("Boss", "admin");
    const ends: Record<string, (me: Person) => Promise<unknown>> = {
      delete: (me) => me.ask("DELETE", `/api/keys/${me.keyId}`),
      off: (me) => boss.ask("PATCH", `/api/admin/people/${me.id}/keys/${me.keyId}`, { off: true }),
      disable: (me) => boss.ask("PATCH", `/api/admin/people/${me.id}`, { disabled: true }),
      password: (me) => boss.ask("POST", `/api/admin/people/${me.id}/password`, {}),
      remove: (me) => boss.ask("DELETE", `/api/admin/people/${me.id}`),
    };
    const other = await boss.pi();
    for (const [what, end] of Object.entries(ends)) {
      const me = s.person(`Who ${what}`);
      const p = await me.pi();
      const page = await me.page(rowOf(p));
      const list = await me.list();
      expect((await end(me)) as Json).toMatchObject({ status: 200 });
      await until(() => p.refused, 1000);
      expect([what, p.refused!.code, p.refused!.retry]).toEqual([what, "key", undefined]);
      if (what !== "delete" && what !== "off") await until(() => page.ended && list.ended, 1000);
      p.refused = null;
      await p.connect();
      expect([what, p.refused!.code]).toEqual([what, "key"]);
    }
    expect(other.live).toBe(true);
    expect(s.rows().map((r) => r.user_id)).toHaveLength(5); // the removed person's went with them
  });

  test("a page ends with its sign-in, and the session goes on", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi();
    const [page, list] = [await ada.page(rowOf(p)), await ada.list()];
    await until(() => p.watching === 1);
    await ada.ask("POST", "/api/sign-out", {});
    await until(() => page.ended && list.ended && p.watching === 0);
    expect(p.live).toBe(true);
    expect((await ada.ask("GET", "/api/remote")).status).toBe(401);
  });

  test("the first message has to say who it is: wrong keys are slowed down, silence and nonsense end it", async () => {
    const s = new Site({ helloMs: 100 });
    const ada = s.person("Ada");
    const tries = [];
    for (let i = 0; i < 7; i++) tries.push((await ada.pi("one", { key: `sk-inf-${"A".repeat(43)}` })).refused!);
    expect(tries.map((t) => [t.code, t.retry !== undefined])).toEqual([...Array(5).fill(["key", false]), ...Array(2).fill(["busy", true])]);
    expect((await ada.pi()).live).toBe(true); // a right one isn't held up
    const socket = async (first?: string) => {
      const ws = new WebSocket(`${s.base.replace("http", "ws")}/v1/remote`);
      const got: string[] = [];
      ws.onmessage = (e) => got.push(String(e.data));
      await new Promise((r) => (ws.onopen = r));
      if (first !== undefined) ws.send(first);
      await new Promise((r) => (ws.onclose = r));
      return got;
    };
    const hello = { t: "hello", v: 1, key: ada.key, device: { id: "d", name: "D", os: "" }, session: { id: "s", name: "", folder: "" }, state: "idle", facts: {}, replies: false };
    for (const first of [undefined, "", "{", "[]", "null", JSON.stringify({ t: "state", state: "idle" }), JSON.stringify({ ...hello, key: undefined }), JSON.stringify({ ...hello, device: null }), JSON.stringify({ ...hello, session: { id: "a\nb" } }), JSON.stringify({ ...hello, device: { id: 5 } })]) expect(await socket(first)).toEqual([]);
    expect(JSON.parse((await socket(JSON.stringify({ ...hello, v: 2 })))[0]!)).toMatchObject({ t: "no", code: "version" });
    expect(s.rows()).toHaveLength(1);
    // Without a WebSocket, under another name, over http.
    expect((await s.key(ada.key, "/v1/remote", "GET")).status).toBe(426);
    const strict = new Site({}, { allowed_hosts: ["hic.example"], https: true });
    const upgrade = { connection: "upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" };
    expect((await fetch(`${strict.base}/v1/remote`, { headers: upgrade })).status).toBe(421);
    expect((await fetch(`${strict.base}/v1/remote`, { headers: { ...upgrade, host: "hic.example", "x-forwarded-proto": "http" } })).status).toBe(403);
  });
});

describe("the files of a session's folder", () => {
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3]);
  const setup = async (o: Partial<FakeOptions> = {}, times: Partial<Times> = {}) => {
    const s = new Site(times), ada = s.person("Ada"), pi = await ada.pi("one", o), id = rowOf(pi);
    pi.file("src/a.ts", "one\n");
    pi.file("p.png", PNG);
    const get = (me: Person, q: string) => me.raw(`/api/remote/${id}/picture?${q}`);
    return { s, ada, pi, id, get };
  };

  test("a folder, a text that changes, and why there's nothing to see; pi hears when nobody looks any more", async () => {
    const { ada, pi, id } = await setup();
    const top = await ada.file(id, ""), a = await ada.file(id, "src/a.ts"), none = await ada.file(id, "../x");
    await until(() => top.of("file").length && a.of("file").length && none.of("file").length);
    expect(top.of("file")[0]).toEqual({ folder: { list: [{ name: "src", dir: true }, { name: "p.png", size: 15 }] } });
    expect(a.of("file")[0]).toEqual({ text: { from: 0, del: 0, add: "one\n", size: 4, fresh: true, whole: true } });
    expect(none.of("file")[0]).toEqual({ none: { why: "outside" } });
    pi.file("src/a.ts", "one\ntwo\n");
    await until(() => a.of("file").length === 2);
    a.close();
    await until(() => pi.got.some((m) => m.t === "unlook"));
    pi.leave();
    await until(() => top.ended);
  });

  test("pictures of the folder and of the conversation, and nothing of them stays", async () => {
    const { s, ada, pi, id, get } = await setup();
    pi.pictures.set("a5.0 1", PNG);
    for (const q of ["path=p.png&v=1", "item=a5.0&n=1"]) {
      const r = await get(ada, q);
      expect([r.status, r.headers.get("content-type"), r.headers.get("cache-control")]).toEqual([200, "image/png", "private, no-store"]);
      expect(await r.bytes()).toEqual(PNG);
    }
    for (const [q, status] of [["item=a5.0&n=0", 409], ["path=src/a.ts", 409], ["item=a5.0&n=-1", 400], ["", 400], [`path=${"x".repeat(2001)}`, 400]] as const) expect((await get(ada, q)).status).toBe(status);
    // It says that it is one, and isn't.
    pi.file("bad.png", new TextEncoder().encode("<svg onload=alert(1)>"));
    expect((await get(ada, "path=bad.png")).status).toBe(409);
    expect(s.app.carry.now).toEqual({ bytes: 0, files: 0 });
    pi.leave();
    await until(async () => !(await ada.rows())[0]!.live);
    expect((await get(ada, "path=p.png")).status).toBe(409);
    expect(id).toBeString();
  });

  test("any file can be saved, a video plays from any place, and only pieces of it are ever here", async () => {
    const { s, ada, pi, id } = await setup();
    const raw = (q: string, range?: string, me = ada) => me.raw(`/api/remote/${id}/raw?${q}`, range ? { headers: { range } } : undefined);
    // 9 MB that begin like an MP4.
    const film = new Uint8Array(9 << 20).map((_, i) => (i * 7 + (i >> 12)) & 255);
    film.set([0, 0, 0, 24, ...new TextEncoder().encode("ftypisom")]);
    pi.file("clip.mp4", film);
    pi.file("data.bin", new Uint8Array([1, 0, 2, 0, 3]));
    pi.file("empty", "");
    const look = await ada.file(id, "clip.mp4"), other = await ada.file(id, "data.bin");
    await until(() => look.of("file").length && other.of("file").length);
    expect(look.of("file")[0]).toEqual({ media: { size: film.length, v: expect.any(String), type: "video/mp4" } });
    expect(other.of("file")[0]).toEqual({ none: { why: "other", size: 5 } });
    // As Safari begins, then what a player asks for: a piece, and it asks again.
    const begin = await raw("path=clip.mp4", "bytes=0-1");
    expect([begin.status, begin.headers.get("content-type"), begin.headers.get("content-range"), begin.headers.get("content-disposition"), (await begin.bytes()).length]).toEqual([206, "video/mp4", `bytes 0-1/${film.length}`, "inline", 2]);
    const rest = await raw("path=clip.mp4", "bytes=1000-");
    expect(rest.headers.get("content-range")).toBe(`bytes 1000-${1000 + (4 << 20) - 1}/${film.length}`);
    expect(Buffer.from(await rest.bytes()).equals(film.subarray(1000, 1000 + (4 << 20)))).toBe(true);
    const end = await raw("path=clip.mp4", `bytes=${film.length - 10}-${film.length + 50}`);
    expect([end.headers.get("content-range"), (await end.bytes()).length]).toEqual([`bytes ${film.length - 10}-${film.length - 1}/${film.length}`, 10]);
    expect((await raw("path=clip.mp4", `bytes=${film.length}-`)).status).toBe(416);
    // Saved: all of it, whatever part was asked for, and never as something a browser opens.
    for (const [q, want] of [["path=clip.mp4&save", film], ["path=data.bin", new Uint8Array([1, 0, 2, 0, 3])], ["path=src/a.ts", new TextEncoder().encode("one\n")], ["path=empty", new Uint8Array(0)]] as const) {
      const r = await raw(q, "bytes=0-");
      if (q === "path=data.bin") { expect(r.status).toBe(206); continue; }
      expect([r.status, r.headers.get("content-type"), r.headers.get("content-disposition")!.startsWith("attachment; filename*=UTF-8''"), r.headers.get("content-security-policy")]).toEqual([200, "application/octet-stream", true, "default-src 'none'; sandbox"]);
      expect(Buffer.from(await r.bytes()).equals(Buffer.from(want))).toBe(true);
    }
    expect(s.app.carry.now).toEqual({ bytes: 0, files: 0 });
    for (const [q, status] of [["path=nope", 409], ["path=../x", 409], ["", 400]] as const) expect((await raw(q)).status).toBe(status);
    expect((await raw("path=clip.mp4", undefined, s.person("Bob"))).status).toBe(404);
    // Whoever stops in the middle leaves nothing behind.
    const half = (await raw("path=clip.mp4&save")).body!.getReader();
    await half.read();
    await half.cancel();
    await until(() => s.app.carry.now.files === 0 && s.app.carry.now.bytes === 0);
  });

  test("a file that changes while it's saved breaks off, and an older package can't", async () => {
    const { ada, pi, id } = await setup();
    const film = new Uint8Array(20 << 20).fill(1);
    pi.file("big.bin", film);
    const r = (await ada.raw(`/api/remote/${id}/raw?path=big.bin`)).body!.getReader();
    await r.read();
    pi.file("big.bin", new Uint8Array(20 << 20).fill(2));
    let got = 0;
    expect(await (async () => { try { for (let x; !(x = await r.read()).done; ) got += x.value.length; return "whole"; } catch { return "broke off"; } })()).toBe("broke off");
    expect(got).toBeLessThan(film.length);
    const old = await setup({ can: ["name", "browse", "tree"] });
    const no = await old.ada.raw(`/api/remote/${old.id}/raw?path=p.png`);
    expect([no.status, ((await no.json()) as Json).error.message]).toEqual([409, expect.stringContaining("update HIC on Fake PC")]);
  });

  test("are only for the owner, and only the owner's key brings a picture, once", async () => {
    const { s, ada, pi, id, get } = await setup({}, { answerMs: 200, filesMs: 200 });
    const bob = s.person("Bob");
    expect((await get(bob, "path=p.png")).status).toBe(404);
    expect(ada.file(id, "p.png").then((p) => p.close())).resolves.toBeUndefined();
    await expect(bob.file(id, "p.png")).rejects.toThrow("404");
    const place = s.app.carry.expect(ada.id);
    const bring = (key: string, body: Uint8Array<ArrayBuffer>) => fetch(`${s.base}/v1/remote/files/${place.id}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body }).then((r) => r.status);
    expect(await bring(bob.key, PNG)).toBe(404);
    expect(await bring(ada.key, new Uint8Array(21 << 20))).toBe(413);
    expect(await bring(ada.key, PNG)).toBe(200);
    expect(await bring(ada.key, PNG)).toBe(404);
    place.drop();
    expect(s.app.carry.now).toEqual({ bytes: 0, files: 0 });
    // pi never comes.
    pi["hear"] = () => {};
    expect((await get(ada, "path=p.png")).status).toBe(504);
    expect(s.app.carry.now).toEqual({ bytes: 0, files: 0 });
  });

  test("not for an older package, and not too many at once", async () => {
    const { ada, id, get } = await setup({ can: ["name", "programs"] });
    const r = await get(ada, "path=p.png");
    expect([r.status, ((await r.json()) as Json).error.message]).toEqual([409, expect.stringContaining("update HIC on Fake PC")]);
    await expect(ada.file(id, "")).rejects.toThrow("409");
    const now = await setup(), all = await Promise.all(Array.from({ length: MAX_LOOKS }, () => now.ada.file(now.id, "")));
    await expect(now.ada.file(now.id, "")).rejects.toThrow("429");
    for (const p of all) p.close();
  });
});

describe("a tree of the session's folder", () => {
  const setup = async (o: Partial<FakeOptions> = {}, times: Partial<Times> = {}) => {
    const s = new Site(times), ada = s.person("Ada"), pi = await ada.pi("one", o), id = rowOf(pi);
    for (const p of ["src/a.ts", "src/deep/b.ts", "README.md"]) pi.file(p, "one\n");
    return { s, ada, pi, id };
  };
  const treeOf = async (p: Page) => (await until(() => p.of("tree").length), p.of("tree").at(-1)!.id as string);
  /** (Not with `rejects`: Bun waits for it in the middle of whatever runs, and a pi that has just connected loses its connection.) */
  const status = async (me: Person, id: string) => (await me.raw(`/api/remote/${id}/tree`)).status;
  const told = (p: Page) => p.of("folders").flatMap((m) => m.folders as Json[]);

  test("many folders in one stream, and only what changed; opening and closing goes with a request", async () => {
    const { ada, pi, id } = await setup();
    const p = await ada.tree(id), tree = await treeOf(p);
    await until(() => told(p).length === 1);
    expect(told(p)).toEqual([{ path: "", fresh: true, list: [{ name: "src", dir: true }, { name: "README.md", size: 4 }] }]);
    expect((await post(ada, id, "tree", { tree, open: ["src", "src/deep", "nope"] })).body).toEqual({ ok: true });
    await until(() => told(p).length === 4);
    expect(told(p).slice(1)).toEqual([{ path: "src", fresh: true, list: [{ name: "deep", dir: true }, { name: "a.ts", size: 4 }] }, { path: "src/deep", fresh: true, list: [{ name: "b.ts", size: 4 }] }, { path: "nope", none: "missing" }]);
    pi.file("src/a.ts", null);
    await until(() => told(p).length === 5);
    expect(told(p)[4]).toEqual({ path: "src", list: [], gone: ["a.ts"] });
    // What pi says of a folder that isn't open goes nowhere.
    await post(ada, id, "tree", { tree, open: ["src"] });
    const to = [...pi.trees.keys()][0]!;
    pi.say({ t: "tree", to, folders: [{ path: "src/deep", list: [{ name: "x" }] }, { path: "../x", fresh: true, list: [] }] });
    pi.say({ t: "file", to, folder: { list: [] } });
    pi.say({ t: "tree", to, folders: [{ path: "src", list: [{ name: "a/b" }, { name: "ok" }, { name: "\u202ex" }, 5] }] });
    await until(() => told(p).length === 6);
    expect(told(p)[5]).toEqual({ path: "src", list: [{ name: "ok" }] });
    p.close();
    await until(() => pi.trees.size === 0);
    expect((await post(ada, id, "tree", { tree, open: [] })).status).toBe(404);
  });

  test("a page that can't keep up begins again with what is open; it ends when the connection breaks off", async () => {
    const { s, ada, pi, id } = await setup();
    let clock = 0;
    for (const { conn } of s.app.remote["rooms"].values()) (conn as any).meter = new Meter(() => (clock += 1000)); // as if it took minutes
    const { hostname, port } = new URL(s.base);
    let text = "";
    let ended = false;
    const slow = await Bun.connect({ hostname, port: Number(port), socket: { data: (_s, d) => void (text += d.toString("latin1")), end: () => void (ended = true), close: () => void (ended = true) } });
    slow.write(`GET /api/remote/${id}/tree HTTP/1.1\r\nHost: ${hostname}:${port}\r\nCookie: chat-session=${s.app.accounts.startSession(ada.id)}\r\nConnection: close\r\n\r\n`);
    await until(() => /event: tree\ndata: \{"id":"\w+"\}/.test(text));
    await post(ada, id, "tree", { tree: /"id":"(\w+)"/.exec(text)![1], open: ["src"] });
    await until(() => text.includes('"path":"src"'));
    slow.pause();
    const [first] = pi.trees.keys();
    const full = Array.from({ length: 1000 }, (_, i) => ({ name: `${"x".repeat(150)}${i}`, size: 1 }));
    for (let i = 0; i < 200 && pi.trees.has(first!); i++) { pi.say({ t: "tree", to: first, folders: [{ path: "src", list: full }] }); await Bun.sleep(1); }
    expect(pi.trees.has(first!)).toBe(false);
    expect(s.app.remote.unread).toBeLessThan(1024);
    // What was opened meanwhile is in the next one.
    await post(ada, id, "tree", { tree: /"id":"(\w+)"/.exec(text)![1], open: ["src", "src/deep"] });
    slow.resume();
    await until(() => pi.trees.size === 1);
    expect(pi.got.findLast((m) => m.t === "tree")).toMatchObject({ open: ["src", "src/deep"] });
    await until(() => text.includes('"path":"src/deep"'));
    pi.leave();
    await until(() => ended);
    expect(s.app.remote.unread).toBe(0);
  }, 20_000);

  test("files by a part of their name; what comes back is checked, and one that nobody waits for is called off", async () => {
    const { ada, pi, id } = await setup();
    const find = (words: unknown) => post(ada, id, "find", { words });
    expect((await find("a.TS")).body).toEqual({ hits: ["src/a.ts"], more: false });
    for (const bad of ["", "  ", 5, undefined, "x".repeat(201)]) expect((await find(bad)).status).toBe(400);
    const hear = pi["hear"].bind(pi), asked: Json[] = [];
    pi["hear"] = (m: Json) => (m.t === "find" ? void asked.push(m) : hear(m));
    const lie = find("x");
    await until(() => asked.length === 1);
    pi.say({ t: "ack", id: asked[0]!.id, ok: true, hits: ["ok.ts", "../x", "/etc/passwd", "a//b", "", 5, "a\nb"], more: 1 });
    expect((await lie).body).toEqual({ hits: ["ok.ts"], more: false });
    // The page goes on typing.
    const off = new AbortController();
    const gone = ada.raw(`/api/remote/${id}/find`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"words":"y"}', signal: off.signal }).catch(() => "gone");
    await until(() => asked.length === 2);
    off.abort();
    expect(await gone).toBe("gone");
    await until(() => pi.got.some((m) => m.t === "unlook" && m.id === asked[1]!.id));
    // Over the limit the oldest one goes.
    const all = Array.from({ length: MAX_FINDS + 1 }, () => find("z"));
    expect((await Promise.race(all)).status).toBe(429);
    await until(() => asked.length === 2 + MAX_FINDS + 1);
    for (const m of asked.slice(-MAX_FINDS)) pi.say({ t: "ack", id: m.id, ok: true, hits: [], more: false });
    expect((await Promise.all(all)).map((r) => r.status).sort()).toEqual([...Array(MAX_FINDS).fill(200), 429]);
  });

  test("many clicks with many folders don't cost pi its connection: it hears of the last ones", async () => {
    const { s, ada, pi, id } = await setup(), p = await ada.tree(id), tree = await treeOf(p);
    const { conn } = [...s.app.remote["rooms"].values()][0]!, heard: string[][] = [];
    pi["hear"] = (m: Json) => (m.t === "tree" ? void heard.push(m.open) : undefined);
    const open = Array.from({ length: 50 }, (_, i) => `${`${"\u4e00".repeat(249)}/`.repeat(7)}${i}`);
    await Promise.all(Array.from({ length: 80 }, () => post(ada, id, "tree", { tree, open })));
    expect((await post(ada, id, "tree", { tree, open: ["src"] })).status).toBe(200);
    await until(() => heard.at(-1)?.length === 1);
    expect(heard.length).toBeLessThan(80);
    expect([...s.app.remote["rooms"].values()][0]!.conn).toBe(conn);
    p.close();
  });

  test("a search that pi doesn't answer in time is called off there too", async () => {
    const { ada, pi, id } = await setup({}, { answerMs: 50 });
    let asked = "";
    pi["hear"] = (m: Json) => void (m.t === "find" && (asked = m.id));
    expect((await post(ada, id, "find", { words: "a" })).status).toBe(504);
    await until(() => pi.got.some((m) => m.t === "unlook" && m.id === asked));
  });

  test("an older package is told so with a status of its own, which the page knows", async () => {
    const old = await setup({ can: ["browse"] });
    expect(await status(old.ada, old.id)).toBe(501);
    const refused = await post(old.ada, old.id, "find", { words: "a" });
    expect(`${refused.status} ${refused.body.error.message}`).toStartWith("501 To find files from here, update HIC on Fake PC");
  });

  test("is only for the owner, and within limits", async () => {
    const { s, ada, id } = await setup(), bob = s.person("Bob");
    const p = await ada.tree(id), tree = await treeOf(p);
    expect(await status(bob, id)).toBe(404);
    for (const what of ["tree", "find"]) expect((await post(bob, id, what, { tree, open: [], words: "a" })).status).toBe(404);
    // The id of a tree is good for its own session only.
    const other = rowOf(await ada.pi("two"));
    expect((await post(ada, other, "tree", { tree, open: [] })).status).toBe(404);
    for (const open of [undefined, "src", [5], [".."], ["a/../b"], ["/etc"], ["a/"], ["a\nb"], ["x".repeat(2001)]]) expect((await post(ada, id, "tree", { tree, open })).status).toBe(400);
    expect((await post(ada, id, "tree", { tree, open: Array.from({ length: 201 }, (_, i) => `d${i}`) })).status).toBe(413);
    expect((await post(ada, id, "tree", { tree, open: Array.from({ length: 200 }, (_, i) => `${"d/".repeat(300)}${i}`) })).status).toBe(413);
    const more = await Promise.all(Array.from({ length: MAX_TREES - 1 }, () => ada.tree(id)));
    expect(await status(ada, id)).toBe(429);
    // They don't take the places of files.
    (await ada.file(id, "src")).close();
    for (const x of [p, ...more]) x.close();
    let last = 200;
    for (let i = 0; i < 150 && last !== 429; i++) last = (await post(ada, id, "tree", { tree, open: [] })).status;
    expect(last).toBe(429);
  });

  test("what pi says is looked at field by field", () => {
    const any = () => true;
    expect(folders([{ path: "a", fresh: 1, list: [{ name: "x", dir: "yes", size: -1, more: "<b>" }], gone: ["y", "", 5, "a/b"], more: true, html: "<b>" }], any)).toEqual([{ path: "a", fresh: undefined, list: [{ name: "x", dir: undefined, size: undefined }], gone: ["y"], more: true }]);
    expect(folders([{ path: "a", none: "<b>" }], any)).toEqual([{ path: "a", none: "failed" }]);
    for (const none of [undefined, {}, [], [5], [{}], [{ path: "../a", list: [] }]]) expect(folders(none, any)).toBeNull();
    expect(found({ hits: Array(200).fill("a"), more: true })).toEqual({ hits: Array(100).fill("a"), more: true });
    expect([found({}), isPath(""), isPath("a/ b.c"), isPath("."), isPath(null)]).toEqual([undefined, true, true, false, false]);
  });
});

describe("coming back", () => {
  test("after a break the page gets everything again, without a gap", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { again: 0.05 });
    const page = await ada.page(rowOf(p));
    p.item({ kind: "text", text: "before" });
    await until(() => page.items.length === 1);
    p.drop();
    await until(() => page.of("gone").length);
    p.item({ kind: "text", text: "meanwhile" });
    await until(() => page.items.length === 2);
    p.item({ kind: "text", text: "after" });
    await until(() => page.items.length === 3);
    expect(page.of("gone")).toEqual([{ why: "lost" }]);
    expect([page.ended, page.items.map((i) => i.text), s.rows().length]).toEqual([false, ["before", "meanwhile", "after"], 1]);
  });

  test("of two connections of one session the newer one counts, and the pages go with it", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const old = await ada.pi();
    const page = await ada.page(rowOf(old));
    await until(() => page.of("snap").length);
    const now = await ada.pi();
    now.item({ kind: "text", text: "from the new one" });
    await until(() => page.items.length === 1 && old.refused);
    expect([old.refused!.code, old.refused!.retry, rowOf(now)]).toEqual(["busy", undefined, (await ada.rows())[0]!.id]);
    expect((await ada.rows()).map((r) => r.live)).toEqual([true]);
    expect(page.of("gone")).toEqual([]);
  });

  test("after a restart the rows are there, offline until pi is back", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { again: 0.05 });
    const id = rowOf(p);
    const port = Number(new URL(s.base).port);
    await s.stop();
    p.welcome = null;
    const again = new Site({}, {}, s.dir, port);
    const row = () => again.app.remote.list(ada.id).rows[0]!;
    if (!p.live) expect(row()).toMatchObject({ id, live: false });
    await until(() => p.live);
    expect(row()).toMatchObject({ id, live: true });
  });

  test("whoever says nothing any more is gone; quiet ones get a ping", async () => {
    const s = new Site({ quietMs: 40, deadMs: 200 });
    const ada = s.person("Ada");
    const p = await ada.pi();
    await until(() => p.got.filter((m) => m.t === "ping").length >= 3);
    expect(p.live).toBe(true); // its WebSocket answers by itself
    const { heard } = [...s.app.remote["rooms"].values()][0]!.conn!;
    Object.defineProperty([...s.app.remote["rooms"].values()][0]!.conn!, "heard", { get: () => heard, set: () => {} });
    await until(() => !p.live);
  });
});

describe("a computer that lies or floods", () => {
  test("only known fields of the right type go on, texts are cut, addresses are http(s)", () => {
    const base = { id: "a", at: 5 };
    expect(item({ ...base, kind: "text", text: "<script>x</script>", open: 1, html: "<b>", __proto__: { x: 1 } })).toEqual({ ...base, kind: "text", text: "<script>x</script>", open: false });
    for (const bad of [null, [], "x", {}, { ...base }, { ...base, kind: "html" }, { at: 5, kind: "text" }, { ...base, id: 5, kind: "text" }, { ...base, id: "x".repeat(300), kind: "text" }, { ...base, id: "a\u0000", kind: "text" }, { ...base, at: "5", kind: "text" }, { ...base, at: -1, kind: "text" }]) expect(item(bad)).toBeNull();
    const evil = ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "https://bank.example@evil.example/", "//x", "", 5, `https://x.example/${"a".repeat(3000)}`, " java\nscript:x"];
    expect(evil.map(address)).toEqual(evil.map(() => undefined));
    const search = item({ ...base, kind: "tool", tool: "search", name: "web_\u001b[31msearch", what: 7, state: "odd", ms: Infinity, results: [...evil.map((url) => ({ url, title: "t" })), null, { url: "https://a.example/?q=<x>", title: "A\u202eB", text: 5, date: "2026", more: 1 }], page: { url: "https://a.example" }, out: `${"a".repeat(9000)}end`, extra: {} });
    expect(JSON.parse(JSON.stringify(search))).toEqual({ ...base, kind: "tool", tool: "search", name: "web_ [31msearch", what: "", state: "running", out: `${"a".repeat(8189)}end`, cut: true, results: [{ url: "https://a.example/?q=%3Cx%3E", title: "A B", date: "2026" }] });
    expect(JSON.parse(JSON.stringify(item({ ...base, kind: "tool", tool: "page", page: { url: "javascript:x" } })))).not.toHaveProperty("page");
    expect(item({ ...base, kind: "question", title: "T", options: ["a", "b"], answer: {} })).toMatchObject({ options: ["a", "b"], input: false, answer: undefined });
    expect(line(`${"x".repeat(9)}😀`, 10)).toBe("x".repeat(9));
  });

  test("a question of which something is missing can't be answered from here", () => {
    const q = (o: object) => JSON.parse(JSON.stringify(item({ id: "a", at: 5, kind: "question", title: "Run this?", options: ["Yes", "No"], input: true, ...o })));
    const whole = { id: "a", kind: "question", at: 5, title: "Run this?", options: ["Yes", "No"], input: true };
    expect(q({})).toEqual(whole);
    // Line breaks, other scripts and emoji made of several are nothing to clean.
    const fine = { title: "Run\nthis?", text: "\trm -r build\n\nשלום می‌خواهم 👩‍👩‍👧 ❤️", options: ["Yes,\nall", "😀".repeat(500)] };
    expect(q(fine)).toEqual({ ...whole, ...fine });
    expect(q({ text: "a\r\nb" })).toEqual({ ...whole, text: "a\nb" });
    const there = { ...whole, options: [], input: false, there: true };
    expect(q({ there: true })).toEqual(there);
    expect(q({ cut: true })).toEqual({ ...there, cut: true });
    expect(q({ title: "x".repeat(1001) })).toEqual({ ...there, title: "x".repeat(1000) });
    expect(q({ text: "x".repeat(16 * 1024 + 1) })).toEqual({ ...there, text: "x".repeat(16 * 1024) });
    for (const bad of ["\u202e", "\u2066", "\u200f", "\u200b", "\u0000", "\u001b", "\r", "\u2028", "\ufeff", "\u{e0041}", "\ud800"]) {
      expect(q({ title: `Run${bad} this?` })).toEqual(there);
      expect(q({ text: `a${bad}b` })).toEqual({ ...there, text: "ab" });
      expect(q({ options: ["Yes", `N${bad}o`] })).toEqual(there);
    }
    for (const options of [["a", 5], ["a", null], ["a", "x".repeat(1001)], Array(101).fill("a"), "a", { 0: "a" }]) expect(q({ options })).toEqual(there);
    expect(q({ title: 5 })).toEqual({ ...there, title: "" });
    expect(q({ there: "yes" })).toEqual(whole);
    expect(q({ answer: "N\u202eo", by: "pi" })).toEqual({ ...whole, answer: "No", by: "pi" });
  });

  test("names are short and plain, and the rows don't pile up", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi("one", { session: { id: "one", name: `a\u0007b\n${"n".repeat(500)}`, folder: "f".repeat(5000) }, device: { id: "d", name: "\u202e", os: "o".repeat(500) } });
    const [row] = await ada.rows();
    expect([row!.name.slice(0, 5), row!.name.length, row!.folder.length, row!.device.name, row!.device.os.length]).toEqual(["a b n", 120, 500, "Computer", 40]);
    const db = s.app.store.db;
    for (let i = 0; i < MAX_ROWS + 5; i++) db.query("INSERT INTO remote_sessions SELECT ?, user_id, device_id, device_name, device_os, ?, name, folder, 1, ? FROM remote_sessions WHERE id = ?").run(`old${i}`, `s${i}`, i, row!.id);
    await ada.pi("two");
    expect((await ada.rows()).length).toBe(MAX_ROWS);
    expect((await ada.rows()).filter((r) => r.live).map((r) => r.id).sort()).toContain(rowOf(p));
  });

  test("too large, too much, too many: refused with a reason, and nobody else notices", async () => {
    const s = new Site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const calm = await bo.pi();
    const big = await ada.pi("big");
    big.raw(JSON.stringify({ t: "x", x: "a".repeat(MAX_MESSAGE) }));
    await until(() => big.refused);
    expect([big.refused!.code, big.refused!.retry]).toEqual(["limit", undefined]);
    const huge = await ada.pi("huge");
    huge.raw("a".repeat(MAX_FRAME * 2));
    await until(() => !huge.live);
    const much = await ada.pi("much");
    for (let i = 0; i < 40; i++) much.raw(JSON.stringify({ t: "x", x: "a".repeat(200_000) }));
    await until(() => much.refused);
    expect([much.refused!.code, much.refused!.retry]).toEqual(["limit", 30]);
    const chatty = await ada.pi("chatty");
    for (let i = 0; i < 1000; i++) chatty.raw('{"t":"x"}');
    await until(() => chatty.refused);
    expect(chatty.refused!.code).toBe("limit");
    // A history without an end.
    const endless = await ada.pi("endless");
    endless["snapshot"] = (to: string) => { for (let n = 0; n < 20; n++) endless.say({ t: "snap", to, n, items: [{ id: `${n}`, at: 1, kind: "text", text: "a".repeat(200_000) }] }); };
    const page = await ada.page(rowOf(endless));
    await until(() => endless.refused && page.of("gone").length);
    expect(endless.refused!.code).toBe("limit");
    for (let i = 0; i < MAX_LIVE; i++) expect((await ada.pi(`n${i}`)).live).toBe(true);
    expect((await ada.pi("one more")).refused).toMatchObject({ code: "limit" });
    expect((await ada.pi("n3")).live).toBe(true); // it was there already
    expect(calm.live).toBe(true);
  });

  test("strangers who say nothing can't keep others out, and pages of other sites don't get in", async () => {
    const s = new Site({}, { client_address_header: "x-client" });
    const ada = s.person("Ada");
    const url = `${s.base.replace("http", "ws")}/v1/remote`;
    const connect = (headers: Record<string, string>) => new Promise<WebSocket | null>((r) => {
      const w = new WebSocket(url, { headers } as never);
      w.onopen = () => r(w);
      w.onerror = () => r(null);
    });
    const strangers: Array<WebSocket | null> = [];
    for (let i = 0; i < MAX_NEW.all; i++) strangers.push(await connect({ "x-client": `203.0.113.${i % 100}` }));
    expect(strangers.every(Boolean)).toBe(true);
    let said = "";
    strangers[0]!.onmessage = (e) => (said = String(e.data));
    expect((await ada.pi()).live).toBe(true);
    await until(() => strangers[0]!.readyState === WebSocket.CLOSED);
    expect(JSON.parse(said)).toMatchObject({ t: "no", code: "busy", retry: 5 });
    expect(strangers[1]!.readyState).toBe(WebSocket.OPEN);
    expect(s.app.remote["fresh"].size).toBe(MAX_NEW.all - 1);
    for (const origin of ["https://evil.example", "null", s.base.replace("127.0.0.1", "localhost"), s.base.replace("http", "https")]) expect(await connect({ origin, "x-client": "198.51.100.1" })).toBeNull();
    const ours = await connect({ origin: s.base, "x-client": "198.51.100.1" });
    expect(ours).not.toBeNull();
    for (const w of [...strangers, ours]) w?.close();
  });

  test("a storm of connections: only so many may be undecided, and one person can't reconnect without end", async () => {
    const s = new Site({ helloMs: 300 });
    const ada = s.person("Ada");
    const all = Array.from({ length: MAX_NEW.address + 20 }, () => new WebSocket(`${s.base.replace("http", "ws")}/v1/remote`));
    const opened = await Promise.all(all.map((w) => new Promise<boolean>((r) => { w.onopen = () => r(true); w.onerror = () => r(false); })));
    expect(opened.filter(Boolean).length).toBe(MAX_NEW.address);
    await until(() => s.app.remote["fresh"].size === 0);
    s.later += 60_000;
    let last: Json | null = null;
    for (let i = 0; i < 70 && !last; i++) last = (await ada.pi("one")).refused;
    expect(last).toMatchObject({ code: "busy", retry: expect.any(Number) });
  });

  test("nothing in between is left waiting: snapshots out of turn, for nobody, and after the end", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi();
    const one = { id: "x", at: 1, kind: "text", text: "x" };
    p["snapshot"] = (to: string) => {
      p.say({ t: "snap", to, n: 1, items: [one], last: true });
      p.say({ t: "snap", to: "nobody", n: 0, items: [one], last: true });
      p.say({ t: "snap", to, n: 0, items: "x", last: true });
      p.say({ t: "snap", to, n: 0, items: [one, { bad: true }], last: false });
      p.say({ t: "add", id: "x", text: "+late" });
      p.say({ t: "snap", to, n: 1, items: [], last: true });
      p.say({ t: "snap", to, n: 5, items: [], last: true });
      for (const m of [{ t: "state", state: "odd" }, { t: "facts", context: { used: "x" } }, { t: "add", id: "x" }, { t: "ack" }, { t: "pair" }, { t: "constructor" }, {}, { t: null }]) p.say(m);
    };
    const page = await ada.page(rowOf(p));
    await until(() => page.of("add").length);
    await Bun.sleep(30);
    expect(page.of("snap").map((x) => x.n)).toEqual([0, 1]);
    expect(page.items).toEqual([{ ...one, open: false, text: "x+late" }]);
    expect(p.live).toBe(true);
  });
});

describe("what the server keeps", () => {
  test("nothing of a session is in the database's files or the log, also when something fails", async () => {
    const logs: string[] = [];
    const spies = (["log", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" "))));
    try {
      const s = new Site({ answerMs: 100 });
      const ada = s.person("Ada");
      const SECRET = "tell-nobody-7431";
      const p = await ada.pi("one", { allowed: true });
      const page = await ada.page(rowOf(p));
      await until(() => page.of("snap").length);
      p.item({ kind: "text", text: SECRET });
      p.item({ kind: "tool", tool: "run", name: SECRET, what: SECRET, out: SECRET });
      p.raw(`{"t":"item","item":{"${SECRET}`);
      await post(ada, rowOf(p), "send", { text: SECRET });
      await post(ada, rowOf(p), "answer", { item: SECRET, text: SECRET });
      await until(() => page.items.some((i) => i.from === "hic"));
      // An error of ours in the middle of a message.
      const wanted = spyOn(s.app.remote as any, "wanted").mockImplementation(() => { throw new Error(SECRET); });
      p.item({ kind: "text", text: SECRET });
      await until(() => logs.some((l) => l.startsWith("remote:")));
      wanted.mockRestore();
      p.drop();
      await until(() => page.of("gone").length);
      await s.stop();
      const files = readdirSync(s.dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name), "latin1")).join("");
      for (const all of [files, logs.join("\n")]) for (const what of [SECRET, ada.key]) expect(all).not.toContain(what);
      expect(files).toContain("Session one");
      expect(logs.join("\n")).toContain("remote: failed: Error at ");
    } finally {
      for (const x of spies) x.mockRestore();
    }
  });

  test("a page that doesn't read loses its place and gets a new snapshot when it does; the others keep up", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi();
    let clock = 0;
    for (const { conn } of s.app.remote["rooms"].values()) (conn as any).meter = new Meter(() => (clock += 1000)); // as if it took minutes
    const fast = await ada.page(rowOf(p));
    const { hostname, port } = new URL(s.base);
    const session = s.app.accounts.startSession(ada.id);
    let text = "";
    const slow = await Bun.connect({ hostname, port: Number(port), socket: { data: (_s, d) => void (text += d.toString("latin1")) } });
    slow.pause();
    slow.write(`GET /api/remote/${rowOf(p)}/stream HTTP/1.1\r\nHost: ${hostname}:${port}\r\nCookie: chat-session=${session}\r\n\r\n`);
    await until(() => p.viewers.size === 2);
    let most = 0;
    for (let i = 0; i < 150; i++) {
      p.item({ id: "same", kind: "text", text: `${i} ${"x".repeat(100_000)}` });
      if (i % 5 === 0) await until(() => fast.items[0]?.text.startsWith(`${i} `));
      most = Math.max(most, s.app.remote.unread);
    }
    expect(most).toBeLessThan(4.5 * 1024 * 1024);
    expect(s.app.remote.unread).toBeLessThan(1024);
    expect(p.viewers.size).toBe(1);
    slow.resume();
    await until(() => p.viewers.size === 2);
    p.item({ kind: "text", text: "the end" });
    await until(() => text.includes("the end"));
    slow.end();
    fast.close();
    await until(() => p.watching === 0);
    expect(s.app.remote.unread).toBe(0);
  });
});

describe("files for pi", () => {
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3]);
  const form = (text: string, ...files: File[]) => {
    const f = new FormData();
    f.set("text", text);
    for (const x of files) f.append("file", x);
    return f;
  };
  const setup = async (o: Partial<FakeOptions> = {}, times: Partial<Times> = {}) => {
    const s = new Site(times);
    const ada = s.person("Ada");
    const pi = await ada.pi("one", { allowed: true, ...o });
    return { s, ada, pi, send: (me: Person, body: FormData) => me.form(`/api/remote/${rowOf(pi)}/send`, body) };
  };

  test("go along with a message, are only for its sender's pi, and are gone after it", async () => {
    const { s, ada, pi, send } = await setup();
    const bob = s.person("Bob");
    const page = await ada.page(rowOf(pi));
    await until(() => page.of("replies").length);
    expect(page.of("replies")[0]).toEqual({ allowed: true, files: true, browse: true, interrupt: true, agents: true, steer: true, ready: true, jobs: true, parts: true });
    const r = await send(ada, form("look", new File([PNG], "a.png", { type: "image/png" }), new File(["hello"], "../n\u202eotes.md", { type: "text/markdown" }), new File(["x"], "fake.png", { type: "image/png" })));
    expect([r.status, r.body]).toEqual([200, { ok: true }]);
    expect(pi.files.map((f) => [f.name, f.type, f.size])).toEqual([["a.png", "image/png", 15], ["notes.md", "text/markdown", 5], ["fake.png", "application/octet-stream", 1]]);
    expect(new Uint8Array(pi.files[0]!.data)).toEqual(PNG);
    await until(() => page.items.length);
    expect(page.items[0]).toMatchObject({ kind: "user", text: "look", images: 1, files: ["notes.md", "fake.png"] });
    expect(s.app.carry.now).toEqual({ bytes: 0, files: 0 });
    expect((await s.key(ada.key, `/v1/remote/files/${pi.files[0]!.id}`, "GET")).status).toBe(404);
    // Without a word is fine, too; to someone else the session isn't there.
    expect((await send(ada, form("", new File(["x"], "x")))).status).toBe(200);
    expect((await send(bob, form("", new File(["x"], "x")))).status).toBe(404);
  });

  test("nobody else's key gets them while they wait, and they don't stay if pi doesn't come", async () => {
    const { s, ada, pi } = await setup({}, { filesMs: 300 });
    const bob = s.person("Bob");
    const [f] = await s.app.carry.hold(ada.id, [new File(["secret"], "x")]);
    expect((await s.key(bob.key, `/v1/remote/files/${f!.id}`, "GET")).status).toBe(404);
    const mine = await s.key(ada.key, `/v1/remote/files/${f!.id}`, "GET");
    expect([await mine.text(), mine.headers.get("cache-control")]).toEqual(["secret", "no-store"]);
    s.app.carry.drop([f!]);
    pi.deaf = true;
    expect((await ada.form(`/api/remote/${rowOf(pi)}/send`, form("a", new File(["x"], "x")))).status).toBe(504);
    expect(s.app.carry.now).toEqual({ bytes: 0, files: 0 });
  });

  test("not too many, not too large, not empty, and not for an older package", async () => {
    const { s, ada, pi, send } = await setup();
    const x = new File(["x"], "x");
    expect((await send(ada, form("a"))).status).toBe(400);
    expect((await send(ada, form("a", new File([], "x")))).status).toBe(400);
    expect((await send(ada, form("a", ...Array(21).fill(x)))).status).toBe(413);
    expect((await send(ada, form("a".repeat(64_001), x))).status).toBe(413);
    expect((await send(ada, form("a", new File([new Uint8Array(31 << 20)], "x")))).status).toBe(413);
    const leave = s.app.carry.room(ada.id, 64 << 20)!;
    expect((await send(ada, form("a", x))).status).toBe(429);
    leave();
    leave();
    expect(s.app.carry.now).toEqual({ bytes: 0, files: 0 });
    expect(pi.files).toEqual([]);
    const old = await ada.pi("old", { can: ["name", "programs", "commands"] });
    const r = await ada.form(`/api/remote/${rowOf(old)}/send`, form("a", x));
    expect([r.status, r.body.error.message]).toEqual([409, expect.stringContaining("update HIC on Fake PC")]);
  });
});

describe("what pi says of scheduled jobs", () => {
  const clean = (x: unknown) => JSON.parse(JSON.stringify(x));
  test("only known fields, each with its type and length", () => {
    const ok = { id: "j1", state: "waiting" }, bare = { id: "j1", name: "j1", when: "", where: "branch", state: "waiting", runs: 0 };
    expect(clean(jobs([null, 5, [], { id: "a" }, { id: "a\u0000", state: "over" }, { id: "x".repeat(41), state: "over" }, { id: "a", state: "done" }, ok, { ...ok, state: "over" }]))).toEqual([bare]);
    expect(clean(jobs([{ ...ok, name: 5, when: {}, where: "main", next: -1, runs: "3", most: 0, helper: 7, last: { ago: 1, end: "fine", line: "x" }, pid: 9 }]))).toEqual([bare]);
    const [j] = clean(jobs([{ ...ok, name: `one\ntwo\u202e ${"x".repeat(300)}`, when: "w".repeat(300), where: "fresh", next: 5.4, runs: 2, most: 3, helper: "a1", last: { ago: -1, end: "failed", line: `a\nb${"y".repeat(900)}`, more: 1 } }]));
    expect([j.name.length, j.name.startsWith("one two x"), j.when.length, j.where, j.next, j.runs, j.most, j.helper, j.last.line.length, Object.keys(j.last), j.last.ago]).toEqual([100, true, 200, "fresh", 5, 2, 3, "a1", 300, ["ago", "end", "line"], 0]);
    expect(clean(jobs([{ ...ok, state: "running", next: 5 }, { ...ok, id: "j2", state: "over", next: 5 }])).map((x: Json) => "next" in x)).toEqual([false, false]);
    for (const v of [undefined, null, "x", { length: 3 }]) expect(jobs(v)).toEqual([]);
    expect(jobs(Array.from({ length: 80 }, (_, i) => ({ id: `j${i}`, state: "over" }))).length).toBe(50);
  });
});

describe("what pi says of subagents", () => {
  const clean = (x: unknown) => JSON.parse(JSON.stringify(x));
  test("only known fields, each with its type and length", () => {
    const ok = { id: "a1", state: "done" };
    const bare = { task: "", state: "done", ms: 0, steps: 0, tokens: 0 };
    expect(clean(agents([null, 5, [], {}, { id: "a" }, { id: "a\u0000", state: "done" }, { id: "x".repeat(41), state: "done" }, { id: "a", state: "time" }, ok, { ...ok, state: "failed" }]))).toEqual([{ id: "a1", ...bare }]);
    expect(clean(agents([{ ...ok, ms: -1, steps: "3", tokens: Infinity, now: { tool: "rm", what: "x" }, background: 1, call: 7, name: 5, task: {}, pid: 9 }]))).toEqual([{ id: "a1", ...bare }]);
    const [h] = agents([{ ...ok, task: `one\ntwo\u202e ${"x".repeat(900)}`, name: "n".repeat(90), now: { tool: "read", what: `a\nb${"y".repeat(900)}`, more: 1 }, background: true, call: "i1" }]) as [Json];
    expect([h.task.length, h.task.startsWith("one two x"), h.name.length, h.now.what.length, h.background, h.call, Object.keys(h.now)]).toEqual([200, true, 60, 200, true, "i1", ["tool", "what"]]);
    for (const v of [undefined, null, "x", { length: 3 }]) expect(agents(v)).toEqual([]);
    const many = agents(Array.from({ length: 80 }, (_, i) => ({ id: `a${i}`, state: "done" })));
    expect([many.length, many[0]!.id, many.at(-1)!.id]).toEqual([HELPERS.list, "a30", "a79"]);
    const mind = { model: `Nano\n${"x".repeat(90)}`, level: "high", speed: 62 }, seen = { model: `Nano ${"x".repeat(90)}`.slice(0, 60), level: "high", speed: 62 };
    expect(clean(agents([{ ...ok, ...mind }, { id: "a2", state: "done", model: 5, level: {}, speed: "62" }]))).toEqual([{ id: "a1", ...bare, ...seen }, { id: "a2", ...bare }]);
    expect(clean(tree([{ id: "h", kind: "helper", state: "done", title: "h", ...mind }, { id: "i", kind: "item", state: "done", title: "i", ...mind }])!.tree)).toEqual([{ id: "h", kind: "helper", title: "h", state: "done", ...seen }, { id: "i", kind: "item", title: "i", state: "done" }]);
  });
  test("whose reply one waits for, and who wrote to one: ids, and only where they belong", () => {
    const ok = { id: "a1", state: "waiting" };
    expect(clean(agents([{ ...ok, awaits: ["a2", "main", 5, "x\u0000", "y".repeat(41)] }, { ...ok, id: "a2", awaits: "a1" }, { ...ok, id: "a3", state: "running", awaits: ["a1"] }])).map((h: Json) => h.awaits)).toEqual([["a2", "main"], undefined, undefined]);
    expect(clean(tree([{ id: "h", kind: "helper", state: "waiting", awaits: ["a2"] }, { id: "i", kind: "item", state: "waiting", awaits: ["a2"] }])!.tree).map((n: Json) => n.awaits)).toEqual([["a2"], undefined]);
    expect([asks(["m5.0", 7, "x".repeat(300)]), asks([]), asks("m5"), asks(undefined)]).toEqual([["m5.0"], undefined, undefined, undefined]);
    const items = clean(agent({ items: [{ kind: "user", id: "1", at: 1, text: "x", by: "agent", who: "a2", asks: true, waits: true }, { kind: "user", id: "2", at: 1, text: "x", who: "a2", asks: 1 }, { kind: "tool", id: "3", at: 1, name: "message", what: "ask a2: x", waits: true, who: "a2" }] })!.items);
    expect(items.map((i: Json) => [i.by, i.who, i.asks, i.waits])).toEqual([["agent", "a2", true, true], [undefined, undefined, undefined, undefined], [undefined, undefined, undefined, true]]);
  });
  test("what one still writes: a call, or true for text", () => {
    const all = [true, { tool: "read", what: "src/a\nb", x: 1 }, { tool: "run" }, { tool: "x" }, "text", false], good = [true, { tool: "read", what: "src/a b" }, { tool: "run", what: "" }, undefined, undefined, undefined];
    expect(clean(agents(all.map((writes, i) => ({ id: `a${i}`, state: "running", writes })))).map((h: Json) => h.writes)).toEqual(good);
    expect(clean(tree(all.map((writes, i) => ({ id: `h${i}`, kind: "helper", state: "running", writes })))!.tree).map((n: Json) => n.writes)).toEqual(good);
  });
  test("a workflow in the list: its phase and numbers, nothing else", () => {
    const [f, h] = clean(agents([{ id: "w1", state: "running", flow: { phase: "a\nb", total: 12, done: "4", failed: -1, running: 3, waiting: 1e9, x: 1 } }, { id: "a1", state: "done", workflow: "w1", flow: "x" }]));
    expect([f.flow, h.workflow, "flow" in h]).toEqual([{ phase: "a b", total: 12, done: 0, failed: 0, running: 3, waiting: 9999 }, "w1", false]);
  });
  test("a tree: known kinds and states, parents that come before, and no more than there may be", () => {
    const n = (id: unknown, parent?: unknown, more: Json = {}) => ({ id, parent, kind: "item", state: "done", title: id, ...more });
    const ids = (v: unknown) => tree(v)!.tree.map((x) => x.id).join(" ");
    expect(clean(tree([{ ...n("p"), kind: "phase", title: "a\u202e\nb", steps: 2, pid: 1 }, n("h", "p", { kind: "helper", helper: "a1", step: 2, ms: 5.4, steps: -1, tokens: "9", now: { tool: "run", what: "x\ny", z: 1 }, error: "e".repeat(300) })]))).toEqual({
      tree: [{ id: "p", kind: "phase", title: "a b", state: "done", steps: 2 }, { id: "h", parent: "p", kind: "helper", title: "h", state: "done", helper: "a1", step: 2, ms: 5, now: { tool: "run", what: "x y" }, error: "e".repeat(200) }],
    });
    // Wrong ones go, with all below them: no parent (yet), itself, round in circles, twice, below a helper.
    expect(ids([n("a"), null, 5, [], n(""), n("x".repeat(81)), n("b", "c"), n("c", "a"), n("d", "d"), n("e", "f"), n("f", "e"), n("a", "c"), n("g", 7), n("i", null), n("k", undefined, { kind: "loop" }), n("l", "k"), n("m", undefined, { state: "time" }), n("h", "a", { kind: "helper" }), n("o", "h")])).toBe("a c h");
    expect(tree([n("a", undefined, { helper: "a1" })])!.tree[0]!.helper).toBeUndefined();
    const count = { total: 9, done: 7, failed: "x", running: -1, waiting: 1e9, pid: 1 };
    expect(clean(tree([n("g", undefined, { kind: "pipeline", n: 12, count }), n("i", "g", { n: 3, count: 5 }), n("h", "i", { kind: "helper", n: 3, count })])!.tree.map((x) => [x.n, x.count]))).toEqual([[12, { total: 9, done: 7, failed: 0, running: 0, waiting: 9999 }], [null, null], [null, null]]);
    for (const v of [undefined, null, "x", {}]) expect(tree(v)).toBeUndefined();
    expect(ids(Array.from({ length: 50 }, (_, i) => n(`${i}`, i ? `${i - 1}` : undefined))).split(" ").length).toBe(TREE.levels);
    const many = tree(Array.from({ length: 700 }, (_, i) => n(`${i}`)))!;
    expect([many.tree.length, many.treeCut]).toEqual([TREE.nodes, true]);
    const long = tree(Array.from({ length: 600 }, (_, i) => n(`${i}`, undefined, { title: "\u20ac".repeat(200) })))!;
    expect([JSON.stringify(long.tree).length < TREE.bytes, long.tree.length > 200, long.treeCut]).toEqual([true, true, true]);
    expect(clean([agent({ items: [], tree: [], treeCut: true }), agent({ items: [], tree: [] }), agent({ items: [], treeCut: true })])).toEqual([{ items: [], tree: [], treeCut: true }, { items: [], tree: [] }, { items: [] }]);
  });
  test("steps are items as in the conversation, the newest hundred, each once and without questions", () => {
    const text = (i: number) => ({ kind: "text", id: `t${i}`, at: 1, text: "x", html: "<b>" });
    expect(clean(agent({ items: [text(1), text(1), null, { kind: "question", id: "q", at: 1, title: "Sure?", options: ["Yes"] }, { kind: "x", id: "y", at: 1 }, { kind: "tool", id: "s", at: 1, tool: "sh", state: "ok" }] }))).toEqual({
      items: [{ kind: "text", id: "t1", at: 1, text: "x", open: false }, { kind: "tool", id: "s", at: 1, tool: "other", name: "", what: "", state: "ok" }],
    });
    const all = clean(agent({ items: Array.from({ length: 130 }, (_, i) => text(i)) }));
    expect([all.items.length, all.items[0].id, all.cut]).toEqual([HELPERS.items, "t30", true]);
    for (const items of [undefined, null, "x", {}]) expect(agent({ items })).toBeNull();
  });
});

describe("how the node is doing", () => {
  const load = (o: Partial<Load> = {}): Load => ({ state: "ready", slots: 4, requests: 1, waiting: 0, speed: 62, watts: 310, temp: 78, ...o });
  const heard = (p: FakePi) => p.got.filter((m) => m.t === "server");
  /** Its node is as `now` says. */
  const played = (s: Site) => {
    const all = s.app.remote["d"].loads!;
    const p = { now: load(), rounds: 0, asked: 0, get idle() { return all["timer"] === undefined; } };
    (all as unknown as { look: () => () => Load }).look = () => (p.rounds++, () => (p.asked++, p.now));
    return p;
  };

  test("goes to a pi that shows it, when it changes or after a while; worked out once a round for each person", async () => {
    const s = new Site();
    const node = played(s);
    const [ada, bob] = [s.person("Ada"), s.person("Bob")];
    const old = await ada.pi("old");
    await Bun.sleep(60);
    expect([node.rounds, node.idle, heard(old)]).toEqual([0, true, []]); // nobody wants to know
    const [one, two, his] = [await ada.pi("one", { can: ["server"] }), await ada.pi("two", { can: ["server"] }), await bob.pi("his", { can: ["server"] })];
    await until(() => heard(one).length && heard(two).length && heard(his).length);
    expect(heard(one)).toEqual([{ t: "server", ...load() }]);
    const [r, a] = [node.rounds, node.asked];
    await until(() => node.rounds >= r + 3);
    expect(node.asked - a).toBe((node.rounds - r) * 2);
    expect(heard(one)).toHaveLength(1);
    node.now = load({ requests: 6, waiting: 2 });
    await until(() => heard(one).length === 2 && heard(his).length === 2);
    expect(heard(one)[1]).toMatchObject({ requests: 6, waiting: 2 });
    await until(() => heard(one).length === 3); // the same again, so that it knows
    expect(heard(old)).toEqual([]);
    for (const p of [one, two, his]) p.leave();
    await until(() => node.idle);
    const over = node.rounds;
    await Bun.sleep(60);
    expect(node.rounds).toBe(over);
  });

  test("goes to the pages of a session whose model is ours; ends with the last of them", async () => {
    const s = new Site();
    const node = played(s);
    const ada = s.person("Ada");
    const p = await ada.pi();
    const page = await ada.page(rowOf(p));
    await until(() => page.of("snap").at(-1)?.last);
    await Bun.sleep(50);
    expect([page.of("server"), page.of("facts")[0]!.own, node.rounds]).toEqual([[], false, 0]); // an older package doesn't say whose model it is
    p.know({ own: true });
    await until(() => page.of("server").length);
    expect(page.of("server")).toEqual([load()]);
    const second = await ada.page(rowOf(p));
    await until(() => second.of("snap").at(-1)?.last);
    expect(second.of("server")).toEqual([load()]);
    p.know({ level: "high" }); // it only says what changed
    await until(() => page.of("facts").at(-1)?.level === "high");
    await Bun.sleep(350);
    expect(page.of("facts").at(-1)!.own).toBe(true);
    expect(page.of("server")).toHaveLength(1); // only what is new
    node.now = load({ requests: 3, waiting: 1 });
    await until(() => page.of("server").length === 2 && second.of("server").length === 2);
    // A model from elsewhere, then ours again.
    p.know({ own: false, model: "Other" });
    await until(() => node.idle);
    p.know({ own: true, model: "Ours" });
    await until(() => page.of("server").length === 3);
    // Its pi is gone for a moment.
    p.leave();
    await until(() => node.idle && page.of("gone").length);
    page.close();
    second.close();
    const again = await ada.pi("one");
    again.know({ own: true });
    const third = await ada.page(rowOf(again));
    await until(() => third.of("server").length);
    third.close();
    await until(() => node.idle);
  });

  test("nothing breaks when it can't be known", async () => {
    const s = new Site();
    (s.app.remote["d"].loads! as unknown as { look: () => never }).look = () => { throw new Error("no"); };
    const said = console.error;
    const lines: string[] = [];
    console.error = (...l) => void lines.push(l.join(" "));
    try {
      const ada = s.person("Ada");
      const p = await ada.pi("one", { can: ["server"] });
      p.know({ own: true });
      const page = await ada.page(rowOf(p));
      await until(() => page.of("snap").at(-1)?.last);
      expect([heard(p), page.of("server")]).toEqual([[], []]);
      p.leave();
      page.close();
    } finally {
      console.error = said;
    }
    expect(new Set(lines)).toEqual(new Set(["remote: the load isn't known: Error"]));
  });

  describe("for a pi that isn't shared", () => {
    const PATH = "/v1/remote/load";
    const follow = (s: Site, key: string) => Page.open(((url: string, init: RequestInit) => fetch(url, { ...init, headers: { authorization: `Bearer ${key}` } })) as typeof fetch, `${s.base}${PATH}`);

    test("a stream for its key: at once, then what is new, in the same round as for those that are shared", async () => {
      const s = new Site();
      const node = played(s);
      const ada = s.person("Ada");
      const [one, pi] = [await follow(s, ada.key), await ada.pi("one", { can: ["server"] })];
      await until(() => one.of("server").length && heard(pi).length);
      expect(one.of("server")).toEqual([load()]);
      const [r, a] = [node.rounds, node.asked];
      await until(() => node.rounds >= r + 3);
      expect(node.asked - a).toBe(node.rounds - r);
      await Bun.sleep(350);
      expect(one.events).toHaveLength(1);
      node.now = load({ state: "offline", slots: null, requests: null, waiting: null, speed: null, watts: null, temp: null });
      await until(() => one.of("server").length === 2);
      pi.leave();
      one.close();
      await until(() => node.idle && !s.app.loadStreams.busy);
    });

    test("ends with its key or its account; only so many at once", async () => {
      const s = new Site();
      const node = played(s);
      const [ada, bob] = [s.person("Ada"), s.person("Bob")];
      expect((await fetch(`${s.base}${PATH}`)).status).toBe(401);
      expect((await s.key("sk-inf-wrong", PATH, "GET")).status).toBe(401);
      const [hers, his] = [await follow(s, ada.key), await follow(s, bob.key)];
      expect((await ada.ask("DELETE", `/api/keys/${ada.keyId}`)).status).toBe(200);
      await until(() => hers.ended);
      expect([his.ended, (await s.key(ada.key, PATH, "GET")).status]).toEqual([false, 401]);
      const more = await Promise.all(Array.from({ length: 19 }, () => follow(s, bob.key)));
      const over = await s.key(bob.key, PATH, "GET");
      expect([over.status, over.headers.get("retry-after")]).toEqual([429, "60"]);
      s.app.store.db.run("UPDATE users SET disabled = 1 WHERE id = ?", [bob.id]);
      s.app.loadStreams.recheck();
      await until(() => his.ended && more.every((p) => p.ended));
      await until(() => node.idle);
    });
  });

  test("numbers of the node that this person's requests are at, without a word about whose they are", () => {
    const node = (id: string, slots: number | null, running: number, waiting: number, slicing: number) => ({ id, slots, busy: { running, waiting }, queue: { turns: { slicing }, pace: { perS: id === "a" ? 61.7 : 0 } }, name: `Secret ${id}` });
    const [a, b] = [node("a", 4, 4, 2, 2), node("b", null, 0, 0, 1)];
    let [watts, temp]: [number, number | null] = [313, 78.4];
    let looked = 0;
    const pool = { nodeOf: (u: string) => (u === "ada" ? a : u === "bob" ? b : null) as never, trouble: null as "starting" | "offline" | null };
    let at = 0;
    const next = loads(pool, { wattsOf: (id) => (looked++, id === "a" ? watts : null), tempOf: (id) => (id === "a" ? temp : null) }, () => at);
    const round = (ms = 5000) => ((at += ms), next());
    let of = round();
    const none = { slots: null, requests: null, waiting: null, speed: null, watts: null, temp: null };
    expect([of("ada"), of("ada"), of("bob"), of("eve")]).toEqual([load({ requests: 6, waiting: 2 }), load({ requests: 6, waiting: 2 }), { ...none, state: "ready", requests: 0, waiting: 0, speed: 0 }, { ...none, state: null }]);
    expect(looked).toBe(2);
    // Some went to the node another way: this queue doesn't know them, and yet some of them wait.
    a.busy = { running: 4, waiting: 5 };
    a.queue.turns.slicing = 0;
    expect(round()("ada")).toMatchObject({ requests: 9, waiting: 5 });
    [a.busy, a.queue.turns.slicing] = [{ running: 4, waiting: 2 }, 2];
    pool.trouble = "starting";
    expect(round()("eve")).toEqual({ ...none, state: "starting" });
    [watts, temp] = [317, 79.2]; // not clearly others
    of = round();
    expect([of("ada").watts, of("ada").temp]).toEqual([310, 78]);
    [watts, temp] = [319, 80];
    expect(round()("ada")).toMatchObject({ watts: 320, temp: 80 });
    // A new load shows within 2 s, on a straight way; what jumps up and down in between hardly does.
    [watts, temp] = [520, 80];
    const way = Array.from({ length: 25 }, () => round(100)("ada").watts!);
    expect(way[0]).toBe(320);
    expect([Math.abs(way[10]! - 420) <= 20, way[24]]).toEqual([true, 520]);
    expect(way.every((w, i) => i === 0 || (w >= way[i - 1]! && w - way[i - 1]! <= 20))).toBe(true);
    const seen = Array.from({ length: 40 }, (_, i) => ((watts = 520 + (i % 2 ? 60 : -60)), round(100)("ada").watts!));
    expect([Math.min(...seen) >= 510, Math.max(...seen) <= 530]).toEqual([true, true]);
    // Nobody asked for a while: what was before doesn't count.
    watts = 60;
    expect(round()("ada").watts).toBe(60);
    temp = null;
    expect(round()("ada").temp).toBe(null);
    expect([steady(44, null, 10, 8), steady(52, 40, 10, 8), steady(47, 40, 10, 8)]).toEqual([40, 50, 40]);
  });
});
