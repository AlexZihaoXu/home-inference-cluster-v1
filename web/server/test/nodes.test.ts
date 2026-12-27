// Compute nodes (INF-10): the web server with several mock nodes at once.

import { Database } from "bun:sqlite";
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { migrate } from "../src/db.ts";
import type { NodeModelInfo } from "../src/llm.ts";
import { CUT_OFF, CUT_OFF_BY_ADMIN } from "../src/node-queue.ts";
import { checkAddress, placeOf } from "../src/nodes/address.ts";
import { NO_NODE, NODE_LOADING, NODE_OFFLINE, NODE_PAUSED, together } from "../src/nodes/pool.ts";
import { KeyBox } from "../src/nodes/secrets.ts";
import { NodeStore } from "../src/nodes/store.ts";
import { addUser } from "./helpers.ts";

const INF = "inference-key-0123456789abcdef";
const ADM = "admin-key-0123456789abcdefghij";
const WEB = "web-key-0123456789abcdefghijkl";
const root = mkdtempSync(join(tmpdir(), "web-nodes-"));
const procs: Subprocess[] = [];
const sites = new Set<Site>();
const servers: Array<ReturnType<typeof Bun.serve>> = [];

afterEach(async () => {
  for (const s of [...sites]) await s.stop();
  for (const p of procs.splice(0)) p.kill();
  for (const s of servers.splice(0)) s.stop(true);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const until = async (what: () => unknown | Promise<unknown>, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};

/** A mock node with an admin key and a web key. */
class Mock {
  private constructor(readonly url: string, private readonly proc: Subprocess) {}
  static async start(name: string, env: Record<string, string> = {}, port = "0"): Promise<Mock> {
    const proc = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--port", port], {
      env: { ...process.env, MOCK_NODE_KEY: INF, MOCK_ADMIN_KEY: ADM, MOCK_WEB_KEY: WEB, MOCK_NAME: name, MOCK_TOKENS_PER_S: "1500", MOCK_LOAD_S: "0.2", ...env }, stdout: "pipe", stderr: "inherit",
    });
    procs.push(proc);
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
    const url = /listening on (http:\/\/\S+)/.exec(new TextDecoder().decode((await reader.read()).value))![1]!;
    reader.releaseLock();
    return new Mock(url, proc);
  }
  async set(o: object = {}): Promise<Record<string, number>> {
    return (await fetch(`${this.url}/mock`, { method: "POST", headers: { Authorization: `Bearer ${INF}` }, body: JSON.stringify(o) })).json() as Promise<Record<string, number>>;
  }
  async state(): Promise<Record<string, number>> {
    return (await fetch(`${this.url}/mock`, { headers: { Authorization: `Bearer ${INF}` } })).json() as Promise<Record<string, number>>;
  }
  async kill() {
    this.proc.kill();
    await this.proc.exited;
  }
  get port() {
    return new URL(this.url).port;
  }
}

class Site {
  static n = 0;
  readonly app: App;
  private readonly server: ReturnType<typeof Bun.serve>;
  constructor(raw: Parameters<typeof parseConfig>[0] = {}, readonly dir = join(root, `s${Site.n++}`)) {
    mkdirSync(dir, { recursive: true });
    this.app = createApp(
      parseConfig({ data_dir: dir, ui_dir: dir, web_tools: "off", slice_tokens: 400, ...raw }, (p) => readFileSync(p, "utf8"), (p) => readFileSync(p, "utf8")),
      { flushMs: 5, keepMs: 5, nodeTimes: { checkMs: 60, downMs: [60], passingMs: 30, timeoutMs: 400 } },
    );
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: (r, s) => this.app.fetch(r, s) });
    sites.add(this);
  }
  async stop() {
    if (!sites.delete(this)) return;
    this.server.stop(true);
    await this.app.shutdown();
  }
  as(role: "admin" | "user" = "admin") {
    const user = addUser(this.app.store, role === "admin" ? "Boss" : "Ada", role);
    const cookie = `chat-session=${this.app.accounts.startSession(user.id)}`;
    const ask = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${this.server.port}${path}`, { method, headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as any };
    };
    const raw = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${this.server.port}${path}`, { ...init, headers: { cookie } });
    const view = async (chat: string) => (await ask("GET", `/api/chats/${chat}`)).body;
    return {
      user, ask, raw, view,
      get: (p: string) => ask("GET", p), post: (p: string, b: unknown = {}) => ask("POST", p, b), patch: (p: string, b: unknown) => ask("PATCH", p, b), del: (p: string) => ask("DELETE", p),
      /** A node, added as an admin does. */
      add: async (m: Mock, o: { name?: string; admin?: boolean; web?: boolean } = {}): Promise<string> => {
        const r = await ask("POST", "/api/admin/nodes", { name: o.name ?? "", address: m.url, keys: { inference: INF, ...(o.admin === false ? {} : { admin: ADM }), ...(o.web ? { web: WEB } : {}) }, web: o.web === true });
        if (r.status !== 201) throw new Error(JSON.stringify(r.body));
        return r.body.id;
      },
      say: async (text: string, chat?: string, effort = "none"): Promise<string> => {
        const id = chat ?? (await ask("POST", "/api/chats", {})).body.chat.id;
        const parentId = chat ? (await view(chat)).messages.at(-1).id : null;
        const r = await ask("POST", `/api/chats/${id}/messages`, { text, effort, parentId });
        if (r.status !== 202) throw new Error(JSON.stringify(r.body));
        return id;
      },
      reply: async (chat: string) => {
        await until(async () => !(await view(chat)).run, 15_000);
        return (await view(chat)).messages.at(-1);
      },
    };
  }
  nodeOf = (chat: string) => this.app.nodes.get(this.app.store.chatOfAnyone(chat)?.node_id ?? "")?.name ?? null;
}

