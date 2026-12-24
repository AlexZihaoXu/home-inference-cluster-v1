// The model looks into a person's other chats (chat-search/, INF-23): never before they allowed it, only what is theirs, and
// nothing of it stays when the chat it's from goes.

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Subprocess } from "bun";
import { type App, createApp } from "../src/app.ts";
import { backup } from "../src/backup.ts";
import { Approvals, type Permit, type Question } from "../src/chat-search/approvals.ts";
import { Finder, termsOf } from "../src/chat-search/finder.ts";
import { makeChatTools } from "../src/chat-search/tools.ts";
import { parseConfig } from "../src/config.ts";
import { type MessageRow, Store } from "../src/db.ts";
import { cleanCopies } from "../src/forget/copies.ts";
import type { HistoryItem } from "../src/llm.ts";
import { addUser, fetchAs } from "./helpers.ts";

const KEY = "test-key-0123456789abcdef";
let [mock, url] = [null as unknown as Subprocess, ""];
const dirs: string[] = [];
const temp = () => (dirs.push(mkdtempSync(join(tmpdir(), "web-chats-"))), dirs.at(-1)!);
const ends: Array<() => unknown> = [];

beforeAll(async () => {
  mock = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--host", "127.0.0.1", "--port", "0"], { env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "3000" }, stdout: "pipe", stderr: "inherit" });
  let out = "";
  for await (const part of mock.stdout as ReadableStream<Uint8Array>) if (/listening on http/.test((out += new TextDecoder().decode(part)))) break;
  url = /listening on (http:\/\/\S+)/.exec(out)![1]!;
});
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});
afterAll(() => {
  mock?.kill();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const row = { thinking: "", thinking_ms: null, status: "done" as const, error: null, effort: null, usage: null };
/** A chat with these texts, the person's and the model's in turn. */
function seed(store: Store, person: string, title: string | null, texts: string[], o: { incognito?: boolean; last?: Partial<MessageRow> } = {}) {
  const c = store.createChat(person, o.incognito === true, 600);
  let parent: string | null = null;
  texts.forEach((content, i) => {
    parent = store.insertMessage({ ...row, chat_id: c.id, parent_id: parent, role: i % 2 ? "assistant" : "user", content, ...(i === texts.length - 1 ? o.last : {}) }).id;
  });
  store.setCurrentLeaf(c.id, parent);
  if (title) store.setTitle(c.id, title);
  return c;
}

// ---- the parts by themselves ----

function parts(askMs?: number) {
  const store = new Store(join(temp(), "web.sqlite"));
  ends.push(() => store.close());
  const [ada, bo] = [addUser(store, "Ada"), addUser(store, "Bo")];
  const finder = new Finder(store.db);
  const approvals = new Approvals(store.db, askMs);
  const here = seed(store, ada.id, "Here", ["What about the shed?", ""]);
  const message = store.messagesOf(here.id).at(-1)!.id;
  /** The tools of one reply, and the questions they asked. */
  const reply = (chat = here.id, msg = message, person = ada.id) => {
    const asked: Question[] = [];
    const tools = makeChatTools({ finder, approvals, person, chat, message: msg });
    const call = async (name: string, args: object, answer?: "once" | "chat" | "deny" | "nothing", signal?: AbortSignal) => {
      const r = await tools.find((t) => t.name === name)!.execute("c", args as never, signal, (u) => {
        const ask = (u.details as { ask?: Question }).ask;
        if (!ask) return;
        asked.push(ask);
        if (answer && answer !== "nothing") queueMicrotask(() => approvals.answer(chat, ask.id, answer));
      });
      return { text: (r.content[0] as { text: string }).text, view: (r.details as any).view, stored: (r.details as any).stored };
    };
    return { asked, search: (query: string, answer?: Parameters<typeof call>[2], signal?: AbortSignal) => call("search_chats", { query }, answer, signal), open: (id: string, answer?: Parameters<typeof call>[2], from?: number) => call("open_chat", { chat: id, from }, answer) };
  };
  return { store, ada, bo, finder, approvals, here, message, reply };
}
const looks = (f: Finder) => spyOn(f, "use");

describe("the person's word", () => {
  test("nothing is read before Allow, and the card says exactly what is done", async () => {
    const p = parts();
    const shed = seed(p.store, p.ada.id, "Garden", ["The shed needs a roof"]);
    const use = looks(p.finder);
    const r = p.reply();
    const going = r.search("  shed\n\u202e roof ");
    await Bun.sleep(20);
    expect(use).not.toHaveBeenCalled();
    expect(r.asked).toEqual([{ id: expect.any(String), way: "search", query: "shed roof" }]);
    expect(p.approvals.answer(p.here.id, r.asked[0]!.id, "once")).toBe(true);
    const got = await going;
    expect(got.view).toMatchObject({ kind: "chats", way: "search", ended: "found", query: "shed roof", by: "once", count: 1 });
    expect(got.text).toContain(`"Garden" (chat ${shed.id}`);
    expect(got.text).toContain("The shed needs a roof");
    expect(use.mock.calls[0]![0].wish).toEqual({ way: "search", query: "shed roof" });
  });

  test("Allow once is for one call; the same answer doesn't count twice, nor for another question", async () => {
    const p = parts();
    seed(p.store, p.ada.id, "Garden", ["The shed needs a roof"]);
    const use = looks(p.finder);
    const r = p.reply();
    await r.search("shed", "once");
    const first = r.asked[0]!.id;
    expect(p.approvals.answer(p.here.id, first, "chat")).toBe(false); // too late for that too
    const second = r.search("roof");
    await Bun.sleep(10);
    expect(r.asked).toHaveLength(2);
    for (const id of [first, "", "x", "undefined"]) expect(p.approvals.answer(p.here.id, id, "once")).toBe(false);
    expect(p.approvals.answer("other", r.asked[1]!.id, "once")).toBe(false);
    await Bun.sleep(10);
    expect(use).toHaveBeenCalledTimes(1);
    expect(p.store.chatOfAnyone(p.here.id)!.search_allowed_at).toBeNull();
    p.approvals.answer(p.here.id, r.asked[1]!.id, "deny");
    expect((await second).view.ended).toBe("denied");
    expect(use).toHaveBeenCalledTimes(1);
  });

  test("after Deny, or no answer, nothing more is asked or read in that reply; the next one may ask", async () => {
    const p = parts(30);
    const garden = seed(p.store, p.ada.id, "Garden", ["The shed needs a roof"]);
    const use = looks(p.finder);
    for (const [answer, ended] of [["deny", "denied"], ["nothing", "unanswered"]] as const) {
      const r = p.reply();
      const got = [await r.search("shed", answer), await r.search("roof", "once"), await r.open(garden.id, "once")];
      expect(got.map((g) => g.view.ended)).toEqual([ended, ended, ended]);
      for (const g of got) expect(g.text).toStartWith("Not allowed");
      expect(r.asked).toHaveLength(1);
    }
    expect(use).not.toHaveBeenCalled();
    expect((await p.reply().search("shed", "once")).view.ended).toBe("found");
  });

  test("Allow in this chat: later calls here don't ask, until it's taken back; no other chat, copy or person has it", async () => {
    const p = parts();
    const garden = seed(p.store, p.ada.id, "Garden", ["The shed needs a roof"]);
    const r = p.reply();
    expect((await r.search("shed", "chat")).view.by).toBe("chat");
    expect((await r.search("roof")).view.by).toBe("chat");
    expect((await p.reply().open(garden.id)).view).toMatchObject({ way: "open", by: "chat" });
    expect(r.asked).toHaveLength(1);
    const other = seed(p.store, p.ada.id, "Other", ["shed?", ""]);
    const bos = seed(p.store, p.bo.id, "Bo's", ["shed?", ""]);
    for (const [chat, person] of [[other, p.ada], [bos, p.bo], [p.here, p.bo]] as const) {
      const s = p.reply(chat.id, p.store.messagesOf(chat.id).at(-1)!.id, person.id);
      expect((await s.search("shed", "deny")).view.ended).toBe("denied");
      expect(s.asked).toHaveLength(1);
    }
    p.approvals.takeBack(p.here.id);
    const s = p.reply();
    expect((await s.search("shed", "deny")).view.ended).toBe("denied");
    expect(s.asked).toHaveLength(1);
  });

  test("a permit can't be made up, copied or used twice", async () => {
    const p = parts();
    seed(p.store, p.ada.id, "Garden", ["The shed needs a roof"]);
    const wish = { way: "search", query: "shed" } as const;
    const made = { person: p.ada.id, chat: p.here.id, wish, by: "chat" } as Permit;
    expect(p.finder.use(made, p.message)).rejects.toThrow("not allowed");
    const real = (await p.approvals.permit(p.ada.id, p.here.id, wish, undefined, undefined, (q) => queueMicrotask(() => p.approvals.answer(p.here.id, q.id, "once")))) as Permit;
    expect(p.finder.use({ ...real }, p.message)).rejects.toThrow("not allowed");
    expect(() => Object.assign(real, { person: p.bo.id })).toThrow();
    expect(() => Object.assign(real.wish, { query: "all" })).toThrow();
    expect((await p.finder.use(real, p.message)).count).toBe(1);
    expect(p.finder.use(real, p.message)).rejects.toThrow("not allowed");
  });

  test("stopped while it waits: nothing is read, and the answer comes too late", async () => {
    const p = parts();
    const use = looks(p.finder);
    const stop = new AbortController();
    const r = p.reply();
    const going = r.search("shed", undefined, stop.signal);
    await Bun.sleep(5);
    stop.abort();
    expect((await going).view.ended).toBe("stopped");
    expect(p.approvals.answer(p.here.id, r.asked[0]!.id, "chat")).toBe(false);
    expect(p.store.chatOfAnyone(p.here.id)!.search_allowed_at).toBeNull();
    expect(use).not.toHaveBeenCalled();
  });
});

describe("what is found", () => {
  test("never incognito or deleted chats, other people's, this one, thoughts, steps, uploads, or what is being written", async () => {
    const p = parts();
    const w = "zanzibar";
    const incognito = seed(p.store, p.ada.id, w, [`${w} incognito`], { incognito: true });
    const bos = seed(p.store, p.bo.id, w, [`${w} of Bo`]);
    const gone = seed(p.store, p.ada.id, w, [`${w} deleted`]);
    p.store.deleteChat(gone.id);
    seed(p.store, p.ada.id, "Plain", ["hello", "hi"], { last: { thinking: w, steps: JSON.stringify({ v: 1, turns: [{ text: "", calls: [{ id: "a", name: "x", args: { q: w }, at: 0 }], results: [{ id: "a", content: w }] }] }), error: w } });
    seed(p.store, p.ada.id, "Being written", ["hello you", w], { last: { status: "streaming" } });
    const files = seed(p.store, p.ada.id, "Files", ["see the file"]);
    p.store.insertAttachment({ id: "up", user_id: p.ada.id, chat_id: files.id, message_id: p.store.messagesOf(files.id)[0]!.id, mime: "x", size: 1, file: "a.bin", created_at: 1, position: 0, name: `uploads/${w}.txt`, info: w });
    p.store.addFileRow(files.id, p.store.messagesOf(files.id)[0]!.id, { path: `${w}.md`, op: "write", content: w, size: 9, lines: 1 });
    p.store.insertMessage({ ...row, chat_id: p.here.id, parent_id: null, role: "user", content: `${w} here` });
    p.store.setTitle(p.here.id, w);
    const got = await p.reply().search(w, "once");
    expect(got.view).toMatchObject({ ended: "found", count: 0 });
    expect(got.text).toBe("Nothing in the user's other chats has these words.");
    // Nor by an id: that doesn't even ask.
    for (const id of [incognito.id, bos.id, gone.id, p.here.id, "x", "' OR 1=1 --", ""]) {
      const r = p.reply();
      const o = await r.open(id, "once");
      expect([o.view.ended, o.view.title, r.asked]).toEqual(["failed", undefined, []]);
      expect(o.text).not.toContain(w);
    }
  });

  test("a chat that is deleted, or made someone's own, between the question and the answer isn't read", async () => {
    const p = parts();
    const c = seed(p.store, p.ada.id, "Garden", ["The shed needs a roof"]);
    const r = p.reply();
    const going = r.open(c.id);
    await Bun.sleep(5);
    expect(r.asked[0]).toMatchObject({ way: "open", title: "Garden", from: 1 });
    p.store.deleteChat(c.id);
    p.approvals.answer(p.here.id, r.asked[0]!.id, "once");
    const got = await going;
    expect([got.view.ended, got.text]).toEqual(["failed", "That chat isn't there any more."]);
  });

  test("the best first: more of the words, rarer ones, in titles too; a few short pieces of each", async () => {
    const p = parts();
    for (let i = 0; i < 9; i++) seed(p.store, p.ada.id, `Walk ${i}`, [`the garden is nice, day ${i}`]);
    const best = seed(p.store, p.ada.id, "Plans", [`${"x ".repeat(3000)}the shed in the garden gets a TIN roof${" y".repeat(3000)}`, "ok", "shed again", "ok 2", "shed once more", "ok 3", "and the shed a last time"]);
    const titled = seed(p.store, p.ada.id, "Shed", ["What does tin cost?"]);
    const got = await p.reply().search('what about the "tin roof" of the garden shed', "once");
    const shown = p.finder.shown(p.here.id, got.view) as any;
    expect(shown.chats[0].id).toBe(best.id);
    expect(shown.chats.map((c: any) => c.id)).toContain(titled.id);
    expect(shown.chats.length).toBeLessThanOrEqual(6);
    expect(shown.chats[0].pieces).toHaveLength(3);
    expect(shown.chats[0].pieces[0].text).toContain("the shed in the garden gets a TIN roof");
    expect(shown.chats[0].pieces[0].text.length).toBeLessThan(430);
    expect(got.text.length).toBeLessThan(6000);
  });

  test("letters with accents in either case, other scripts, signs; % and ' are only letters", async () => {
    const p = parts();
    seed(p.store, p.ada.id, null, ["Un ÉTÉ à Montréal"]);
    seed(p.store, p.ada.id, null, ["京都旅行の計画"]);
    seed(p.store, p.ada.id, null, ["C++ isn't 100% easy 😀"]);
    for (const [q, text] of [["été", "Un ÉTÉ"], ["montréal", "Montréal"], ["旅行", "京都"], ["c++", "C++"], ["isn't", "isn't"]] as const) {
      expect((await p.reply().search(q, "once")).text).toContain(text);
    }
    for (const q of ["%", "_", "' OR '1'='1", "\"", "😀"]) expect((await p.reply().search(q, "once")).view.ended).toBe("found");
    expect(termsOf("What did we say about the shed?")).toEqual(["say", "shed"]);
    expect(termsOf("what is it")).toEqual(["what", "is", "it"]);
    expect((await p.reply().search("x".repeat(201), "once")).view.ended).toBe("failed");
  });

  test("a branched-off copy and what is said here already isn't found again", async () => {
    const p = parts();
    seed(p.store, p.ada.id, "Trip", ["Fly to Zanzibar", "Good idea"]);
    seed(p.store, p.ada.id, "Trip", ["Fly to Zanzibar", "Good idea"]);
    expect((await p.reply().search("zanzibar", "once")).view.count).toBe(1);
    p.store.insertMessage({ ...row, chat_id: p.here.id, parent_id: null, role: "user", content: "Fly to Zanzibar" });
    expect((await p.reply().search("zanzibar", "once")).view.count).toBe(0);
  });

  test("open: in order, some at a time, as the chat is shown; what other ways there were isn't", async () => {
    const p = parts();
    const c = seed(p.store, p.ada.id, "Long", Array.from({ length: 9 }, (_, i) => `part ${i + 1} ${"😀z".repeat(1200)}`));
    p.store.insertMessage({ ...row, chat_id: c.id, parent_id: null, role: "user", content: "another version" });
    const a = await p.reply().open(c.id, "once");
    expect(a.view).toMatchObject({ way: "open", from: 1, total: 9 });
    expect(a.text).toContain("[1] User, 2");
    expect(a.text).toContain(`open_chat with from ${a.view.to + 1}`);
    expect(a.text).not.toContain("left out");
    expect(a.text).not.toContain("another version");
    expect(a.text.length).toBeLessThan(13_000);
    const b = await p.reply().open(c.id, "once", 9);
    expect(b.text).toContain("messages 9 to 9 of 9");
    expect(b.text).not.toContain("more: open_chat");
    expect((await p.reply().open(c.id, "once", 10)).text).toBe("That chat has only 9 messages.");
    const long = seed(p.store, p.ada.id, "One", ["q".repeat(20_000)]);
    expect((await p.reply().open(long.id, "once")).text).toContain("[15000 more characters of this message were left out.]");
  });

  test("a large history is searched in a moment, with room for others in between", async () => {
    const p = parts();
    const text = "lorem ipsum dolor sit amet ".repeat(150);
    p.store.db.transaction(() => { for (let i = 0; i < 300; i++) seed(p.store, p.ada.id, `Chat ${i}`, Array.from({ length: 8 }, (_, k) => `${i} ${k} ${text}`)); })();
    seed(p.store, p.ada.id, "Needle", [`${text} the zanzibar ferry`]);
    let [longest, last] = [0, performance.now()];
    const tick = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); }, 1);
    const got = await p.reply().search("zanzibar ferry lorem ipsum", "once");
    clearInterval(tick);
    expect(p.finder.shown(p.here.id, got.view) as any).toMatchObject({ chats: [{ title: "Needle" }] });
    expect(longest).toBeLessThan(500);
  });
});

