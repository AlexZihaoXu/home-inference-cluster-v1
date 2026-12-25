// The admin's list of requests (INF-9): what each row says, filters and pages, and that what isn't use stays out of the sums.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { type Count, type Course, Ledger, type Use } from "../src/usage/ledger.ts";
import { OUTCOMES, type RequestRow, Requests, SOURCES } from "../src/usage/requests.ts";
import { fetchAs } from "./helpers.ts";

const KEY = "test-key-0123456789abcdef";
const MODEL = "mock-nemochonk_mxfp4";
let mock: Subprocess;
let nodeUrl = "";
const root = mkdtempSync(join(tmpdir(), "web-requests-"));
const open = new Set<Site>();

beforeAll(async () => {
  mock = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--port", "0"], {
    env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "1500", MOCK_SLOTS: "1" }, stdout: "pipe", stderr: "inherit",
  });
  const reader = (mock.stdout as ReadableStream<Uint8Array>).getReader();
  nodeUrl = /listening on (http:\/\/\S+)/.exec(new TextDecoder().decode((await reader.read()).value))![1]!;
  reader.releaseLock();
  writeFileSync(join(root, "key"), KEY, { mode: 0o600 });
});
afterEach(async () => {
  for (const s of [...open]) await s.stop();
});
afterAll(() => {
  mock?.kill();
  rmSync(root, { recursive: true, force: true });
});

type Row = Omit<RequestRow, "person"> & { person: { id: string; name: string } | null; modelName: string };
interface Page { requests: Row[]; more: boolean; also: Row[]; choices: { people: Array<{ id: string; name: string }>; removed: boolean; keys: Array<{ id: string; name: string; person: string; deleted: boolean }>; nodes: Array<{ id: string; name: string }> } }