describe("the nodes' keys at rest", () => {
  test("the key file is made once, for this user only, and never replaced", () => {
    const path = join(root, "keys", "server.key");
    expect(KeyBox.open(path).made).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const text = readFileSync(path, "utf8");
    expect(KeyBox.open(path).made).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(text);
    writeFileSync(path, "broken");
    expect(() => KeyBox.open(path)).toThrow("doesn't hold a server key");
    expect(readFileSync(path, "utf8")).toBe("broken");
  });

  test("encrypted differently each time; bound to the node and the kind; a changed value or another key opens nothing", () => {
    const [box, other] = [new KeyBox(Buffer.alloc(32, 1)), new KeyBox(Buffer.alloc(32, 2))];
    const [a, b] = [box.seal("node1", "admin", ADM), box.seal("node1", "admin", ADM)];
    expect(a).not.toBe(b);
    expect(a).not.toContain(ADM);
    expect(box.unseal("node1", "admin", a)).toBe(ADM);
    expect(box.unseal("node2", "admin", a)).toBeNull();
    expect(box.unseal("node1", "inference", a)).toBeNull();
    expect(other.unseal("node1", "admin", a)).toBeNull();
    const raw = Buffer.from(a.slice(3), "base64url");
    for (const i of [0, 12, raw.length - 1]) {
      const changed = Buffer.from(raw);
      changed[i]! ^= 1;
      expect(box.unseal("node1", "admin", `v1.${changed.toString("base64url")}`)).toBeNull();
    }
    for (const junk of ["", "v1.", "v1.AAAA", ADM]) expect(box.unseal("node1", "admin", junk)).toBeNull();
  });

  test("a copy of the database alone, and a key moved to another node's row", async () => {
    const [m1, m2] = [await Mock.start("one"), await Mock.start("two")];
    const s = new Site();
    const boss = s.as();
    const [one, two] = [await boss.add(m1), await boss.add(m2, { admin: false })];
    await s.stop();
    const bytes = readFileSync(join(s.dir, "web.sqlite"), "latin1") + readFileSync(join(s.dir, "web.sqlite-wal"), { encoding: "latin1", flag: "a+" });
    for (const k of [INF, ADM]) expect(bytes).not.toContain(k);

    // Moved: node two gets the admin key of node one.
    const db = new Database(join(s.dir, "web.sqlite"), { strict: true });
    db.query("UPDATE nodes SET key_admin = (SELECT key_admin FROM nodes WHERE id = ?) WHERE id = ?").run(one, two);
    db.close();
    const again = new Site({}, s.dir);
    await again.app.nodes.look();
    const node = (await again.as().get(`/api/admin/nodes/${two}`)).body.node;
    expect([node.keys.admin, node.lost, node.state]).toEqual([false, ["admin"], "ready"]);
    expect((await again.as().post(`/api/admin/nodes/${two}/engine`, { action: "stop" })).status).toBe(409);
    await again.stop();

    // Copied without the key file: the server starts, and says what is missing.
    const copy = join(root, "copy");
    mkdirSync(copy);
    copyFileSync(join(s.dir, "web.sqlite"), join(copy, "web.sqlite"));
    const thief = new Site({}, copy);
    await thief.app.nodes.look();
    const list = (await thief.as().get("/api/admin/nodes")).body.nodes;
    expect(list.map((n: any) => [n.state, n.keys.inference, n.lost.includes("inference")])).toEqual([["refused", false, true], ["refused", false, true]]);
    expect(list[0].why).toContain("Enter them again");
    // Entered again, it works again.
    expect((await thief.as().patch(`/api/admin/nodes/${one}`, { keys: { inference: INF } })).body.node.state).toBe("ready");
  });
});

describe("addresses", () => {
  test("made uniform", () => {
    const same = ["http://192.0.2.10:8090", "192.0.2.10:8090", " http://192.0.2.10:8090/ ", "HTTP://192.0.2.10:8090/v1/", "http://192.0.2.10:08090", "http://3221225994:8090"];
    for (const a of same) expect(checkAddress(a)).toBe("http://192.0.2.10:8090");
    expect(checkAddress("https://Node.Example.com.:443/gpu//")).toBe("https://node.example.com/gpu");
    expect(checkAddress("[2001:db8::1]:8090")).toBe("http://[2001:db8::1]:8090");
    expect(placeOf("http://node.example.com")).toBe(placeOf("http://node.example.com:80"));
    expect(placeOf("https://node.example.com:8090")).toBe(placeOf("http://node.example.com:8090"));
  });
  test("refused", () => {
    for (const a of ["", 5, null, "ftp://x", "file:///etc/passwd", "javascript://x", "http://", "http://me:pw@192.0.2.1", "http://me@192.0.2.1", "http://192.0.2.1/?a=1", "http://192.0.2.1/#x", "http://192.0.2.1?", "http://a b", "http://a\nb", "http://a\\b", "http://x:99999", `http://${"a".repeat(300)}`]) {
      expect(() => checkAddress(a)).toThrow();
    }
  });
});

describe("the first start", () => {
  const files = () => {
    const dir = mkdtempSync(join(root, "keys-"));
    for (const [n, k] of [["inf", INF], ["adm", ADM], ["web", WEB]]) writeFileSync(join(dir, n!), `${k}\n`);
    return dir;
  };

  test("the config's node and web proxies come in once; after that the database counts", async () => {
    const [m1, m2] = [await Mock.start("one"), await Mock.start("proxy", { MOCK_PROXY_ONLY: "1" })];
    const dir = files();
    const raw = {
      node: { url: `${m1.url}/`, key_file: join(dir, "inf"), admin_key_file: join(dir, "adm"), model: "mock-mini_q8" },
      web_proxy: { nodes: [{ url: m1.url, key_file: join(dir, "web") }, { url: m2.url, key_file: join(dir, "web") }] },
    };
    const s = new Site(raw);
    await s.app.nodes.look();
    const boss = s.as();
    const { nodes } = (await boss.get("/api/admin/nodes")).body;
    expect(nodes.map((n: any) => [n.ownName, n.address, n.keys, n.web.on, n.state])).toEqual([
      ["one", m1.url, { inference: true, admin: true, web: true }, true, "ready"],
      ["proxy", m2.url, { inference: false, admin: false, web: true }, true, "web"],
    ]);
    expect((await boss.get("/api/admin/models")).body.chosen).toBe("mock-mini_q8");
    expect((await boss.get("/api/admin/node-changes")).body.changes.map((c: any) => [c.who, c.what])).toEqual([[null, "Added from the config file, for web access"], [null, "Added from the config file"]]);
    for (const n of nodes) await boss.del(`/api/admin/nodes/${n.id}`);
    await s.stop();
    // Removed ones don't come back, and the key files may be gone.
    rmSync(dir, { recursive: true });
    const log = spyOn(console, "log").mockImplementation(() => {});
    const again = new Site(raw, s.dir);
    expect(log.mock.calls.flat().join("\n")).toContain("in the config file are ignored");
    log.mockRestore();
    expect(again.app.nodes.all()).toEqual([]);
  });

  test("a database of version 10 with its chats and use", async () => {
    const m = await Mock.start("one");
    const dir = join(root, "v10");
    mkdirSync(dir);
    const db = new Database(join(dir, "web.sqlite"), { strict: true });
    migrate(db, 10);
    db.exec(`INSERT INTO users (id, name, email, email_key, role, created_at) VALUES ('ada', 'Ada', 'ada@example.com', 'ada@example.com', 'admin', 1);
      INSERT INTO chats (id, user_id, title, created_at, updated_at) VALUES ('c1', 'ada', 'Old chat', 1, 2);
      INSERT INTO usage_lines (id, user_id, category, model) VALUES (1, 'ada', 'chat', 'mock-nemochonk_mxfp4');
      INSERT INTO usage (line, at, input, cached, output, estimated) VALUES (1, 5, 10, 0, 5, 0);
      INSERT INTO models (id, name, info) VALUES ('mock-nemochonk_mxfp4', 'Big one', '{"id":"mock-nemochonk_mxfp4","max_context":1000}');`);
    db.close();
    const keys = files();
    const s = new Site({ node: { url: m.url, key_file: join(keys, "inf") } }, dir);
    await s.app.nodes.look();
    const boss = s.as();
    expect((await boss.get("/api/bootstrap")).body.node).toMatchObject({ modelName: "Big one", reachable: true, none: false });
    expect(s.app.store.chatOfAnyone("c1")).toMatchObject({ title: "Old chat", node_id: null });
    const c = await boss.say("hello /short");
    expect((await boss.reply(c)).status).toBe("done");
    const lines = s.app.store.db.query<{ node_id: string | null }, []>("SELECT node_id FROM usage_lines WHERE counts ORDER BY id").all();
    expect(lines[0]!.node_id).toBeNull();
    expect(lines[1]!.node_id).toBe(s.app.nodes.all()[0]!.id);
  });

  test("without any node it starts, and says so", async () => {
    const s = new Site();
    const boss = s.as();
    expect((await boss.get("/api/bootstrap")).body.node).toMatchObject({ model: null, none: true, reachable: false });
    expect((await boss.get("/api/admin/nodes")).body).toEqual({ nodes: [] });
    const m = await boss.reply(await boss.say("hello"));
    expect([m.status, m.error]).toEqual(["error", NO_NODE]);
  });
});