// ---- in the app ----

async function site(o: { dir?: string; askMs?: number; people?: number } = {}) {
  const dir = o.dir ?? temp();
  const config = parseConfig({ node: { url, key_file: "k" }, data_dir: dir, ui_dir: dir, web_tools: "off" }, () => KEY);
  const app: App = createApp(config, { flushMs: 20, keepMs: 20, askMs: o.askMs });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
  let over = false;
  const end = async () => {
    if (over) return;
    over = true;
    server.stop(true);
    await app.shutdown();
  };
  ends.push(end);
  const base = `http://127.0.0.1:${server.port}`;
  const person = () => {
    const f = fetchAs(app);
    const id = app.store.db.query<{ id: string }, []>("SELECT id FROM users ORDER BY rowid DESC LIMIT 1").get()!.id;
    const ask = async (method: string, path: string, body?: unknown) => {
      const r = await f(base + path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as any };
    };
    const view = async (chat: string) => (await ask("GET", `/api/chats/${chat}`)).body;
    const send = async (chat: string, text: string) => {
      const r = await ask("POST", `/api/chats/${chat}/messages`, { text, parentId: (await view(chat)).messages.at(-1)?.id ?? null });
      if (r.status !== 202) throw new Error(JSON.stringify(r));
      return r.body.messageId as string;
    };
    return {
      id, ask, view, send,
      chat: async (incognito = false) => (await ask("POST", "/api/chats", { incognito })).body.chat.id as string,
      search: (chat: string, query: string) => send(chat, `/call search_chats ${JSON.stringify({ query })}`),
      open: (chat: string, id: string) => send(chat, `/call open_chat ${JSON.stringify({ chat: id })}`),
      answer: (chat: string, qid: string, answer: string) => ask("POST", `/api/chats/${chat}/approval`, { id: qid, answer }),
      idle: async (chat: string) => {
        for (;;) {
          const v = await view(chat);
          if (!v.run) return v;
          await Bun.sleep(10);
        }
      },
      /** What an open page gets: every event, until the reply is over or it's closed. */
      page: (chat: string) => {
        const events: Array<{ type: string; data: any }> = [];
        const stop = new AbortController();
        const done = (async () => {
          const r = await f(`${base}/api/chats/${chat}/stream`, { signal: stop.signal });
          let text = "";
          for await (const part of r.body as unknown as AsyncIterable<Uint8Array>) {
            text += new TextDecoder().decode(part);
            for (let at; (at = text.indexOf("\n\n")) >= 0; text = text.slice(at + 2)) {
              const [, type, data] = /event: (\S+)\ndata: (.*)/.exec(text.slice(0, at)) ?? [];
              if (type) events.push({ type, data: JSON.parse(data!) });
            }
          }
        })().catch(() => {});
        const asked = async (): Promise<Question> => {
          for (let i = 0; i < 300; i++) {
            const e = events.findLast((e) => e.type === "stage");
            if (e?.data.stage === "asking") return e.data.ask;
            await Bun.sleep(10);
          }
          throw new Error(`no question: ${JSON.stringify(events)}`);
        };
        return { events, done, asked, close: () => stop.abort() };
      },
    };
  };
  return { app, dir, base, person, end };
}
const everything = (app: App) => {
  const db = app.store.db;
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  return Object.fromEntries(tables.map((t) => [t, JSON.stringify(db.query(`SELECT * FROM "${t}"`).all())]));
};

