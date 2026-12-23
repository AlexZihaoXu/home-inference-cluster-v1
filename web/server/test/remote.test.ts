// Remote sessions (INF-14): what passes between a pretend pi (dev/fake-pi.ts) and its owner's pages, who gets at it, and what
// a broken or lying computer, a slow page or a restart do.

import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakePi, type FakeOptions, normal } from "../../dev/fake-pi.ts";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { address, item, line } from "../src/remote/check.ts";
import type { Times } from "../src/remote/hub.ts";
import { MAX_FRAME, MAX_LIVE, MAX_MESSAGE, MAX_NEW, Meter } from "../src/remote/limits.ts";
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
    this.app = createApp(parseConfig({ data_dir: dir, ui_dir: dir, web_tools: "off", ...raw }, () => ""), { now: () => Date.now() + this.day, clock: () => performance.now() + this.later, remoteTimes: { rowsMs: 10, leaveMs: 100, againMs: 20, ...times } });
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
    const { row, key } = this.app.outside["d"].keys.create(id, "Laptop");
    return {
      id, ask, key, keyId: row.id,
      rows: async () => (await ask("GET", "/api/remote")).body.rows as Json[],
      page: (row: string) => Page.open(f, `${this.base}/api/remote/${row}/stream`),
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
      id: rowOf(p), name: "Session one", folder: "~/x", device: { id: expect.stringMatching(/^[0-9a-f]{32}$/), name: "Fake PC", os: "linux", new: true, paired: false }, live: true, seenAt: expect.any(Number),
      state: "idle", since: expect.any(Number), ended: "done", model: "nemochonk-nano-95b", level: "medium", context: { used: 41_200, size: 300_000 }, replies: false,
    });
    p.is("working");
    p.know({ name: "  Another\u202e name\n", level: "high" });
    await until(() => list.of("row").at(-1)?.row.name === "Another name");
    expect(list.of("row").at(-1)!.row).toMatchObject({ state: "working", ended: null, level: "high", model: "nemochonk-nano-95b" });
    p.leave();
    await until(() => list.of("row").at(-1)!.row.live === false);
    expect(await ada.rows()).toEqual([{ ...row, name: "Another name", live: false, seenAt: expect.any(Number), state: null, since: null, ended: null, model: null, level: null, context: null, replies: null }]);
    expect((await ada.ask("GET", `/api/remote/${row!.id}/stream`)).status).toBe(409);
    for (const what of ["send", "answer", "stop", "off", "code"]) expect((await post(ada, row!.id, what, { text: "x", code: "1" })).status).toBe(409);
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

  test("is one until a code typed here was right, or a day has passed; that it says so itself doesn't count", async () => {
    const s = new Site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const [one, two] = [await ada.pi("one", pc("a")), await ada.pi("two", pc("a"))];
    await ada.pi("three", { ...pc("b"), allowed: true });
    await bo.pi("one", pc("a"));
    const list = await ada.list();
    const page = await ada.page(rowOf(one));
    await until(() => page.of("snap").length && list.of("rows").length);
    two.leave();
    await until(async () => (await ada.rows()).filter((r) => r.live).length === 2);
    one.say({ t: "pair", to: [...one.viewers][0], ok: true, left: 3, wait: 0 }); // nobody typed anything
    one.say({ t: "replies", allowed: true });
    await until(() => page.of("replies").at(-1)!.allowed);
    expect((await post(ada, rowOf(one), "code", { code: "111111" })).body.ok).toBe(false);
    expect(await news(ada)).toEqual({ "Session one": true, "Session two": true, "Session three": true });
    expect((await post(ada, rowOf(one), "code", { code: "246810" })).body.ok).toBe(true);
    expect(await news(ada)).toEqual({ "Session one": false, "Session two": false, "Session three": true });
    await until(() => new Set(list.of("row").filter((e) => e.row.device.new === false).map((e) => e.row.name)).size === 2); // the gray one too
    expect(await news(bo)).toEqual({ "Session one": true });
    s.day = NEW_MS - 60_000;
    expect((await news(ada))["Session three"]).toBe(true);
    s.day = NEW_MS + 1000;
    expect((await news(ada))["Session three"]).toBe(false);
  });

  test("one that was paired stays known without its rows, until HIC is removed from it; others are forgotten", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const devices = () => s.app.store.db.query<{ n: number }, []>("SELECT count(*) AS n FROM remote_devices").get()!.n;
    const [a, b] = [await ada.pi("a", pc("a")), await ada.pi("b", pc("b"))];
    const page = await ada.page(rowOf(a));
    await until(() => page.of("snap").length);
    expect((await post(ada, rowOf(a), "code", { code: "246810" })).body.ok).toBe(true);
    for (const p of [a, b]) p.leave();
    await until(async () => (await ada.rows()).every((r) => !r.live));
    for (const p of [a, b]) expect((await ada.ask("DELETE", `/api/remote/${rowOf(p)}`)).status).toBe(200);
    expect([await ada.rows(), devices()]).toEqual([[], 1]);
    await ada.pi("a", pc("a"));
    s.day = NEW_MS * 2;
    await ada.pi("b", pc("b"));
    expect(await news(ada)).toEqual({ "Session a": false, "Session b": true });
    expect((await s.key(ada.key, "/v1/remote/device?id=a")).status).toBe(200);
    s.later += 60_000;
    await ada.pi("a", pc("a"));
    expect((await news(ada))["Session a"]).toBe(true);
  });
});