describe("adding a node", () => {
  test("a check says what is there, or what is wrong and where", async () => {
    const m = await Mock.start("one");
    const s = new Site();
    const boss = s.as();
    const check = async (address: string, keys: object = { inference: INF }) => {
      const r = await boss.post("/api/admin/node-check", { address, keys });
      return r.status === 200 ? r.body.found : [r.body.error.field, r.body.error.message];
    };
    expect(await check(m.url, { inference: INF, admin: ADM, web: WEB })).toMatchObject({
      name: "one", version: "0.0.0-mock", engine: { state: "ready" }, keys: { inference: true, admin: true, web: true }, web: { offered: true, allowed: true },
      models: [{ id: "mock-nemochonk_mxfp4", maxContext: 204800, slots: 2 }, { id: "mock-mini_q8" }],
    });
    expect(await check(m.url)).toMatchObject({ keys: { inference: true }, web: { offered: true, allowed: false } });
    expect(await check(m.url, { inference: "not-the-right-key-1234" })).toEqual(["inference", "The node doesn't know this inference key."]);
    expect(await check(m.url, { inference: INF, admin: INF })).toEqual(["admin", "The node knows this key, but it isn't an admin key."]);
    expect(await check(m.url, { inference: INF, web: INF })).toEqual(["web", "The node knows this key, but it isn't allowed web access."]);
    expect(await check(m.url, { inference: "a\nb" })).toEqual(["inference", "This doesn't look like a key. Copy all of it, without spaces."]);
    expect(await check(m.url, {})).toEqual(["inference", "Enter the inference key."]);
    expect(await check("http://127.0.0.1:1")).toEqual(["address", "Nothing answers at this address."]);
    expect(((await check("http://nowhere.invalid")) as string[])[0]).toBe("address");
    // Something else: a page, JSON that isn't ours, a redirect to a real node, an endless answer.
    let mode = "page";
    const seen: string[] = [];
    const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => {
      seen.push(r.headers.get("authorization") ?? "");
      return mode === "page" ? new Response("<h1>secret router page</h1>") : mode === "json" ? Response.json({ hello: 1 }) : mode === "echo" ? Response.json({ error: { code: "x", message: `your key is ${r.headers.get("authorization")}` } }, { status: 500 }) : mode === "redirect" ? Response.redirect(`${m.url}/v1/node/info`) : new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(1 << 20).fill(32)) }));
    } });
    servers.push(other);
    for (mode of ["page", "json", "redirect", "endless"]) expect([mode, ...((await check(`http://127.0.0.1:${other.port}`)) as string[])]).toEqual([mode, "address", "Something answers at this address, but it isn't a node."]);
    mode = "echo";
    expect(JSON.stringify(await check(`http://127.0.0.1:${other.port}`))).not.toContain(INF);
    await m.set({ allow: false });
    expect((await check(m.url) as string[])[1]).toContain("allowed_sources");
    await m.set({ allow: true, hang: true });
    expect(await check(m.url)).toEqual(["address", "No answer within 5 seconds."]);
    expect(s.app.nodes.all()).toEqual([]); // nothing was saved
  }, 20_000);

  test("saved only when it works; the same node twice is refused, also under another name", async () => {
    const m = await Mock.start("one");
    const s = new Site();
    const boss = s.as();
    const add = async (o: object) => {
      const r = await boss.post("/api/admin/nodes", { name: "", address: m.url, keys: { inference: INF }, ...o });
      return r.status === 201 ? r.body : [r.body.error.field, r.body.error.message];
    };
    expect((await add({ keys: { inference: "wrong-key-0123456789" } }))[0]).toBe("inference");
    expect(await add({ web: true })).toEqual(["web", "For web access the node needs a key that allows it."]);
    expect((await add({ name: "x".repeat(61) }))[0]).toBe("name");
    expect(s.app.nodes.all()).toHaveLength(0);
    const first = await add({ name: "  Basement\u202e  PC " });
    expect(first.nodes[0]).toMatchObject({ name: "Basement PC", ownName: "one", state: "ready", keys: { inference: true, admin: false, web: false } });
    expect(await add({ address: `${m.url}/v1` })).toEqual(["address", "This node is already here, as Basement PC."]);
    expect(await add({ address: m.url.replace("127.0.0.1", "localhost") })).toEqual(["address", "This is the same node as Basement PC, at another address."]);
  });

  test("another address needs the keys again; the old ones are never sent there", async () => {
    const [m1, m2] = [await Mock.start("one"), await Mock.start("two")];
    const s = new Site();
    const boss = s.as();
    const id = await boss.add(m1);
    const seen: string[] = [];
    const trap = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => (seen.push(r.headers.get("authorization") ?? ""), new Response("no")) });
    servers.push(trap);
    const change = (b: object) => boss.patch(`/api/admin/nodes/${id}`, b);
    expect((await change({ address: `http://127.0.0.1:${trap.port}` })).body.error).toMatchObject({ field: "inference" });
    expect((await boss.post("/api/admin/node-check", { address: `http://127.0.0.1:${trap.port}`, node: id })).body.error).toMatchObject({ field: "inference" });
    await boss.post("/api/admin/node-check", { address: `http://127.0.0.1:${trap.port}`, node: id, keys: { web: "just-a-web-key-012345" } });
    expect(seen.join()).not.toContain(INF);
    expect(seen.join()).not.toContain(ADM);
    const r = await change({ address: m2.url, keys: { inference: INF } });
    expect(r.body.node).toMatchObject({ address: m2.url, ownName: "two", state: "ready", keys: { inference: true, admin: false } }); // the admin key stayed behind
    // The stored keys count at their own address.
    expect((await boss.post("/api/admin/node-check", { address: m2.url, node: id })).body.found.name).toBe("two");
    expect((await change({ keys: { admin: ADM } })).body.node.keys.admin).toBe(true);
    expect((await change({ keys: { admin: "wrong-admin-key-01234" } })).body.error.field).toBe("admin");
    expect((await change({ keys: { admin: null } })).body.node.keys).toEqual({ inference: true, admin: false, web: false });
    expect((await change({ keys: { inference: null } })).body.error.field).toBe("inference");
  });
});