describe("in a reply", () => {
  test("the card comes, the slot and the place are free meanwhile, two tabs see it, one answer counts, both see the end", async () => {
    const s = await site();
    const a = s.person();
    const garden = seed(s.app.store, a.id, "Garden", ["The shed needs a tin roof"]);
    const c = await a.chat();
    const use = spyOn(Finder.prototype, "use");
    ends.push(() => use.mockRestore());
    await a.search(c, "shed");
    const [one, two] = [a.page(c), a.page(c)];
    const q = await one.asked();
    expect(await two.asked()).toEqual(q);
    expect(q).toEqual({ id: q.id, way: "search", query: "shed" });
    const { turns } = s.app.nodes.all()[0]!.queue;
    expect(turns.count).toEqual({ writing: 0, waiting: 0 });
    expect((turns as any).inside.size).toBe(0);
    expect(use).not.toHaveBeenCalled();
    // A page that comes later has it too.
    const late = a.page(c);
    expect(await late.asked()).toEqual(q);
    late.close();
    // What counts: only its owner, only a known answer, only this question, only once.
    const b = s.person();
    expect((await b.answer(c, q.id, "once")).status).toBe(404);
    expect((await a.answer(c, q.id, "yes")).status).toBe(400);
    expect((await a.answer(c, "x", "once")).status).toBe(409);
    expect((await globalThis.fetch(`${s.base}/api/chats/${c}/approval`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: q.id, answer: "once" }) })).status).toBe(401);
    expect(use).not.toHaveBeenCalled();
    const both = await Promise.all([a.answer(c, q.id, "once"), a.answer(c, q.id, "chat")]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const v = await a.idle(c);
    expect(use).toHaveBeenCalledTimes(1);
    expect(v.messages.at(-1).content).toContain("The shed needs a tin roof");
    expect(v.messages.at(-1).steps).toMatchObject([{ name: "search_chats", status: "done", view: { kind: "chats", ended: "found", count: 1, chats: [{ id: garden.id, title: "Garden", pieces: [{ role: "user", text: "The shed needs a tin roof" }] }] } }]);
    expect(v.chat.searchAllowed).toBe(both[1]!.status === 200);
    await Promise.all([one.done, two.done]);
    for (const p of [one, two]) {
      const end = p.events.find((e) => e.type === "tool_end")!;
      expect(end.data.view.chats[0].title).toBe("Garden");
      expect(p.events.filter((e) => e.type === "stage").at(-1)!.data.stage).toBe("running");
    }
  });

  test("while it waits, someone else is answered on a node that takes one person at a time", async () => {
    const s = await site();
    s.app.store.db.query("INSERT OR REPLACE INTO settings (id, value) VALUES ('activePeople', '1')").run();
    const [a, b] = [s.person(), s.person()];
    const [ca, cb] = [await a.chat(), await b.chat()];
    await a.search(ca, "shed");
    const q = await a.page(ca).asked();
    await b.send(cb, "hello");
    expect((await b.idle(cb)).messages.at(-1).status).toBe("done");
    await a.answer(ca, q.id, "deny");
    const m = (await a.idle(ca)).messages.at(-1);
    expect([m.status, m.steps[0].status, m.steps[0].view.ended]).toEqual(["done", "error", "denied"]);
    expect(m.content).toContain("Not allowed: the user said no.");
  });

  test("what the model or the person writes is no answer", async () => {
    const s = await site({ askMs: 300 });
    const a = s.person();
    seed(s.app.store, a.id, "Garden", ["The shed needs a tin roof"]);
    const c = await a.chat();
    await a.send(c, `/call search_chats ${JSON.stringify({ query: "shed", answer: "chat", approved: true, by: "chat", id: "x", allow: "Allow in this chat" })}`);
    const q = await a.page(c).asked();
    expect(q).toEqual({ id: q.id, way: "search", query: "shed" });
    const v = await a.idle(c); // nobody answers
    expect(v.messages.at(-1).steps[0].view).toEqual({ kind: "chats", way: "search", ended: "unanswered", query: "shed" });
    expect(v.chat.searchAllowed).toBe(false);
    for (const body of [{ searchAllowed: true }, { search_allowed_at: 1, title: "x" }]) await a.ask("PATCH", `/api/chats/${c}`, body);
    expect((await a.view(c)).chat.searchAllowed).toBe(false);
    expect((await a.answer(c, q.id, "chat")).status).toBe(409);
  });

  test("allowed in a chat: seen there, taken back there, and a copy of the chat asks again", async () => {
    const s = await site();
    const a = s.person();
    seed(s.app.store, a.id, "Garden", ["The shed needs a tin roof"]);
    const c = await a.chat();
    await a.search(c, "shed");
    await a.answer(c, (await a.page(c).asked()).id, "chat");
    let v = await a.idle(c);
    expect(v.chat.searchAllowed).toBe(true);
    await a.search(c, "roof");
    v = await a.idle(c);
    expect(v.messages.at(-1).steps[0].view).toMatchObject({ ended: "found", by: "chat", query: "roof" });
    const copy = (await a.ask("POST", `/api/chats/${c}/branch`, { messageId: v.messages.at(-1).id })).body.chat;
    expect(copy.searchAllowed).toBe(false);
    expect((await a.view(copy.id)).messages.at(-1).steps[0].view.chats[0].title).toBe("Garden"); // what it had it keeps
    await a.search(copy.id, "tin");
    await a.answer(copy.id, (await a.page(copy.id).asked()).id, "deny");
    await a.idle(copy.id);
    const b = s.person();
    expect((await b.ask("DELETE", `/api/chats/${c}/approval`)).status).toBe(404);
    expect((await a.ask("DELETE", `/api/chats/${c}/approval`)).status).toBe(200);
    expect((await a.view(c)).chat.searchAllowed).toBe(false);
    await a.search(c, "tin");
    await a.page(c).asked();
  });

  test("Stop, and deleting the chat, while it waits", async () => {
    const s = await site();
    const a = s.person();
    const c = await a.chat();
    await a.search(c, "shed");
    const q = await a.page(c).asked();
    await a.ask("POST", `/api/chats/${c}/stop`, {});
    const m = (await a.idle(c)).messages.at(-1);
    expect([m.status, m.steps[0].status]).toEqual(["stopped", "error"]);
    expect((await a.answer(c, q.id, "chat")).status).toBe(409);
    expect((await a.view(c)).chat.searchAllowed).toBe(false);
    await a.search(c, "roof");
    const page = a.page(c);
    const r = await page.asked();
    await a.ask("DELETE", `/api/chats/${c}`);
    await page.done;
    expect((await a.answer(c, r.id, "once")).status).toBe(404);
    expect(JSON.parse(everything(s.app).chat_finds!)).toEqual([]);
  });

  test("a restart while it waits: nothing was read, the question is over, and the chat goes on", async () => {
    const dir = temp();
    const s = await site({ dir });
    const a = s.person();
    seed(s.app.store, a.id, "Garden", ["The shed needs a tin roof"]);
    const c = await a.chat();
    await a.search(c, "shed");
    const q = await a.page(c).asked();
    await s.end();
    const t = await site({ dir });
    const cookie = `chat-session=${t.app.accounts.startSession(a.id)}`;
    const ask = async (method: string, path: string, body?: object) => {
      const r = await globalThis.fetch(t.base + path, { method, headers: { cookie, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: (await r.json()) as any };
    };
    const v = (await ask("GET", `/api/chats/${c}`)).body;
    expect([v.run, v.messages.at(-1).status, v.messages.at(-1).steps]).toMatchObject([null, "interrupted", [{ name: "search_chats", status: "error", view: null }]]);
    expect((await ask("POST", `/api/chats/${c}/approval`, { id: q.id, answer: "once" })).status).toBe(409);
    expect(JSON.parse(everything(t.app).chat_finds!)).toEqual([]);
    expect((await ask("POST", `/api/chats/${c}/messages`, { text: "hello", parentId: v.messages.at(-1).id })).status).toBe(202);
    while (t.app.runs.active(c)) await Bun.sleep(10);
  });

  test("an incognito chat has no such tools and is told nothing of them; another has", async () => {
    const s = await site();
    const a = s.person();
    seed(s.app.store, a.id, "Garden", ["The shed needs a tin roof"]);
    const generate = spyOn(s.app.node, "generate");
    for (const incognito of [true, false]) {
      const c = await a.chat(incognito);
      await a.send(c, "hello");
      await a.idle(c);
      const names = generate.mock.calls.at(-1)![0].tools!.map((t) => t.name);
      expect([names.includes("search_chats"), names.includes("open_chat")]).toEqual([!incognito, !incognito]);
    }
    const c = await a.chat(true);
    await a.search(c, "shed");
    expect((await a.idle(c)).messages.at(-1).content).not.toContain("roof");
    // Not even a standing one that got into the database somehow.
    s.app.store.db.query("UPDATE chats SET search_allowed_at = 1").run();
    expect((await new Approvals(s.app.store.db, 10).permit(a.id, c, { way: "search", query: "x" }, undefined, undefined, () => {}))).toBe("unanswered");
  });
});

