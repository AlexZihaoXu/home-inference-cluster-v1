// Artifacts (INF-22): versions and where they come from, the model's tools, the pages, programs with a key, and what goes and what
// stays when something is deleted, also in the backups.

import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createApp, type App } from "../src/app.ts";
import { ARTIFACT_LIMITS, ArtifactError, Artifacts, NewerVersion, type Source } from "../src/artifacts/store.ts";
import { backup } from "../src/backup.ts";
import { parseConfig } from "../src/config.ts";
import { migrate, Store } from "../src/db.ts";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { cleanCopies } from "../src/forget/copies.ts";
import { type HistoryItem, type NodeClient, systemPrompt } from "../src/llm.ts";
import type { GenerateSink } from "../src/runs.ts";
import { addUser, fetchAs } from "./helpers.ts";

type Json = Record<string, any>;
const root = mkdtempSync(join(tmpdir(), "web-artifacts-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const temp = () => { const d = join(root, `d${n++}`); mkdirSync(join(d, "attachments"), { recursive: true }); return d; };
const until = async (what: () => unknown, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return; throw new Error("timed out"); };

describe("the store", () => {
  let store: Store;
  let me = "";
  let now = 1000;
  let changed: string[] = [];
  const make = (limits = {}) => new Artifacts(store.db, () => now, (_u, ids) => changed.push(...ids), { ...ARTIFACT_LIMITS, ...limits });
  const key: Source = { kind: "key", key: null as unknown as string };
  beforeEach(() => {
    store = new Store(join(temp(), "web.sqlite"));
    me = addUser(store).id;
    changed = [];
    now = 1000;
  });
  afterEach(() => store.close());

  test("each change is a version with its time, note, size, lines and source; the same text isn't one", () => {
    const a = make();
    const x = a.create(me, { content: "one\n", name: "docs/plan.md", title: "  My \n plan ", source: key });
    expect(x).toMatchObject({ title: "My plan", name: "plan.md", version: 1, createdAt: 1000, updatedAt: 1000, latest: { n: 1, size: 4, lines: 1, note: null } });
    expect(x.id).toMatch(/^art[A-Za-z0-9]{16}$/);
    now = 2000;
    const y = a.update(me, x.id, 1, { content: "one\ntwo\n", note: "  a second\u0000 line ", source: key });
    expect(y.artifact).toMatchObject({ version: 2, createdAt: 1000, updatedAt: 2000, title: "My plan", latest: { n: 2, note: "a second line", added: 1, removed: 0 } });
    expect(a.update(me, x.id, 2, { content: "one\ntwo\n", source: key })).toMatchObject({ same: true, artifact: { version: 2 } });
    expect(a.versions(me, x.id).map((v) => v.n)).toEqual([2, 1]);
    expect([a.text(me, x.id).content, a.text(me, x.id, 1).content]).toEqual(["one\ntwo\n", "one\n"]);
    expect(a.restore(me, x.id, 1)).toMatchObject({ version: 3, latest: { source: { kind: "hand", restored: 1 }, removed: 1 } });
    expect(a.text(me, x.id).content).toBe("one\n");
    expect(new Set(changed)).toEqual(new Set([x.id]));
  });

  test("an update from an older version changes nothing and says so", () => {
    const a = make();
    const { id } = a.create(me, { content: "1", name: "a.md", source: key });
    a.update(me, id, 1, { content: "2", source: key });
    expect(() => a.update(me, id, 1, { content: "3", title: "New", source: key })).toThrow(NewerVersion);
    for (const base of [0, 3, 1.5, NaN]) expect(() => a.update(me, id, base, { content: "3", source: key })).toThrow("has no version");
    expect(a.get(me, id)).toMatchObject({ version: 2, title: "a.md" });
  });

  test("only text, with a name that says so, and within the limits", () => {
    const a = make({ text: 10, count: 2, versions: 3, stored: 40 });
    const add = (content: string, name: unknown = "a.md") => a.create(me, { content, name, source: key });
    for (const name of ["", "  ", null, 5, "a.pdf", "a.PNG"]) expect(() => add("x", name)).toThrow(ArtifactError);
    expect(() => add("a\0b")).toThrow("only hold text");
    expect(() => add("x".repeat(11))).toThrow("can have");
    const x = add("0");
    add("y", "b.md");
    expect(() => add("z")).toThrow("2 artifacts already");
    for (let i = 1; i <= 5; i++) a.update(me, x.id, i, { content: `${i}`, source: key });
    expect(a.versions(me, x.id).map((v) => v.n)).toEqual([6, 5, 4]);
    expect(() => a.text(me, x.id, 1)).toThrow("isn't here");
    for (let i = 6; i < 9; i++) a.update(me, x.id, i, { content: `${i}`.repeat(10), source: key });
    expect(() => a.update(me, x.id, 9, { content: "q".repeat(10), source: key })).toThrow("is full");
    expect(a.get(me, x.id)!.version).toBe(9);
  });

  test("nobody's are found for someone else, and words find them by title, name and newest text", () => {
    const a = make();
    const other = addUser(store, "Bo").id;
    const x = a.create(me, { content: "Tokyo in spring", name: "trip.md", title: "Travel", source: key });
    a.create(me, { content: "nothing", name: "b.md", source: key });
    for (const q of ["tokyo", "TRAVEL spring", "trip"]) expect(a.list(me, q).map((v) => v.id)).toEqual([x.id]);
    expect(a.list(me, "tokyo winter")).toEqual([]);
    expect(a.list(me, "%")).toEqual([]);
    expect([a.list(other), a.get(other, x.id), a.versions(other, x.id)]).toEqual([[], null, []]);
    for (const f of [() => a.text(other, x.id), () => a.update(other, x.id, 1, { content: "", source: key }), () => a.rename(other, x.id, { title: "x" }), () => a.restore(other, x.id, 1)]) expect(f).toThrow("isn't here any more");
    a.remove(other, [x.id]);
    expect(a.get(me, x.id)).not.toBeNull();
  });

  test("a new name; it stays a text's", () => {
    const a = make();
    const { id } = a.create(me, { content: "1", name: "a.md", source: key });
    expect(a.rename(me, id, { title: "Better" })).toMatchObject({ title: "Better", name: "a.md", version: 1 });
    expect(a.rename(me, id, { name: "b.html" })).toMatchObject({ title: "Better", name: "b.html" });
    // Each version keeps the name it had, and gets it back with a restore.
    a.update(me, id, 1, { content: "2", name: "c.md", source: key });
    expect(a.versions(me, id).map((v) => v.name)).toEqual(["c.md", "b.html"]);
    expect(a.restore(me, id, 1)).toMatchObject({ name: "b.html", version: 3, latest: { name: "b.html" } });
    expect(a.update(me, id, 3, { content: "1", name: "d.txt", source: key })).toMatchObject({ same: true, artifact: { name: "d.txt", latest: { n: 3, name: "d.txt" } } });
    expect(() => a.rename(me, id, { title: " " })).toThrow("needs a name");
    expect(() => a.rename(me, id, { name: "b.zip" })).toThrow("Only text");
  });
});

/** The app with a pretend model that does what `script` says. */
class Site {
  readonly app: App;
  private readonly server: ReturnType<typeof Bun.serve>;
  readonly base: string;
  script: Array<[string, Json]> = [];
  tools: string[] = [];
  asked: HistoryItem[] = [];
  constructor(readonly dir = temp(), backups?: string) {
    const node = {
      refresh: async () => {}, status: () => ({}), pickEffort: () => "low", title: async () => "The chat's title",
      generate: async (o: { history: HistoryItem[]; sink: GenerateSink; tools: AgentTool[] }) => {
        this.tools = o.tools.map((t) => t.name);
        this.asked = o.history;
        o.sink.turnStart();
        const calls = this.script.map(([name, args], i) => ({ id: `c${n++}-${i}`, name, args }));
        o.sink.turnEnd(calls);
        for (const c of calls) {
          o.sink.toolStart(c.id);
          const r = await o.tools.find((t) => t.name === c.name)!.execute(c.id, c.args as never);
          o.sink.toolEnd({ id: c.id, name: c.name, isError: (r as { isError?: boolean }).isError === true, content: (r.content[0] as { text: string }).text, view: (r.details as { view: never }).view, ms: 1 });
        }
        o.sink.turnStart();
        o.sink.text("ok");
        o.sink.turnEnd([]);
        return { status: "done" };
      },
    } as unknown as NodeClient;
    this.app = createApp(parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: dir, ui_dir: dir, web_tools: "off", incognito_ttl_s: 60 }, () => "test-key-0123456789abcdef"), {
      node, flushMs: 20, keepMs: 10, ...(backups ? { backups: { folder: backups, clean: (f, ids) => cleanCopies(f, ids) } } : {}),
    });
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => this.app.fetch(r, s) });
    this.base = `http://127.0.0.1:${this.server.port}`;
  }
  async stop() {
    this.server.stop(true);
    await this.app.shutdown();
  }
  person(name = "Ada") {
    const f = fetchAs(this.app, name);
    const id = this.app.store.db.query<{ id: string }, [string]>("SELECT id FROM users WHERE name = ? ORDER BY rowid DESC").get(name)!.id;
    const ask = async (method: string, path: string, body?: unknown) => {
      const r = await f(this.base + path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as Json };
    };
    const get = async (path: string) => (await ask("GET", path)).body;
    const chat = async (incognito = false) => (await ask("POST", "/api/chats", { incognito })).body.chat.id as string;
    const view = async (chat: string) => { for (;;) { const v = await get(`/api/chats/${chat}`); if (!v.run) return v; await Bun.sleep(5); } };
    const say = async (chat: string, ...script: Site["script"]) => {
      this.script = script;
      const v = await view(chat);
      expect((await ask("POST", `/api/chats/${chat}/messages`, { text: "go on", parentId: v.messages.at(-1)?.id ?? null })).status).toBe(202);
      const after = await view(chat);
      return { v: after, last: after.messages.at(-1), steps: after.messages.at(-1).steps as Json[], said: ((JSON.parse(this.app.store.getMessage(after.messages.at(-1).id)!.steps ?? "null")?.turns[0].results ?? []) as Json[]).map((r) => r.content as string) };
    };
    const key = () => {
      const made = this.app.outside["d"].keys.create(id, "Laptop");
      const v1 = async (method: string, path: string, body?: unknown) => {
        const r = await fetch(this.base + path, { method, headers: { authorization: `Bearer ${made.key}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
        return { status: r.status, body: (await r.json()) as Json };
      };
      return { v1, id: made.row.id, secret: made.key };
    };
    return { id, f, ask, get, chat, view, say, key, list: async () => (await get("/api/artifacts")).artifacts as Json[] };
  }
}
const sites: Site[] = [];
const site = (...a: ConstructorParameters<typeof Site>) => { const s = new Site(...a); sites.push(s); return s; };
afterEach(async () => { for (const s of sites.splice(0)) await s.stop(); });

const write = (path: string, content: string, title?: string): [string, Json] => ["write", { path, content, ...(title ? { title } : {}) }];
const publish = (path: string, more: Json = {}): [string, Json] => ["publish_artifact", { path, ...more }];

describe("the model's tools", () => {
  test("publish, then again after a change: the next version of the same artifact, also in a later reply and under another file name", async () => {
    const ada = site().person();
    const c = await ada.chat();
    const one = await ada.say(c, write("plan.md", "a\n", "Our plan"), publish("plan.md"));
    expect(one.steps[1]).toMatchObject({ name: "publish_artifact", status: "done", view: { kind: "artifact", op: "publish", title: "Our plan", name: "plan.md", v: 1, created: true, path: "plan.md" } });
    const [a] = await ada.list();
    expect(a).toMatchObject({ id: one.steps[1]!.view.id, title: "Our plan", version: 1, latest: { source: { kind: "chat", chat: { id: c, title: "The chat's title" }, message: one.last.id } } });
    const edit: [string, Json] = ["edit", { path: "plan.md", edits: [{ oldText: "a", newText: "b\nc" }] }];
    const two = await ada.say(c, edit, publish("plan.md", { note: "More" }), publish("plan.md"));
    expect(two.steps[1]!.view).toMatchObject({ id: a!.id, v: 2, added: 2, removed: 1 });
    expect(two.steps[2]!.view).toMatchObject({ id: a!.id, v: 2, same: true });
    await ada.say(c, ["move", { path: "plan.md", to: "docs/new.md" }], write("docs/new.md", "whole"), publish("docs/new.md"));
    expect(await ada.list()).toMatchObject([{ id: a!.id, version: 3, title: "Our plan", name: "plan.md" }]);
    expect((await ada.get(`/api/artifacts/${a!.id}`)).versions.map((v: Json) => [v.n, v.note])).toEqual([[3, null], [2, "More"], [1, null]]);
  });

  test("from one chat into another and back: a newer version is never written over silently", async () => {
    const ada = site().person();
    const [c, d] = [await ada.chat(), await ada.chat()];
    const id = (await ada.say(c, write("app.html", "<p>1</p>"), publish("app.html", { title: "App" }))).steps[1]!.view.id as string;
    const list = await ada.say(d, ["list_artifacts", {}], ["list_artifacts", { query: "nowhere" }]);
    expect(list.said[0]).toContain(`"App" (app.html), artifact ${id}, version 1`);
    expect(list.said[0]).toContain("from another chat");
    expect(list.said[0]).not.toContain("The chat's title");
    expect(list.steps.map((s) => s.view.count)).toEqual([1, 0]);
    const opened = await ada.say(d, ["open_artifact", { artifact: id }], ["read", { path: "app.html" }], write("app.html", "<p>2</p>"), publish("app.html"));
    expect(opened.steps[0]!.view).toMatchObject({ op: "open", id, v: 1, path: "app.html" });
    expect(opened.said[1]).toContain("<p>1</p>");
    expect(opened.steps[3]!.view).toMatchObject({ id, v: 2 });
    // The first chat's file is of version 1.
    const old = await ada.say(c, write("app.html", "<p>x</p>"), publish("app.html"));
    expect(old.steps[1]).toMatchObject({ status: "error" });
    expect(old.said[1]).toContain("has a newer version by now. This file was made from version 1, and version 2 came");
    expect((await ada.list())[0]!.version).toBe(2);
    // Brought in beside the changed file, and published from there.
    const again = await ada.say(c, ["open_artifact", { artifact: id }], write("app (2).html", "<p>both</p>"), publish("app (2).html", { note: "Both" }));
    expect(again.steps[0]!.view.path).toBe("app (2).html");
    expect(again.steps[2]!.view).toMatchObject({ id, v: 3 });
    // An older version can be looked at, but not published over the newest; opening the same again makes no new file.
    const third = await ada.say(d, ["open_artifact", { artifact: id, version: 1 }], ["open_artifact", { artifact: id, version: 1 }]);
    expect(third.said[0]).toContain("The newest is version 3");
    expect(third.v.files.map((f: Json) => f.path)).toEqual(["app.html", "app (2).html"]);
  });

  test("another file into an artifact needs the version; one of a name that this chat published before is asked about", async () => {
    const ada = site().person();
    const c = await ada.chat();
    const id = (await ada.say(c, write("a.md", "1"), publish("a.md"))).steps[1]!.view.id as string;
    const r = await ada.say(c, write("b.md", "2"), publish("b.md", { artifact: id }), publish("b.md", { artifact: id, version: 7 }), publish("b.md", { artifact: id, version: 1 }), publish("b.md", { artifact: "artNothing" }));
    expect(r.steps.map((s) => s.status)).toEqual(["done", "error", "error", "done", "error"]);
    expect((await ada.list())[0]).toMatchObject({ version: 2, name: "a.md" });
    // Retry: on the new branch the file isn't known to be published.
    ada.key();
    const v = await ada.view(c);
    sites[0]!.script = [write("a.md", "1b"), publish("a.md")];
    expect((await ada.ask("POST", `/api/chats/${c}/retry`, { messageId: v.messages[1].id })).status).toBe(202);
    const again = await ada.view(c);
    expect(again.messages.at(-1).steps[1]).toMatchObject({ status: "error", view: { error: expect.stringContaining(`publish again with artifact ${id} and version 2`) } });
    expect(await ada.list()).toHaveLength(1);
  });

  test("a branch of the chat goes on with the same artifact", async () => {
    const ada = site().person();
    const c = await ada.chat();
    const one = await ada.say(c, write("a.md", "1"), publish("a.md"));
    const d = (await ada.ask("POST", `/api/chats/${c}/branch`, { messageId: one.last.id })).body.chat.id;
    expect((await ada.say(d, write("a.md", "2"), publish("a.md"))).steps[1]!.view).toMatchObject({ id: one.steps[1]!.view.id, v: 2 });
  });

  test("an incognito chat has none of them, and its files can't be saved either", async () => {
    const s = site();
    const ada = s.person();
    const c = await ada.chat(true);
    const { v } = await ada.say(c, write("a.md", "1"));
    expect(s.tools).toContain("write");
    expect(s.tools.filter((t) => t.includes("artifact"))).toEqual([]);
    expect((await ada.ask("POST", `/api/chats/${c}/artifacts`, { file: v.files[0].id })).status).toBe(409);
    expect(await ada.list()).toEqual([]);
    expect(systemPrompt(new Date(), false, false, true, ["write"])).not.toContain("artifact");
    expect(systemPrompt(new Date(), false, false, true, ["publish_artifact"])).toContain("publish_artifact");
    await ada.say(await ada.chat());
    expect(s.tools.filter((t) => t.includes("artifact"))).toEqual(["publish_artifact", "list_artifacts", "open_artifact"]);
  });
});

describe("on the page", () => {
  test("save a chat's file: new, the next version, nothing new, and asked when there is a newer one from elsewhere", async () => {
    const ada = site().person();
    const c = await ada.chat();
    const save = async (more: Json = {}) => (await ada.ask("POST", `/api/chats/${c}/artifacts`, { file: (await ada.view(c)).files[0].id, ...more })).body;
    await ada.say(c, write("a.md", "1", "Notes"));
    const { artifact, created } = await save();
    expect([created, artifact.title, artifact.latest.source]).toEqual([true, "Notes", { kind: "hand", chat: { id: c, title: "The chat's title" } }]);
    expect(await save()).toMatchObject({ same: true, artifact: { version: 1 } });
    await ada.say(c, write("a.md", "2"));
    expect(await save()).toMatchObject({ same: false, artifact: { id: artifact.id, version: 2 } });
    await ada.key().v1("POST", `/v1/artifacts/${artifact.id}`, { content: "from pi", base_version: 2 });
    await ada.say(c, write("a.md", "3"));
    expect(await save()).toMatchObject({ newer: { id: artifact.id, version: 3 } });
    expect(await save({ over: 3 })).toMatchObject({ artifact: { id: artifact.id, version: 4 } });
    expect((await save({ anew: true })).artifact.id).not.toBe(artifact.id);
    expect((await ada.ask("POST", `/api/chats/${c}/artifacts`, { file: "nothing" })).status).toBe(404);
  });

  test("read, rename, restore, delete; the list is told of each on every open page, and only of one's own", async () => {
    const s = site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const follow = async (f: typeof fetch) => {
      const events: Array<[string, Json]> = [];
      const r = await f(`${s.base}/api/artifacts/stream`);
      expect(r.headers.get("content-type")).toStartWith("text/event-stream");
      void (async () => {
        let text = "";
        try {
          for await (const b of r.body as unknown as AsyncIterable<Uint8Array>) {
            text += new TextDecoder().decode(b);
            for (let m; (m = /^(?:retry: \d+|event: (\w+)\ndata: (.*))\n\n/.exec(text)); text = text.slice(m[0].length)) if (m[1]) events.push([m[1], JSON.parse(m[2]!)]);
          }
        } catch { /* it ended */ }
      })();
      await until(() => events.length);
      return events;
    };
    const { v1 } = ada.key();
    const [one, two, his] = [await follow(ada.f), await follow(ada.f), await follow(bo.f)];
    expect(one[0]).toEqual(["list", { artifacts: [] }]);
    const { id } = (await v1("POST", "/v1/artifacts", { name: "a.md", content: "1" })).body;
    await v1("POST", `/v1/artifacts/${id}`, { content: "2", base_version: 1 });
    expect((await ada.ask("PATCH", `/api/artifacts/${id}`, { title: "New name" })).body.artifact.title).toBe("New name");
    expect((await ada.ask("POST", `/api/artifacts/${id}/restore`, { version: 1 })).body.artifact.version).toBe(3);
    for (const v of [3, 0, "x", 9]) expect((await ada.ask("POST", `/api/artifacts/${id}/restore`, { version: v })).status).toBeGreaterThanOrEqual(400);
    expect([await ada.get(`/api/artifacts/${id}/text`), await ada.get(`/api/artifacts/${id}/text?v=2`)]).toEqual([{ n: 3, name: "a.md", content: "1" }, { n: 2, name: "a.md", content: "2" }]);
    expect((await ada.ask("DELETE", `/api/artifacts/${id}`)).status).toBe(200);
    for (const e of [one, two]) {
      await until(() => e.at(-1)![0] === "gone");
      expect(e.slice(1).map(([k, d]) => [k, d.artifact?.version ?? d.id])).toEqual([["artifact", 1], ["artifact", 2], ["artifact", 2], ["artifact", 3], ["gone", id]]);
    }
    expect(his).toHaveLength(1);
    expect((await ada.ask("GET", `/api/artifacts/${id}`)).status).toBe(404);
  });
});

describe("with a key", () => {
  const session = { id: "sess-1", name: "Fix\u202e the bug", folder: "~/work", device: { id: "dev-1", name: "Laptop" } };
  test("create, get, list, update, and never delete", async () => {
    const s = site();
    const ada = s.person();
    const { v1, id: keyId } = ada.key();
    const made = await v1("POST", "/v1/artifacts", { name: "src/report.md", title: "Report", content: "a\n", note: "First", session });
    expect(made).toMatchObject({ status: 201, body: { object: "artifact", title: "Report", name: "report.md", version: 1, note: "First", source: { kind: "session", computer: "Laptop", name: "Fix the bug", folder: "~/work" } } });
    const { id } = made.body;
    expect((await v1("POST", `/v1/artifacts/${id}`, { content: "b\n", base_version: 1 })).body).toMatchObject({ version: 2, source: { kind: "key", name: "Laptop" } });
    expect((await v1("POST", `/v1/artifacts/${id}`, { content: "b\n", base_version: 2 })).body).toMatchObject({ version: 2, unchanged: true });
    const late = await v1("POST", `/v1/artifacts/${id}`, { content: "c", base_version: 1 });
    expect(late).toMatchObject({ status: 409, body: { error: { code: "newer_version" }, artifact: { version: 2 } } });
    expect((await v1("GET", `/v1/artifacts/${id}?version=1`)).body).toMatchObject({ content: "a\n", content_version: 1, version: 2, versions: [{ version: 2 }, { version: 1 }] });
    expect((await v1("GET", "/v1/artifacts?q=report")).body.data).toHaveLength(1);
    expect((await v1("GET", "/v1/artifacts?q=nope")).body.data).toEqual([]);
    expect((await v1("DELETE", `/v1/artifacts/${id}`)).status).toBe(405);
    // The page says where from, and links to the session once HIC knows it.
    expect((await ada.get(`/api/artifacts/${id}`)).versions[1].source.session).toEqual({ computer: "Laptop", name: "Fix the bug", folder: "~/work" });
    s.app.outside["d"].keys.remove(ada.id, keyId);
    expect((await v1("GET", "/v1/artifacts")).status).toBe(401);
    expect((await ada.list())[0]!.latest.source).toEqual({ kind: "key", key: null });
  });

  test("what isn't right is refused in words, someone else's isn't there, and chats aren't named", async () => {
    const s = site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const [a, b] = [ada.key(), bo.key()];
    const c = await ada.chat();
    const id = (await ada.say(c, write("a.md", "1"), publish("a.md"))).steps[1]!.view.id as string;
    const all = JSON.stringify([(await a.v1("GET", "/v1/artifacts")).body, (await a.v1("GET", `/v1/artifacts/${id}`)).body]);
    expect(all).toContain('"source":{"kind":"chat"}');
    for (const secret of [c, "The chat's title"]) expect(all).not.toContain(secret);
    expect((await b.v1("GET", "/v1/artifacts")).body.data).toEqual([]);
    for (const [m, body] of [["GET"], ["POST", { content: "x", base_version: 1 }]] as const) expect((await b.v1(m, `/v1/artifacts/${id}`, body)).status).toBe(404);
    const bad: Array<[unknown, number]> = [["{", 400], ["[]", 400], [{}, 400], [{ content: 5, name: "a.md" }, 400], [{ content: "x" }, 400], [{ content: "x", name: "a.pdf" }, 400], [{ content: "x", name: "a.md", session: { id: "x" } }, 400], [{ content: "x".repeat(ARTIFACT_LIMITS.text + 1), name: "a.md" }, 413], [{ content: "x".repeat(4 * ARTIFACT_LIMITS.text), name: "a.md" }, 413]];
    for (const [body, status] of bad) expect((await a.v1("POST", "/v1/artifacts", body)).status).toBe(status);
    expect((await a.v1("POST", `/v1/artifacts/${id}`, { content: "x" })).body.error).toMatchObject({ param: "base_version" });
    expect((await a.v1("GET", `/v1/artifacts/${id}?version=9`)).status).toBe(404);
    expect((await fetch(`${s.base}/v1/artifacts`)).status).toBe(401);
    expect(await ada.list()).toHaveLength(1);
  });
});

describe("deleting", () => {
  const holds = (dir: string, word: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== ".lock").some((e) => {
    const b = readFileSync(join(e.parentPath, e.name));
    return (e.name.endsWith(".gz") ? Buffer.from(gunzipSync(b)) : b).includes(word);
  });

  test("a chat: its artifacts stay without its name, or go with it if that is wanted; those that only got a version there stay", async () => {
    const s = site();
    const ada = s.person();
    const [c, d] = [await ada.chat(), await ada.chat()];
    const begun = (await ada.say(c, write("a.md", "1"), publish("a.md"))).steps[1]!.view.id as string;
    const other = (await ada.say(d, write("b.md", "1"), publish("b.md"))).steps[1]!.view.id as string;
    await ada.say(c, ["open_artifact", { artifact: other }], write("b.md", "2"), publish("b.md"));
    s.app.store.setTitle(c, "SECRETNAME");
    expect(await ada.get(`/api/chats/${c}/artifacts`)).toEqual({ begun: 1 });
    expect((await ada.get(`/api/artifacts/${other}`)).versions[0].source.chat.title).toBe("SECRETNAME");
    await ada.ask("DELETE", `/api/chats/${c}`);
    expect((await ada.list()).map((a) => a.id).sort()).toEqual([begun, other].sort());
    expect((await ada.get(`/api/artifacts/${begun}`)).versions[0].source).toEqual({ kind: "chat", chat: null });
    s.app.store.forget();
    for (const w of ["SECRETNAME", c]) expect(JSON.stringify(s.app.store.db.query("SELECT * FROM artifact_versions JOIN artifacts ON id = artifact_id").all())).not.toContain(w);
    await ada.ask("DELETE", `/api/chats/${d}?artifacts=1`);
    expect((await ada.list()).map((a) => a.id)).toEqual([begun]);
    expect((await ada.ask("DELETE", "/api/chats/nothing?artifacts=1")).status).toBe(404);
  });

  test("an account: all of theirs, and nobody else's", async () => {
    const s = site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    for (const p of [ada, bo]) await p.key().v1("POST", "/v1/artifacts", { name: "a.md", content: "x" });
    s.app.store.db.query("DELETE FROM users WHERE id = ?").run(ada.id);
    expect(s.app.store.db.query("SELECT user_id FROM artifacts").all()).toEqual([{ user_id: bo.id }]);
    expect(s.app.store.db.query("SELECT count(*) AS n FROM artifact_versions").get()).toEqual({ n: 1 });
    expect(s.app.store.db.query("SELECT backups FROM forgotten").all()).toEqual([{ backups: 1 }]);
  });

  test("from the backups too, no node has to hear of it, and a copy that is put back comes without it", async () => {
    const folder = temp();
    rmSync(join(folder, "attachments"), { recursive: true });
    const s = site(temp(), folder);
    const ada = s.person();
    s.app.store.db.exec("INSERT INTO nodes (id, name, address, place, key_inference, created_at) VALUES ('n1', '', 'http://a', 'a', 'k', 1)");
    const { v1 } = ada.key();
    const { id } = (await v1("POST", "/v1/artifacts", { name: "a.md", content: "MARKER one" })).body;
    await v1("POST", `/v1/artifacts/${id}`, { content: "MARKER two", base_version: 1 });
    await v1("POST", "/v1/artifacts", { name: "b.md", content: "KEEPSAKE" });
    const { share } = (await ada.ask("POST", `/api/artifacts/${id}/share`, { access: "people" })).body;
    await ada.ask("POST", `/api/shares/${share.id}/people`, { email: "chosen@example.com" });
    expect(await backup(s.dir, [folder], new Date(Date.UTC(2026, 0, 1, 9, 17)))).toBe(0);
    const copy = join(folder, readdirSync(folder).find((f) => f.endsWith(".gz"))!);
    const before = readFileSync(copy);
    expect(holds(folder, "MARKER")).toBe(true);
    await ada.ask("DELETE", `/api/artifacts/${id}`);
    expect(holds(s.dir, "MARKER")).toBe(false);
    expect(s.app.store.db.query("SELECT * FROM forgotten_nodes").all()).toEqual([]);
    s.app.sweep();
    expect(JSON.parse(readFileSync(join(folder, "deleted-chats.json"), "utf8")).chats).toMatchObject([{ chat: id }]);
    const list = readFileSync(join(folder, "deleted-chats.json"));
    await until(() => !holds(folder, "MARKER"));
    await until(() => !(s.app.store.db.query("SELECT 1 FROM forgotten").get()));
    expect(holds(folder, "KEEPSAKE")).toBe(true);
    for (const word of [share.token, "chosen@example.com"]) expect([holds(folder, word), holds(s.dir, word)]).toEqual([false, false]);

    const [dir, second] = [temp(), temp()];
    writeFileSync(join(dir, "web.sqlite"), gunzipSync(before));
    writeFileSync(join(second, "deleted-chats.json"), list);
    const again = site(dir, second);
    expect(again.app.store.db.query("SELECT name FROM artifacts").all()).toEqual([{ name: "b.md" }]);
    expect(holds(dir, "MARKER")).toBe(false);
  });

  test("a copy from before there were artifacts is cleaned as ever", async () => {
    const [dir, folder] = [temp(), temp()];
    rmSync(join(folder, "attachments"), { recursive: true });
    const db = new Database(join(dir, "web.sqlite"), { create: true, strict: true });
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db, 21);
    db.exec("INSERT INTO users (id, name, created_at) VALUES ('u', 'U', 1); INSERT INTO chats (id, user_id, title, created_at, updated_at, incognito) VALUES ('a', 'u', 'MARKER', 1, 1, 0)");
    db.close();
    expect(await backup(dir, [folder], new Date(Date.UTC(2026, 0, 1)))).toBe(0);
    expect(await cleanCopies(folder, ["a", "artAAAAAAAAAAAAAAAA"])).toEqual({ changed: 1, left: [] });
    expect(holds(folder, "MARKER")).toBe(false);
  });
});