describe("choosing", () => {
  test("the emptiest node; a chat goes back to its own, unless waiting there takes too long", async () => {
    const [m1, m2] = [await Mock.start("one", { MOCK_SLOTS: "1" }), await Mock.start("two", { MOCK_SLOTS: "1" })];
    const s = new Site();
    const boss = s.as();
    await boss.add(m1);
    await boss.add(m2);
    const a = await boss.say("tell me /slow");
    await until(() => s.nodeOf(a) || s.app.nodes.all()[0]!.guests.size === 1);
    const b = await boss.say("hello /short");
    await boss.reply(b);
    expect(s.nodeOf(b)).toBe("two"); // one was busy
    for (let i = 0; i < 3; i++) {
      await boss.say("and /short", b);
      await boss.reply(b);
      expect(s.nodeOf(b)).toBe("two");
    }
    await boss.post(`/api/chats/${a}/stop`);
    await boss.reply(a);
    await until(async () => (await m1.set()).writing === 0);
    await Bun.sleep(150); // seen by a check
    // Both are free: it stays with its own. Its own is taken: one more slice there would take longer than reading anew.
    await boss.say("and /short", b);
    await boss.reply(b);
    expect(s.nodeOf(b)).toBe("two");
    s.app.nodes.all()[1]!.queue.turns.setSlots(1);
    const c = await boss.say("tell me /slow", b);
    await until(async () => (await boss.view(c)).run?.text);
    const d = await boss.say("hello /short"); // someone else on the other one
    await boss.reply(d);
    expect(s.nodeOf(d)).toBe("one");
  }, 20_000);

  test("two nodes, long replies in slices: every reply stays on its node and is whole", async () => {
    const [m1, m2] = [await Mock.start("one", { MOCK_SLOTS: "1" }), await Mock.start("two", { MOCK_SLOTS: "1" })];
    const s = new Site({ slice_tokens: 60 });
    const boss = s.as();
    await boss.add(m1);
    await boss.add(m2);
    const whole = (await boss.reply(await boss.say("tell me /long"))).content;
    await Promise.all([m1.set(), m2.set()]);
    const chats = await Promise.all(Array.from({ length: 5 }, () => boss.say("tell me /long")));
    let waited = false;
    await until(async () => {
      const views = await Promise.all(chats.map(boss.view));
      waited ||= views.some((v) => v.run?.waiting);
      return views.every((v) => !v.run);
    }, 15_000);
    for (const c of chats) expect(await boss.reply(c)).toMatchObject({ status: "done", content: whole });
    expect(waited).toBe(true);
    expect(new Set(chats.map(s.nodeOf))).toEqual(new Set(["one", "two"]));
    for (const m of [m1, m2]) expect(await m.state()).toMatchObject({ most: 1, paused: 0 }); // none was left half written anywhere
  }, 30_000);

  test("a reply with tools stays, also when its node is paused meanwhile; the use says which node it was", async () => {
    const [m1, m2] = [await Mock.start("one"), await Mock.start("two")];
    const s = new Site({ web_tools: "stub" });
    const boss = s.as();
    const [one] = [await boss.add(m1), await boss.add(m2)];
    const c = await boss.say("news /read");
    await until(async () => (await boss.view(c)).run?.steps.length);
    expect(s.app.nodes.get(one)!.guests.size).toBe(1);
    expect((await boss.patch(`/api/admin/nodes/${one}`, { paused: true })).body.node).toMatchObject({ state: "finishing", ours: 1 });
    const m = await boss.reply(c);
    expect([m.status, m.steps.length, s.nodeOf(c)]).toEqual(["done", 2, "one"]);
    expect((await m1.set()).chats).toBe(3);
    expect((await m2.set()).chats).toBe(0);
    await until(async () => (await boss.get(`/api/admin/nodes/${one}`)).body.node.state === "paused");
    const nodes = s.app.store.db.query<{ node_id: string }, []>("SELECT node_id FROM usage_lines WHERE counts AND category = 'chat'").all();
    expect(nodes).toEqual([{ node_id: one }]);
  }, 20_000);
});