class Site {
  static n = 0;
  readonly app: App;
  private readonly server: ReturnType<typeof Bun.serve>;
  constructor(raw: object = {}, readonly dir = join(root, `s${Site.n++}`)) {
    this.app = createApp(parseConfig({ node: { url: nodeUrl, key_file: join(root, "key"), model: MODEL }, data_dir: dir, web_tools: "off", ...raw }, (p) => readFileSync(p, "utf8")), { flushMs: 20, keepMs: 20 });
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (q, s) => this.app.fetch(q, s) });
    open.add(this);
  }
  async stop() {
    if (!open.delete(this)) return;
    this.server.stop(true);
    await this.app.shutdown();
  }
  as(name: string, role: "admin" | "user" = "user") {
    const f = fetchAs(this.app, name, role);
    const id = this.app.store.db.query<{ id: string }, [string]>("SELECT id FROM users WHERE name = ? ORDER BY rowid DESC").get(name)!.id;
    const ask = async (method: string, path: string, body?: unknown) => {
      const r = await f(`http://127.0.0.1:${this.server.port}${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as any };
    };
    const list = async (q = "") => (await ask("GET", `/api/admin/requests?period=all${q}`)).body as Page;
    const say = async (text: string, effort = "low") => {
      const { chat } = (await ask("POST", "/api/chats", {})).body;
      await ask("POST", `/api/chats/${chat.id}/messages`, { text, effort });
      return {
        id: chat.id as string,
        stop: () => ask("POST", `/api/chats/${chat.id}/stop`, {}),
        reply: async () => {
          for (;;) {
            const v = (await ask("GET", `/api/chats/${chat.id}`)).body;
            if (!v.run) return v.messages.at(-1);
            await Bun.sleep(5);
          }
        },
      };
    };
    return { id, ask, get: (p: string) => ask("GET", p), list, say };
  }
  add(at: number | string, use: Partial<Use>, c: Partial<Count> = {}, how?: Partial<Course>) {
    new Ledger(this.app.store.db, () => (typeof at === "number" ? at : Date.parse(at))).open({ category: "chat", model: MODEL, ...use })(
      { input: 100, cached: 0, output: 10, thinking: null, estimated: false, ...c },
      how && { counts: true, outcome: "done", waited: 0, first: 1, paused: 0, wrote: 1, took: 2, ...how },
    );
  }
}
const until = async (what: () => unknown | Promise<unknown>, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};
const REFUSED = { counts: false, outcome: "failed", error: "queue_full", first: null, wrote: null } as const;

describe("the list", () => {
  test("who, through what, the parts of the prompt, times; removed accounts and old rows", async () => {
    const s = new Site();
    const [boss, ada, bo] = [s.as("Boss", "admin"), s.as("Ada"), s.as("Bo")];
    s.add("2026-12-01T10:00:00Z", { person: ada.id }, { input: 1000, cached: 900 }); // from before the list
    s.add("2026-12-02T10:00:00Z", { person: ada.id, category: "key", key: { id: "k1", name: "Laptop" } }, { input: 1000, cached: 900, disk: 800, added: 70, output: 50, thinking: 20 },
      { waited: 100.4, first: 1500.6, paused: 30, wrote: 500, took: 3000 });
    s.add("2026-12-03T10:00:00Z", { person: bo.id, category: "title" }, { input: 0, output: 0 }, { ...REFUSED, took: 12 });
    s.app.accounts.remove(bo.id);
    const { requests, more, choices } = await boss.list();
    expect(more).toBe(false);
    expect(requests).toEqual([
      { id: 3, at: Date.parse("2026-12-03T10:00:00Z"), person: null, category: "title", key: null, keyDeleted: false, model: MODEL, modelName: MODEL, node: null, counts: false, input: 0, cached: 0, disk: null, added: null, output: 0, thinking: null, estimated: false, source: null, outcome: "failed", error: "queue_full", waited: 0, first: null, paused: 0, wrote: null, took: 12 },
      { id: 2, at: Date.parse("2026-12-02T10:00:00Z"), person: { id: ada.id, name: "Ada" }, category: "key", key: "Laptop", keyDeleted: true, model: MODEL, modelName: MODEL, node: null, counts: true, input: 1000, cached: 900, disk: 800, added: 70, output: 50, thinking: 20, estimated: false, source: "disk", outcome: "done", error: null, waited: 100, first: 1501, paused: 30, wrote: 500, took: 3000 },
      { id: 1, at: Date.parse("2026-12-01T10:00:00Z"), person: { id: ada.id, name: "Ada" }, category: "chat", key: null, keyDeleted: false, model: MODEL, modelName: MODEL, node: null, counts: true, input: 1000, cached: 900, disk: null, added: null, output: 10, thinking: null, estimated: false, source: null, outcome: null, error: null, waited: null, first: null, paused: null, wrote: null, took: null },
    ]);
    expect(choices).toEqual({ people: [{ id: ada.id, name: "Ada" }], removed: true, keys: [{ id: "k1", name: "Laptop", person: ada.id, deleted: true }], nodes: [] });
    expect((await boss.list("&person=removed")).requests.map((r) => r.id)).toEqual([3]);
    expect((await boss.list("&also=1,3&outcome=done")).also.map((r) => r.id)).toEqual([3, 1]);
    // A key that was given another name has it everywhere.
    s.add("2026-12-04T10:00:00Z", { person: ada.id, category: "key", key: { id: "k1", name: "Old laptop" }, model: "other" });
    expect((await boss.list("&via=key:k1")).requests.map((r) => r.key)).toEqual(["Old laptop", "Old laptop"]);
  });

  test("the node: its name, also once it's gone, and a filter", async () => {
    const s = new Site();
    const boss = s.as("Boss", "admin");
    await s.app.nodes.look();
    const here = s.app.nodes.all()[0]!;
    s.app.store.db.query("INSERT INTO node_changes (at, node_id, node_name, what) VALUES (1, 'gone1', 'Attic', 'Paused'), (2, 'gone1', 'Old attic', 'Removed')").run();
    [here.id, "gone1", "gone2", undefined].forEach((node, i) => s.add(1000 + i, { person: boss.id, node }));
    const { requests, choices } = await boss.list();
    expect(requests.map((r) => r.node)).toEqual([null, "Removed node", "Old attic", here.name]);
    expect(choices.nodes.map((n) => n.name).sort()).toEqual([here.name, "Old attic", "Removed node"].sort());
    expect((await boss.list("&node=gone1")).requests.map((r) => r.node)).toEqual(["Old attic"]);
  });

  test("only for admins; wrong filters are refused", async () => {
    const s = new Site();
    const [boss, ada] = [s.as("Boss", "admin"), s.as("Ada")];
    expect((await ada.get(`/api/admin/requests?person=${ada.id}`)).status).toBe(403);
    for (const q of ["via=x", "via=key:", "cache=hot", "outcome=x", "person=a%20b", "node=a%20b", "before=1", "before=a-b", "period=x", "tz=Nowhere"]) expect([q, (await boss.get(`/api/admin/requests?${q}`)).status]).toEqual([q, 400]);
  });

  test("days are the viewer's", async () => {
    const s = new Site();
    const boss = s.as("Boss", "admin");
    for (const h of ["04:59", "05:00"]) s.add(`2026-12-10T${h}:00Z`, { person: boss.id });
    s.add("2026-12-11T04:59:59.999Z", { person: boss.id });
    s.add("2026-12-11T05:00:00Z", { person: boss.id });
    expect((await boss.get("/api/admin/requests?period=custom&from=2026-12-10&to=2026-12-10&tz=America/Toronto")).body.requests.map((r: Row) => r.id)).toEqual([3, 2]);
  });

  test("every filter and every page: the same as going through all rows", () => {
    const s = new Site();
    s.as("Boss", "admin");
    const people = [s.as("Ada"), s.as("Bo"), s.as("Cleo")];
    let seed = 7;
    const any = <T>(list: readonly T[]): T => list[(seed = (seed * 48271) % 2147483647) % list.length]!;
    s.app.store.db.transaction(() => {
      for (let i = 0; i < 1500; i++) {
        const category = any(["chat", "chat", "title", "key"] as const);
        const input = any([0, 100, 100, 100]);
        const cached = any([0, 40, 90]);
        s.add(1_000_000 + any([0, 0, 1, 2]) + Math.floor(i / 6), { person: any(people).id, category, model: any(["m1", "m2"]), ...(category === "key" ? { key: any([{ id: "k1", name: "A" }, { id: "k2", name: "B" }]) } : {}) },
          { input, cached, disk: any([null, 0, cached]) }, any([undefined, {}, {}, { outcome: "stopped" }, REFUSED, { outcome: "running", counts: false }]));
      }
    })();
    s.app.accounts.remove(people[2]!.id);
    const list = new Requests(s.app.store.db);
    const all = list.rows(s.app.store.db.query<{ id: number }, []>("SELECT id FROM usage").all().map((r) => r.id), 0);
    expect(all).toHaveLength(1500);
    expect(new Set(all.map((r) => r.source)).size).toBe(4);
    for (const person of [undefined, people[0]!.id, "removed", "nobody"]) for (const via of [{}, { category: "chat" }, { category: "key" }, { category: "key", key: "k2" }] as const)
      for (const source of [undefined, ...SOURCES]) for (const outcome of [undefined, ...OUTCOMES]) for (const span of [{ start: 0, end: 9e12 }, { start: 1_000_100, end: 1_000_200 }]) {
        const want = all.filter((r) => (person === undefined || (r.person ?? "removed") === person) && (!("category" in via) || r.category === via.category) && (!("key" in via) || r.key === "B")
          && (!source || r.source === source) && (!outcome || r.outcome === outcome) && r.at >= span.start && r.at < span.end).map((r) => r.id);
        const got: number[] = [];
        for (let after: { at: number; id: number } | undefined; ; ) {
          const p = list.page({ person, ...via, source, outcome }, span, 40, after);
          got.push(...p.ids);
          if (!p.more) break;
          expect(p.ids).toHaveLength(40);
          const last = all.find((r) => r.id === p.ids.at(-1))!;
          after = { at: last.at, id: last.id };
        }
        expect(got).toEqual(want);
      }
  }, 20_000);
});

describe("what is written down", () => {
  test("a chat and its title: done, with times that fit together, and nothing that was said", async () => {
    const s = new Site();
    const [boss, ada] = [s.as("Boss", "admin"), s.as("Ada")];
    const t0 = Date.now();
    const chat = await s.app.node.refresh().then(() => ada.say("my secret /short"));
    const m = await chat.reply();
    const page = await boss.list();
    expect(page.requests.map((r) => [r.category, r.person?.name, r.outcome, r.counts, r.source])).toEqual([["title", "Ada", "done", true, "new"], ["chat", "Ada", "done", true, "new"]]);
    const r = page.requests[1]!;
    expect(r.at).toBeGreaterThanOrEqual(t0);
    expect(r).toMatchObject({ input: m.stats.promptTokens, output: m.stats.outputTokens });
    expect(Math.abs(r.first! - m.stats.ttftMs)).toBeLessThan(150); // what the person saw under the reply; the two clocks start a little apart, more so on a busy machine
    expect(r.waited!).toBeLessThanOrEqual(r.first!);
    expect(r.first!).toBeLessThanOrEqual(r.took!);
    expect(r.wrote!).toBeGreaterThan(0);
    const everything = JSON.stringify([page, s.app.store.db.query("SELECT * FROM usage").all(), s.app.store.db.query("SELECT * FROM usage_lines").all()]);
    expect(everything).not.toContain(chat.id);
    expect(everything).not.toMatch(/secret/);
  });

  test("running: in the list from the start, waiting and then writing; stopped while it waits", async () => {
    const s = new Site({ slice_tokens: 65536 });
    const [boss, ada, bo] = [s.as("Boss", "admin"), s.as("Ada"), s.as("Bo")];
    const a = await ada.say("tell me /long", "xhigh");
    await until(async () => (await boss.list()).requests[0]?.first != null);
    const b = await bo.say("hello /short");
    await until(async () => (await boss.list()).requests.length === 2);
    await Bun.sleep(60);
    const [two, one] = (await boss.list("&outcome=running")).requests;
    expect(one).toMatchObject({ person: { name: "Ada" }, outcome: "running", counts: true });
    expect(one!.took).toBeGreaterThan(one!.first!);
    expect(two).toMatchObject({ person: { name: "Bo" }, outcome: "running", counts: false, waited: null, first: null });
    expect((await boss.get("/api/admin/usage?period=all")).body.total.requests).toBe(1);
    await b.stop();
    await a.stop();
    await Promise.all([a.reply(), b.reply()]);
    const [gone, cut] = (await boss.list()).requests;
    expect(gone).toMatchObject({ outcome: "stopped", counts: false, input: 0, output: 0, first: null });
    expect(gone!.waited).toBeGreaterThanOrEqual(50);
    expect(gone!.took).toBeGreaterThanOrEqual(gone!.waited!);
    expect(cut).toMatchObject({ outcome: "stopped", counts: true, estimated: true, wrote: null });
    expect((await boss.list("&outcome=running")).requests).toEqual([]);
  }, 20_000);

  test("refused, broken off, and no node at all: in the list, not in the sums", async () => {
    const s = new Site();
    const [boss, ada] = [s.as("Boss", "admin"), s.as("Ada")];
    await (await ada.say("no [mock-error]")).reply();
    await (await ada.say("please /error")).reply();
    const [half, none] = (await boss.list()).requests;
    expect(none).toMatchObject({ outcome: "failed", error: "engine_error", counts: false, first: null, output: 0, source: null });
    expect(half).toMatchObject({ outcome: "failed", error: "engine_error", counts: true });
    const usage = async () => (await boss.get(`/api/admin/usage/${ada.id}?period=all`)).body;
    expect((await usage()).total.requests).toBe(1);

    const off = new Site({ node: { url: "http://127.0.0.1:1", key_file: join(root, "key") } });
    const [other, cleo] = [off.as("Other", "admin"), off.as("Cleo")];
    await (await cleo.say("anyone there?")).reply();
    expect((await other.list(`&person=${cleo.id}`)).requests).toMatchObject([{ outcome: "failed", error: "no_node", counts: false, node: null, model: "", input: 0 }]);
    const { body } = await other.get("/api/admin/usage?period=all");
    expect(body).toMatchObject({ everUsed: false, total: { requests: 0 } });
    expect(body.people.find((p: any) => p.id === cleo.id)).toMatchObject({ requests: 0, lastUse: null });
  }, 20_000);

  test("the server stops or is killed: what was running failed", async () => {
    const s = new Site();
    const ada = s.as("Ada");
    s.add(Date.now(), { person: ada.id }, {}, { outcome: "running", took: null }); // killed: it never said how it ended
    await ada.say("tell me /long", "xhigh");
    await until(() => s.app.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM usage WHERE first > 1").get()!.n === 1);
    await s.stop();
    const again = new Site({}, s.dir);
    const rows = (await again.as("Boss", "admin").list()).requests;
    expect(rows.map((r) => [r.outcome, r.error, r.took !== null])).toEqual([["failed", "server_stopped", true], ["failed", "server_stopped", false]]);
  }, 20_000);

  test("a node's error text never gets in, only a plain code", () => {
    const s = new Site();
    const ada = s.as("Ada");
    for (const error of ["engine_error", "", "You wrote: my secret", "x".repeat(99)]) s.add(5, { person: ada.id }, {}, { ...REFUSED, error });
    expect(s.app.store.db.query<{ error: string }, []>("SELECT error FROM usage ORDER BY id").all().map((r) => r.error)).toEqual(["engine_error", "node_error", "node_error", "node_error"]);
  });
});