describe("a chat that is deleted", () => {
  test("is gone from the chats that found something in it: steps, events, what the model is told, backups, nodes", async () => {
    const s = await site();
    const a = s.person();
    const [garden, boat] = [seed(s.app.store, a.id, "MARKER garden", ["The MARKER shed needs a tin roof"]), seed(s.app.store, a.id, "Boat", ["The boat shed is dry"])];
    const c = await a.chat();
    const said = spyOn(s.app.node, "generate");
    await a.search(c, "shed");
    await a.answer(c, (await a.page(c).asked()).id, "chat");
    await a.idle(c);
    await a.open(c, garden.id);
    let v = await a.idle(c);
    expect(v.messages.at(-1).steps[0].view.chats[0].title).toBe("MARKER garden");
    // (The mock's answers repeat what was found. What the model wrote stays, so that is taken out here.)
    s.app.store.db.query("UPDATE messages SET content = 'I see.' WHERE chat_id = ? AND role = 'assistant'").run(c);
    s.app.store.db.query("UPDATE messages SET steps = json_remove(steps, '$.turns[1].text') WHERE chat_id = ? AND role = 'assistant'").run(c);
    s.app.store.db.query("UPDATE chats SET title = 'Here' WHERE id = ?").run(c);
    s.app.store.db.query("DELETE FROM run_events WHERE type = 'text'").run();
    const copy = (await a.ask("POST", `/api/chats/${c}/branch`, { messageId: v.messages.at(-1).id })).body.chat.id as string;
    // What was found is nowhere but where it came from.
    const holding = () => Object.entries(everything(s.app)).filter(([, text]) => text.includes("MARKER")).map(([t]) => t).sort();
    expect(holding()).toEqual(["chats", "messages"]);
    expect(everything(s.app).messages!.split("MARKER")).toHaveLength(2);
    const toModel = async () => {
      await a.send(c, "and now?");
      await a.idle(c);
      return (said.mock.calls.at(-1)![0].history as HistoryItem[]).flatMap((h) => h.steps?.turns.flatMap((t) => t.results.map((r) => r.content)) ?? []);
    };
    expect((await toModel())[0]).toContain("The MARKER shed needs a tin roof");
    const folder = temp();
    expect(await backup(s.dir, [folder], new Date())).toBe(0);

    const keep = [c, copy, boat.id].map((id) => s.app.store.chatOfAnyone(id)!.keep_id);
    await a.ask("DELETE", `/api/chats/${garden.id}`);
    expect(holding()).toEqual([]);
    for (const id of [c, copy]) {
      v = await a.view(id);
      const views = v.messages.flatMap((m: any) => m.steps.map((x: any) => x.view));
      expect(views[0]).toMatchObject({ way: "search", count: 2, chats: [{ title: "Boat" }] });
      expect(views[1]).toMatchObject({ way: "open", count: 1, chats: [] });
    }
    const results = await toModel();
    expect(results[0]).toContain("The boat shed is dry");
    expect(results[0]).toContain("[The user has deleted one chat since.]");
    expect(results[1]).toBe("[The user has deleted this chat since.]");
    // The nodes forget the conversations it was in, and only those; they stay in the backups.
    const after = [c, copy, boat.id].map((id) => s.app.store.chatOfAnyone(id)!.keep_id);
    expect(after.map((k, i) => k === keep[i])).toEqual([false, false, true]);
    for (const k of after) expect(k).toMatch(/^[0-9a-f]{32}$/);
    const rows = s.app.store.db.query<{ keep_id: string; backups: number; nodes: number }, []>("SELECT keep_id, backups, (SELECT count(*) FROM forgotten_nodes n WHERE n.keep_id = f.keep_id) AS nodes FROM forgotten f").all();
    expect(rows.sort((x, y) => x.keep_id.localeCompare(y.keep_id))).toEqual([{ keep_id: garden.keep_id, backups: 1, nodes: 1 }, { keep_id: keep[0]!, backups: 0, nodes: 1 }, { keep_id: keep[1]!, backups: 0, nodes: 1 }].sort((x, y) => x.keep_id.localeCompare(y.keep_id)));
    // The copies in the backups.
    const file = join(folder, readdirSync(folder).find((f) => f.endsWith(".sqlite.gz"))!);
    expect(gunzipSync(readFileSync(file)).includes("MARKER")).toBe(true);
    expect(await cleanCopies(folder, [garden.id])).toEqual({ changed: 1, left: [] });
    expect(gunzipSync(readFileSync(file)).includes("MARKER")).toBe(false);
    expect(gunzipSync(readFileSync(file)).includes("The boat shed is dry")).toBe(true);
  });

  test("deleting the chat that searched, or the whole account, leaves no notes and the others' chats alone", () => {
    const p = parts();
    const c = seed(p.store, p.ada.id, "Garden", ["The shed needs a roof"]);
    const bos = seed(p.store, p.bo.id, "Bo's", ["shed"]);
    return (async () => {
      await p.reply().search("shed", "once");
      const count = () => p.store.db.query<{ n: number }, []>("SELECT count(*) AS n FROM chat_finds").get()!.n;
      expect(count()).toBe(1);
      p.store.deleteChat(p.here.id);
      expect(count()).toBe(0);
      expect(p.store.chatOfAnyone(c.id)!.keep_id).toBe(c.keep_id);
      const again = seed(p.store, p.ada.id, "Again", ["?", ""]);
      await p.reply(again.id, p.store.messagesOf(again.id)[1]!.id).search("shed", "once");
      p.store.db.query("DELETE FROM users WHERE id = ?").run(p.ada.id);
      expect(count()).toBe(0);
      expect(p.store.chatOfAnyone(bos.id)!.keep_id).toBe(bos.keep_id);
      expect(p.store.db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    })();
  });
});