describe("when a node fails", () => {
  test("before anything was written, the next one takes over; each is tried once", async () => {
    const [m1, m2] = [await Mock.start("one"), await Mock.start("two")];
    const s = new Site();
    const boss = s.as();
    await boss.add(m1);
    await boss.add(m2);
    const whole = (await boss.reply(await boss.say("hello /table"))).content;
    for (const fault of [{ refuse: "engine_error" }, { refuse: "queue_full" }, { dieAfter: 0 }, { allow: false }]) {
      await Promise.all([m1.set(fault), m2.set({})]);
      const c = await boss.say("hello /table");
      expect([JSON.stringify(fault), await boss.reply(c).then((m) => [m.status, m.content === whole]), s.nodeOf(c)]).toEqual([JSON.stringify(fault), ["done", true], "two"]);
      await m1.set({ allow: true });
      await until(() => s.app.nodes.all()[0]!.usable);
    }
    // Both fail: the node's own words, and no third try.
    await Promise.all([m1.set({ refuse: "engine_error" }), m2.set({ refuse: "engine_error" })]);
    const bad = await boss.reply(await boss.say("hello /table"));
    expect(bad.status).toBe("error");
    expect(bad.error).toContain("engine_error");
    // The request's own fault isn't tried elsewhere.
    const before = (await m2.set()).chats;
    await m1.set({ refuse: "invalid_request" });
    expect((await boss.reply(await boss.say("hello /table"))).error).toContain("invalid_request");
    expect((await m2.set()).chats).toBe(before);
    // One line in the admin's list for each, on the node that had it last.
    const list = s.app.store.db.query<{ outcome: string; error: string | null; node: string; counts: number }, []>(
      "SELECT u.outcome, u.error, n.id AS node, l.counts FROM usage u JOIN usage_lines l ON l.id = u.line LEFT JOIN nodes n ON n.id = l.node_id WHERE l.category = 'chat' ORDER BY u.id").all();
    const [one, two] = s.app.nodes.all().map((n) => n.id);
    expect(list.slice(1)).toEqual([...Array(4).fill({ outcome: "done", error: null, node: two, counts: 1 }), { outcome: "failed", error: "engine_error", node: two, counts: 0 }, { outcome: "failed", error: "invalid_request", node: one, counts: 0 }]);
  }, 30_000);

  test("switched off without a word: the next reply goes on elsewhere, and no page waits for it", async () => {
    const [m1, m2] = [await Mock.start("one"), await Mock.start("two")];
    const s = new Site();
    const boss = s.as();
    await boss.add(m1);
    await boss.add(m2);
    await m1.set({ hang: true });
    const c = await boss.say("hello /short");
    expect((await boss.reply(c)).status).toBe("done");
    expect(s.nodeOf(c)).toBe("two");
    await until(() => s.app.nodes.all()[0]!.problem);
    for (const p of ["/api/bootstrap", "/api/admin/nodes", "/api/admin/models", "/api/chats"]) {
      const t = performance.now();
      expect((await boss.get(p)).status).toBe(200);
      expect(performance.now() - t).toBeLessThan(2000);
    }
    const [one, two] = (await boss.get("/api/admin/nodes")).body.nodes;
    expect([one.state, one.why, two.state]).toEqual(["unreachable", "No answer within 1 seconds.", "ready"]);
    // Both off: said in plain words. Back again: used again, by itself.
    await m2.set({ hang: true });
    const m = await boss.reply(await boss.say("hello /short"));
    expect([m.status, m.error]).toEqual(["error", NODE_OFFLINE]);
    await m1.set({ hang: false });
    await until(() => s.app.nodes.all()[0]!.usable);
    const again = await boss.say("hello /short", c);
    expect((await boss.reply(again)).status).toBe("done");
    expect(s.nodeOf(again)).toBe("one"); // its own node is off
  }, 30_000);

  test("in the middle of a reply: what was written stays, and nobody writes it twice", async () => {
    const [m1, m2] = [await Mock.start("one"), await Mock.start("two")];
    const s = new Site();
    const boss = s.as();
    await boss.add(m1);
    await boss.add(m2);
    const whole = (await boss.reply(await boss.say("tell me /long"))).content;
    // Late enough: what is on its way when the node dies is lost, more or less of it each time.
    await Promise.all([m1.set({ dieAfter: 120 }), m2.set({})]);
    const c = await boss.say("tell me /long");
    const m = await boss.reply(c);
    expect([m.status, m.error]).toEqual(["error", CUT_OFF]);
    expect(m.content.length).toBeGreaterThan(50);
    expect(whole.startsWith(m.content)).toBe(true);
    expect((await m2.set()).chats).toBe(0);
    // Killed for good between two slices, and Retry works on the other one.
    const d = await boss.say("tell me /slow", c);
    await until(async () => (await boss.view(d)).run?.text);
    const [dying, other] = s.nodeOf(c) === "one" ? [m1, "two"] : [m2, "one"];
    await dying.kill();
    const cut = await boss.reply(d);
    expect([cut.status, cut.error]).toEqual(["error", CUT_OFF]);
    await boss.post(`/api/chats/${d}/retry`, { messageId: cut.id });
    await until(() => s.nodeOf(d) === other || s.app.nodes.all().some((n) => n.name === other && n.guests.size));
    await boss.post(`/api/chats/${d}/stop`);
  }, 30_000);

  test("those who wait there go elsewhere", async () => {
    const [m1, m2] = [await Mock.start("one", { MOCK_SLOTS: "1" }), await Mock.start("two", { MOCK_SLOTS: "1" })];
    const s = new Site();
    const boss = s.as();
    const one = await boss.add(m1);
    const long = await boss.say("tell me /slow");
    await until(async () => (await boss.view(long)).run?.text);
    const waits = await boss.say("hello /short");
    await until(async () => (await boss.view(waits)).run?.waiting);
    await boss.add(m2);
    expect((await boss.view(waits)).run.waiting).toBe(true);
    await boss.patch(`/api/admin/nodes/${one}`, { paused: true });
    expect((await boss.reply(waits)).status).toBe("done");
    expect(s.nodeOf(waits)).toBe("two");
    expect((await boss.view(long)).run).toBeTruthy(); // and what ran there still does
  }, 20_000);
});