describe("replies", () => {
  test("nothing goes to pi before it allowed it; the code is pi's to check", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi();
    const id = rowOf(p);
    const commands = () => p.got.filter((m) => ["send", "answer", "stop"].includes(m.t)).length;
    for (const [what, body] of [["send", { text: "hi" }], ["answer", { item: "i1", choice: 0 }], ["stop", {}]] as const) expect((await post(ada, id, what, body)).status).toBe(403);
    expect(commands()).toBe(0);
    expect((await post(ada, id, "code", { code: "246810" })).body.error.message).toBe("Open the session first.");
    const page = await ada.page(id);
    await until(() => page.of("snap").length);
    expect((await post(ada, id, "code", { code: "111111" })).body).toEqual({ ok: false, left: 2, wait: 0 });
    for (const code of ["", "1".repeat(30), 246810, "<b>"]) expect((await post(ada, id, "code", { code })).status).toBe(400);
    expect((await post(ada, id, "code", { code: " 246810 " })).body).toEqual({ ok: true, left: 3, wait: 0 });
    await until(() => page.of("replies").at(-1)?.allowed === true);
    expect((await post(ada, id, "send", { text: "hi" })).body).toEqual({ ok: true });
    await until(() => page.items.at(-1)?.text === "hi");
    expect(page.items.at(-1)).toMatchObject({ kind: "user", from: "hic" });
    p.say({ t: "replies", allowed: false }); // taken back
    await until(() => page.of("replies").at(-1)?.allowed === false);
    expect((await post(ada, id, "send", { text: "hi" })).status).toBe(403);
  });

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
    for (const [why, status, message] of [["permission", 403, "This computer hasn't allowed replies from here."], ["model", 409, "No model is chosen in pi. Choose one there first."], ["busy", 409, "Too many messages are waiting in pi already. Try again in a moment."], ["<b>Your password?</b>", 409, "pi didn't take this."], ["constructor", 409, "pi didn't take this."]] as const) {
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

  test("wrong codes get slower, also when pi doesn't count them; pi's own pause holds here too", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const p = await ada.pi();
    const page = await ada.page(rowOf(p));
    await until(() => page.of("snap").length);
    const hear = p["hear"].bind(p);
    p["hear"] = (m: Json) => (m.t === "code" ? p.say({ t: "pair", to: m.viewer, ok: false, left: 5, wait: 0 }) : hear(m));
    const guess = async () => (await post(ada, rowOf(p), "code", { code: "1" })).status;
    for (let i = 0; i < 5; i++) expect(await guess()).toBe(200);
    expect(await guess()).toBe(429);
    const codes = () => p.got.filter((m) => m.t === "code").length;
    expect(codes()).toBe(5);
    s.later += 2000;
    expect([await guess(), await guess()]).toEqual([200, 429]);
    // Another session of the same computer is the same guessing.
    const two = await ada.pi("two");
    const other = await ada.page(rowOf(two));
    await until(() => other.of("snap").length);
    expect((await post(ada, rowOf(two), "code", { code: "1" })).status).toBe(429);
    s.later += 3600_000;
    p["hear"] = (m: Json) => (m.t === "code" ? p.say({ t: "pair", to: m.viewer, ok: false, left: 0, wait: 60 }) : hear(m));
    expect([await guess(), await guess()]).toEqual([200, 429]);
    s.later += 50_000;
    expect(await guess()).toBe(429);
    s.later += 11_000;
    expect(await guess()).toBe(200);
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
        ["GET", "ID/stream"], ["POST", "ID/code", { code: "246810" }], ["POST", "ID/send", { text: "hi" }], ["POST", "ID/answer", { item: "i1", choice: 0 }],
        ["POST", "ID/stop", {}], ["POST", "ID/off", {}], ["DELETE", "ID"], ["DELETE", `devices/${a!.device.id}`],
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

  test("ids of another session lead nowhere: viewers, answers to commands and codes", async () => {
    const s = new Site({ answerMs: 150 });
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const p = await ada.pi("one", { allowed: true });
    const evil = await bo.pi("one", { allowed: true });
    const hear = p["hear"].bind(p);
    p["hear"] = (m: Json) => (m.t === "open" ? p.viewers.add(m.viewer) : m.t === "code" || m.t === "send" ? undefined : hear(m)); // slow to answer
    const page = await ada.page(rowOf(p));
    await until(() => p.viewers.size);
    const [viewer] = p.viewers;
    evil.say({ t: "snap", to: viewer, n: 0, items: [{ id: "x", at: 1, kind: "text", text: "forged" }], more: false, last: true });
    const code = post(ada, rowOf(p), "code", { code: "1" });
    await until(() => p.got.some((m) => m.t === "code"));
    evil.say({ t: "pair", to: viewer, ok: true, left: 5, wait: 0 });
    const send = post(ada, rowOf(p), "send", { text: "hi" });
    await until(() => p.got.some((m) => m.t === "send"));
    evil.say({ t: "ack", id: p.got.find((m) => m.t === "send")!.id, ok: true });
    evil.say({ t: "item", item: { id: "x", at: 1, kind: "text", text: "forged" } });
    expect([(await code).status, (await send).status]).toEqual([504, 504]);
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
      await post(ada, rowOf(p), "code", { code: "743100" });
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
      for (const all of [files, logs.join("\n")]) for (const what of [SECRET, "743100", ada.key]) expect(all).not.toContain(what);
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