describe("pausing, stopping and removing", () => {
  test("a paused node finishes what runs and takes nothing new", async () => {
    const m = await Mock.start("one");
    const s = new Site();
    const boss = s.as();
    const id = await boss.add(m);
    const c = await boss.say("tell me /long");
    await until(async () => (await boss.view(c)).run?.text);
    expect((await boss.patch(`/api/admin/nodes/${id}`, { paused: true })).body.node).toMatchObject({ paused: true, state: "finishing" });
    const no = await boss.reply(await boss.say("hello /short"));
    expect([no.status, no.error]).toEqual(["error", NODE_PAUSED]);
    expect((await boss.reply(c)).status).toBe("done");
    expect((await boss.get("/api/bootstrap")).body.node.reachable).toBe(false);
    await s.stop();
    const again = new Site({}, s.dir); // it stays paused
    await again.app.nodes.look();
    const other = again.as();
    expect((await other.get("/api/admin/nodes")).body.nodes[0].state).toBe("paused");
    await other.patch(`/api/admin/nodes/${id}`, { paused: false });
    expect((await other.reply(await other.say("hello /short"))).status).toBe("done");
  }, 20_000);

  test("removing waits for the last reply; Remove now doesn't; it can be taken back", async () => {
    const [m1, m2] = [await Mock.start("one"), await Mock.start("two")];
    const s = new Site();
    const boss = s.as();
    const one = await boss.add(m1);
    const c = await boss.say("tell me /long");
    await until(async () => (await boss.view(c)).run?.text);
    expect((await boss.del(`/api/admin/nodes/${one}`)).body.nodes[0]).toMatchObject({ after: "remove", state: "finishing" });
    expect((await boss.post(`/api/admin/nodes/${one}/cancel`)).body.node).toMatchObject({ after: null, state: "ready" });
    await boss.del(`/api/admin/nodes/${one}`);
    expect((await boss.reply(c)).status).toBe("done");
    await until(() => s.app.nodes.all().length === 0);
    expect((await boss.get(`/api/admin/nodes/${one}`)).status).toBe(404);
    expect((await boss.get(`/api/chats/${c}`)).status).toBe(200);

    const two = await boss.add(m2);
    const d = await boss.say("tell me /slow");
    await until(async () => (await boss.view(d)).run?.text);
    await boss.del(`/api/admin/nodes/${two}`);
    await boss.del(`/api/admin/nodes/${two}?now=1`);
    const m = await boss.reply(d);
    expect([m.status, m.error]).toEqual(["error", CUT_OFF_BY_ADMIN]);
    await until(() => s.app.nodes.all().length === 0);
    await until(async () => (await m2.set()).writing === 0);
  }, 20_000);

  test("a server that stopped while it waited removes the node at the next start", async () => {
    const m = await Mock.start("one");
    const s = new Site();
    const boss = s.as();
    const id = await boss.add(m);
    await boss.say("tell me /slow");
    await until(() => s.app.nodes.get(id)!.guests.size);
    await boss.del(`/api/admin/nodes/${id}`);
    await s.stop();
    expect(new Site({}, s.dir).app.nodes.all()).toEqual([]);
  });

  test("a restart waits for the whole reply, over all its slices", async () => {
    const m = await Mock.start("one", { MOCK_SLOTS: "1" });
    const s = new Site({ slice_tokens: 60 });
    const boss = s.as();
    const id = await boss.add(m);
    const whole = (await boss.reply(await boss.say("tell me /long"))).content;
    const c = await boss.say("tell me /long");
    await until(async () => (await boss.view(c)).run?.text);
    const r = await boss.post(`/api/admin/nodes/${id}/engine`, { action: "restart" });
    expect(r.body.node).toMatchObject({ after: "restart", state: "finishing", ours: 1 });
    expect((await boss.reply(await boss.say("hello /short"))).error).toBe(NODE_LOADING);
    expect(await boss.reply(c)).toMatchObject({ status: "done", content: whole });
    await until(() => s.app.nodes.get(id)!.engine !== "ready");
    await until(() => s.app.nodes.get(id)!.usable);
    expect((await boss.reply(await boss.say("hello /short"))).status).toBe("done");
    // Without waiting.
    const d = await boss.say("tell me /slow");
    await until(async () => (await boss.view(d)).run?.text);
    await boss.post(`/api/admin/nodes/${id}/engine`, { action: "stop", now: true });
    expect((await boss.reply(d)).error).toBe(CUT_OFF_BY_ADMIN);
    await until(async () => (await boss.get(`/api/admin/nodes/${id}`)).body.node.state === "stopped");
    expect((await boss.reply(await boss.say("hello /short"))).error).toBe(NODE_OFFLINE);
    expect([s.app.nodes.nodeOf("someone"), s.app.nodes.trouble]).toEqual([null, "offline"]);
    expect((await boss.post(`/api/admin/nodes/${id}/engine`, { action: "stop" })).body.error.message).toContain("not running");
    await boss.post(`/api/admin/nodes/${id}/engine`, { action: "start" });
    await until(() => s.app.nodes.get(id)!.usable);
    // The watchdog.
    await m.set({ trip: true });
    await until(async () => (await boss.get(`/api/admin/nodes/${id}`)).body.node.state === "watchdog");
    await until(async () => ((await boss.get(`/api/admin/nodes/${id}`)).body.node.why ?? "").includes("hotspot"));
  }, 30_000);

  test("an engine that is ready while its model isn't yet is still starting, not offline", async () => {
    const m = await Mock.start("one");
    let behind = true;
    const front = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: async (r) => {
      const { pathname, search } = new URL(r.url);
      const got = await fetch(`${m.url}${pathname}${search}`, { method: r.method, headers: r.headers, body: r.body });
      if (pathname !== "/v1/models" || !behind) return got;
      const list = (await got.json()) as { data: object[] };
      return Response.json({ ...list, data: list.data.map((x) => ({ ...x, status: "unavailable" })) });
    } });
    servers.push(front);
    const s = new Site();
    const boss = s.as();
    const id = await boss.add({ url: `http://127.0.0.1:${front.port}` } as Mock);
    await until(() => !s.app.nodes.get(id)!.unknown);
    expect([s.app.nodes.get(id)!.engine, s.app.nodes.get(id)!.usable]).toEqual(["starting", false]);
    expect([s.app.nodes.nodeOf("someone"), s.app.nodes.trouble]).toEqual([null, "starting"]);
    expect((await boss.reply(await boss.say("hello /short"))).error).toBe(NODE_LOADING);
    behind = false;
    await until(() => s.app.nodes.get(id)!.usable);
    expect(s.app.nodes.nodeOf("someone")?.id).toBe(id);
    expect((await boss.reply(await boss.say("hello /short"))).status).toBe("done");
  }, 30_000);
});

describe("models", () => {
  test("one model on two nodes is one card with what both can do; another model waits until it's chosen", async () => {
    const same = { MOCK_MODEL: "big-model" };
    const [m1, m2, m3] = [await Mock.start("one", same), await Mock.start("two", { ...same, MOCK_LEVELS: "none,low", MOCK_IMAGES: "0", MOCK_CONTEXT: "100000" }), await Mock.start("three", { MOCK_MODEL: "other-model", MOCK_TOOLS: "0" })];
    const s = new Site();
    const boss = s.as();
    await boss.add(m1);
    expect((await boss.get("/api/bootstrap")).body.node).toMatchObject({ model: "big-model", images: true, maxContext: 204800 });
    const two = await boss.add(m2);
    await boss.add(m3);
    const { body } = await boss.get("/api/admin/models");
    expect([body.chosen, body.current]).toEqual([null, "big-model"]);
    expect(body.models.map((m: any) => [m.id, m.nodes, m.images, m.thinking, m.maxContext])).toEqual([
      ["big-model", ["one", "two"], false, ["Instant", "Low"], 100000], ["other-model", ["three"], true, ["Instant", "Low", "High", "Max"], 204800],
    ]);
    const node = (await boss.get("/api/bootstrap")).body.node;
    expect([node.images, node.effort.levels.map((l: any) => l.id)]).toEqual([false, ["none", "low"]]);
    // Paused, a node doesn't hold the others back.
    await boss.patch(`/api/admin/nodes/${two}`, { paused: true });
    expect((await boss.get("/api/bootstrap")).body.node.images).toBe(true);
    // The admin's choice.
    expect((await boss.post("/api/admin/models/default", { id: "nothing" })).status).toBe(404);
    expect((await boss.post("/api/admin/models/default", { id: "other-model" })).body).toMatchObject({ chosen: "other-model", current: "other-model" });
    const c = await boss.say("hello /short");
    await boss.reply(c);
    expect(s.nodeOf(c)).toBe("three");
    expect((await boss.get("/api/bootstrap")).body.node.tools).toBe(false);
    // Its node is off: said, not answered by another model behind people's backs.
    await m3.kill();
    expect((await boss.reply(await boss.say("hello /short"))).error).toBe(NODE_OFFLINE);
    await boss.post("/api/admin/models/default", { id: null });
    expect((await boss.reply(await boss.say("hello /short"))).status).toBe("done");
  }, 20_000);

  test("Minimal: chosen where the node has it; a chat that remembers it goes on at the default elsewhere", async () => {
    const [m1, m2] = [await Mock.start("one", { MOCK_MODEL: "with", MOCK_LEVELS: "none,minimal,low,high,xhigh", MOCK_EFFORT: "minimal" }), await Mock.start("two", { MOCK_MODEL: "without" })];
    const s = new Site();
    const boss = s.as();
    await boss.add(m1);
    await boss.add(m2);
    await boss.post("/api/admin/models/default", { id: "with" });
    const { effort } = (await boss.get("/api/bootstrap")).body.node;
    expect([effort.levels.map((l: any) => l.label), effort.default]).toEqual([["Instant", "Minimal", "Low", "High", "Max"], "minimal"]);
    const c = await boss.say("hello /table", undefined, "minimal");
    const first = await boss.reply(c);
    expect([first.status, first.effort, first.stats.effort]).toEqual(["done", "minimal", "minimal"]);
    await boss.post("/api/admin/models/default", { id: "without" });
    await boss.say("hello /table", c, "minimal");
    const second = await boss.reply(c);
    expect([second.status, second.effort, second.stats.effort]).toEqual(["done", "low", "low"]);
  }, 20_000);

  test("a prompt too long for one node goes to one with more room", async () => {
    const [m1, m2] = [await Mock.start("one", { MOCK_MODEL: "m", MOCK_CONTEXT: "50000" }), await Mock.start("two", { MOCK_MODEL: "m" })];
    const s = new Site();
    const boss = s.as();
    await boss.add(m1);
    await boss.add(m2);
    await m1.set({ refuse: "context_length_exceeded" });
    const c = await boss.say("hello /short");
    expect((await boss.reply(c)).status).toBe("done");
    expect(s.nodeOf(c)).toBe("two");
  });

  test("together: levels, default, limits", () => {
    const m = (levels: string[], def: string, more: object = {}): NodeModelInfo => ({ id: "m", max_context: 1000, status: "ready", capabilities: { thinking: true, tools: true, images: true }, thinking: { levels, default: def }, defaults: { max_tokens: 10 }, ...more });
    const one = m(["none", "low", "high"], "low");
    expect(together([one])).toBe(one);
    const all = together([one, m(["low", "high", "xhigh"], "high", { max_context: 500 }), m(["low", "high"], "high", { status: "unavailable", defaults: { max_tokens: 5 } })]);
    expect(all).toMatchObject({ max_context: 500, thinking: { levels: ["low", "high"], default: "high", can_disable: false }, defaults: { max_tokens: 5 }, status: "ready" });
    expect(together([one, m([], "none", { capabilities: { thinking: false, tools: true } })])).toMatchObject({ capabilities: { thinking: false, tools: true, images: false }, thinking: { levels: [] } });
  });
});

describe("configuring", () => {
  test("settings: read, refused with the fields, saved for the next start, changed meanwhile, rolled back", async () => {
    const m = await Mock.start("one", { MOCK_MAX_CTX: "400000" });
    const s = new Site();
    const boss = s.as();
    const id = await boss.add(m);
    const path = `/api/admin/nodes/${id}/settings`;
    const { body: first } = await boss.get(path);
    expect(first).toMatchObject({ version: 1, pending: null, failed: null, active: { ctx: 204800, slots: 2 } });
    expect(first.schema.ctx).toMatchObject({ type: "integer", minimum: 4096 });
    const save = (change: object, version = first.version) => boss.patch(path, { version, settings: { ...first.active, ...change } });
    const bad = await save({ slots: 99, ckpt_min_free_gb: "x", other: 1 });
    expect([bad.status, bad.body.error.fields]).toEqual([400, { slots: "Must be in 1..8.", ckpt_min_free_gb: "Must be an integer.", other: "Unknown setting." }]);
    expect((await save({ ckpt_min_free_gb: 10 })).body.error.fields.ckpt_min_free_gb).toContain("watchdog disk limit");
    const ok = await save({ slots: 3 });
    expect(ok.body).toMatchObject({ version: 2, pending: { slots: 3 }, active: { slots: 2 } });
    expect((await save({ slots: 4 })).status).toBe(409); // still thinks it's version 1
    expect((await boss.get(path)).body.pending.slots).toBe(3);
    await boss.post(`/api/admin/nodes/${id}/engine`, { action: "restart" });
    await until(async () => (await boss.get(`/api/admin/nodes/${id}`)).body.node.slots === 3);
    // Too much for the card: the node goes back by itself, and says so.
    await until(() => s.app.nodes.get(id)!.usable);
    const { version } = (await boss.get(path)).body;
    await save({ slots: 3, ctx: 500_000 }, version);
    await boss.post(`/api/admin/nodes/${id}/engine`, { action: "restart" });
    await until(async () => (await boss.get(path)).body.failed);
    await until(() => s.app.nodes.get(id)!.usable);
    expect((await boss.get(path)).body).toMatchObject({ pending: null, active: { ctx: 204800, slots: 3 }, failed: { settings: { ctx: 500_000 }, error: expect.stringContaining("exited while starting") } });
    const { changes } = (await boss.get(`/api/admin/node-changes?node=${id}`)).body;
    expect(changes.map((c: any) => [c.who, c.what]).reverse()).toEqual([
      ["Boss", `Added, at ${m.url}`], ["Boss", "Engine settings: slots from 2 to 3"], ["Boss", "Restarted the engine"], ["Boss", "Engine settings: ctx from 204800 to 500000"], ["Boss", "Restarted the engine"],
    ]);
  }, 20_000);

  test("slots of different sizes: shown, changed, and an older node says nothing of them", async () => {
    const [m, old] = [await Mock.start("one"), await Mock.start("old", { MOCK_SIZED: "0" })];
    const s = new Site();
    const boss = s.as();
    const id = await boss.add(m);
    const node = async (n = id) => (await boss.get(`/api/admin/nodes/${n}`)).body.node;
    const before = await node();
    expect(before.slotList).toEqual([{ size: 204800, filled: 126976, busy: false }, { size: 204800, filled: 49152, busy: false }]);
    expect(before.machine).toMatchObject({ memoryFree: Math.round(5.8 * 2 ** 30), memoryLimit: 2.5 * 2 ** 30 });
    const path = `/api/admin/nodes/${id}/settings`;
    const { body: first } = await boss.get(path);
    expect([first.memory, first.active.slot_ctx]).toEqual([{ token: 6400, slot: 198_912_000 }, ""]);
    const save = (slot_ctx: string) => boss.patch(path, { version: first.version, settings: { ...first.active, slot_ctx } });
    expect((await save("8192,")).body.error.fields.slot_ctx).toContain("match");
    expect((await save("1000,8192")).body.error.fields.slot_ctx).toBe("Each size must be in 4096..1048576.");
    expect((await save("196608,196608,196608,393216")).status).toBe(200);
    await boss.post(`/api/admin/nodes/${id}/engine`, { action: "restart" });
    await until(async () => (await node()).slots === 4);
    await until(async () => (await node()).slotList?.length === 4);
    const after = await node();
    expect(after.slotList.map((x: any) => x.size)).toEqual([196608, 196608, 196608, 393216]);
    expect(after.models[0].maxContext).toBe(393216);
    expect(JSON.stringify(after.slotList[0])).toBe(JSON.stringify({ size: 196608, filled: 121897, busy: false })); // nothing of whose it is
    const other = await boss.add(old);
    expect([(await node(other)).slotList, (await node(other)).slots]).toEqual([null, 2]);
    const { body } = await boss.get(`/api/admin/nodes/${other}/settings`);
    expect([body.memory, "slot_ctx" in body.schema]).toEqual([null, false]);
  }, 20_000);

  test("without an admin key it writes replies, but nothing can be configured", async () => {
    const s = new Site();
    const boss = s.as();
    const id = await boss.add(await Mock.start("one"), { admin: false });
    expect((await boss.reply(await boss.say("hello /short"))).status).toBe("done");
    for (const r of [await boss.get(`/api/admin/nodes/${id}/settings`), await boss.get(`/api/admin/nodes/${id}/logs`), await boss.post(`/api/admin/nodes/${id}/engine`, { action: "stop", now: true }), await boss.patch(`/api/admin/nodes/${id}/settings`, { version: 1, settings: {} })]) {
      expect([r.status, r.body.error.message]).toEqual([409, "This node has no admin key here, so it can't be configured."]);
    }
  });

  test("the log: the last lines, and live until the admin isn't one any more", async () => {
    const m = await Mock.start("one");
    const s = new Site();
    const boss = s.as();
    const id = await boss.add(m);
    const { lines } = (await boss.get(`/api/admin/nodes/${id}/logs?source=engine`)).body;
    expect(lines.at(-1).text).toContain("listening");
    const res = await boss.raw(`/api/admin/nodes/${id}/logs?source=node&follow=1&tail=../../x`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    let text = "";
    let ended = false;
    const reading = (async () => {
      for await (const b of res.body as unknown as AsyncIterable<Uint8Array>) text += new TextDecoder().decode(b);
      ended = true;
    })().catch(() => (ended = true));
    await until(() => text.includes("node started"));
    await boss.post(`/api/admin/nodes/${id}/engine`, { action: "restart" });
    await until(() => text.includes("engine restart asked for"));
    s.app.store.db.query("UPDATE users SET role = 'user' WHERE id = ?").run(boss.user.id);
    await until(() => ended);
    await reading;
  }, 15_000);
});

test("what a normal account sees of nodes: nothing but whether there is a model", async () => {
  const m = await Mock.start("secret-name");
  const s = new Site();
  const id = await s.as().add(m);
  const ada = s.as("user");
  for (const [method, path, body] of [["GET", ""], ["GET", `/${id}`], ["PATCH", `/${id}`, { paused: true }], ["DELETE", `/${id}?now=1`], ["POST", `/${id}/engine`, { action: "stop", now: true }], ["GET", `/${id}/logs?follow=1`], ["GET", `/${id}/settings`]] as const) {
    expect((await ada.ask(method, `/api/admin/nodes${path}`, body)).status).toBe(403);
  }
  // Also not through a reply that fails, or one that works.
  await m.set({ refuse: "engine_error" });
  const c = await ada.say("hello /short");
  await ada.reply(c);
  await ada.reply(await ada.say("again /short", c));
  await m.kill();
  await ada.reply(await ada.say("and /short", c));
  const seen = JSON.stringify([await ada.view(c), (await ada.get("/api/chats")).body, (await ada.get("/api/bootstrap")).body, (await ada.get("/api/usage")).body]);
  for (const word of ["secret-name", id, m.port, INF, ADM]) expect(seen).not.toContain(word);
  // Naming a node in a chat's own requests does nothing.
  await ada.patch(`/api/chats/${c}`, { node_id: "x", nodeId: "x", title: "T" });
  expect(s.app.store.chatOfAnyone(c)!.node_id).toBe(id);
}, 15_000);

describe("web access", () => {
  test("in turn over the nodes that have it switched on, also one without an engine", async () => {
    const [m1, m2, m3] = [await Mock.start("one"), await Mock.start("proxy", { MOCK_PROXY_ONLY: "1" }), await Mock.start("three", { MOCK_WEB_KEY: "" })];
    const s = new Site();
    const boss = s.as();
    const one = await boss.add(m1, { web: true });
    const r = await boss.post("/api/admin/nodes", { name: "", address: m2.url, keys: { web: WEB }, web: true });
    expect(r.body.nodes[1]).toMatchObject({ state: "web", keys: { inference: false, web: true }, web: { on: true, offered: true } });
    expect((await boss.post("/api/admin/nodes", { name: "", address: m3.url, keys: { inference: INF }, web: true })).body.error).toEqual({ field: "web", message: "This node doesn't offer web access: it's switched off in its config." });
    expect(s.app.nodes.proxies().map((p) => p.url)).toEqual([m1.url, m2.url]);
    const [first] = s.app.nodes.proxies();
    await s.app.nodes.look(0);
    expect(s.app.nodes.proxies()[0]).toBe(first!); // the same one, so that a failure is remembered
    await boss.patch(`/api/admin/nodes/${one}`, { web: false });
    expect(s.app.nodes.proxies().map((p) => p.url)).toEqual([m2.url]);
    await boss.patch(`/api/admin/nodes/${r.body.id}`, { paused: true });
    expect(s.app.nodes.proxies()).toEqual([]);
    expect(await boss.reply(await boss.say("hello /short"))).toMatchObject({ status: "done" }); // never on the proxy
  });
});

test("no key in any answer, in the list of changes or in the log", async () => {
  const said: string[] = [];
  const spies = (["log", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation((...a: unknown[]) => void said.push(a.map(String).join(" "))));
  try {
    const m = await Mock.start("one");
    const s = new Site();
    const boss = s.as();
    const id = await boss.add(m, { web: true });
    const answers = [
      await boss.get("/api/admin/nodes"), await boss.get(`/api/admin/nodes/${id}`), await boss.patch(`/api/admin/nodes/${id}`, { name: "x", keys: { admin: ADM, inference: INF, web: WEB } }), await boss.post("/api/admin/node-check", { address: m.url, node: id, keys: { admin: ADM } }),
      await boss.get(`/api/admin/nodes/${id}/settings`), await boss.get(`/api/admin/nodes/${id}/logs`), await boss.get("/api/bootstrap"), await boss.get("/api/admin/models"),
    ];
    await m.set({ allow: false });
    await boss.reply(await boss.say("hello"));
    answers.push(await boss.get(`/api/admin/nodes/${id}/settings`), await boss.del(`/api/admin/nodes/${id}`), await boss.get("/api/admin/node-changes"));
    await s.stop();
    for (const text of [JSON.stringify(answers), said.join("\n")]) for (const k of [INF, ADM, WEB]) expect(text).not.toContain(k);
    expect(said.join("\n")).toContain("node x: ");
  } finally {
    spies.forEach((x) => x.mockRestore());
  }
}, 15_000);

test("the list of changes outlives the node and the admin, without the admin's name", () => {
  const db = new Database(":memory:", { strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  db.exec("INSERT INTO users (id, name, email, email_key, role, created_at) VALUES ('a', 'Ada', 'a@example.com', 'a@example.com', 'admin', 1)");
  const store = new NodeStore(db, new KeyBox(Buffer.alloc(32, 7)));
  store.note("a", { id: "n", name: "One" }, "Paused");
  expect(store.changes("n", 10)[0]).toMatchObject({ who: "Ada", node: "One", what: "Paused" });
  db.exec("DELETE FROM users");
  expect(store.changes(null, 10)[0]).toMatchObject({ who: null, node: "One" });
  for (let i = 0; i < 1010; i++) store.note(null, { id: "n", name: "One" }, `${i}`);
  expect(db.query("SELECT COUNT(*) AS n FROM node_changes").get()).toEqual({ n: 1000 });
});
