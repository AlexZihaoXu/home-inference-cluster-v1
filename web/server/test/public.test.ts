// What an app on the open internet needs: visitors over plain http, headers, limits per person, large images, and shared
// links for people without an account.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, createApp, REPLIES_AT_ONCE, STREAMS_AT_ONCE } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { CHAT_IMAGES, ImageRoom, leftOutNote, MESSAGE_IMAGES, newestThatFit } from "../src/images.ts";
import type { HistoryItem, NodeClient } from "../src/llm.ts";
import type { GenerateResult } from "../src/runs.ts";
import { addUser } from "./helpers.ts";

const HOST = "chat.example.org";
const MIB = 1024 * 1024;
const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of open.splice(0)) await stop();
});
const until = async (what: () => unknown, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};

/** Behind a tunnel. The model waits until it's let go. */
function site(raw: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), "web-public-"));
  writeFileSync(join(dir, "index.html"), "<title>page</title>");
  const asked: HistoryItem[][] = [];
  const waiting: Array<(r: GenerateResult) => void> = [];
  const node = {
    refresh: async () => {}, status: () => ({}), pickEffort: () => "low", title: async () => null,
    generate: ({ history, signal }: { history: HistoryItem[]; signal: AbortSignal }) => {
      asked.push(history);
      return new Promise<GenerateResult>((go) => {
        waiting.push(go);
        signal.addEventListener("abort", () => go({ status: "stopped" }));
      });
    },
  } as unknown as NodeClient;
  const app: App = createApp(
    parseConfig({ data_dir: dir, ui_dir: dir, web_tools: "off", https: true, allowed_hosts: [HOST], client_address_header: "CF-Connecting-IP", ...raw }, () => ""),
    { node, keepMs: 20, flushMs: 20 },
  );
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
  const base = `http://127.0.0.1:${server.port}`;
  open.push(async () => {
    server.stop(true);
    await app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const ask = (method: string, path: string, headers: Record<string, string> = {}, body?: string | FormData) =>
    fetch(base + path, { method, redirect: "manual", headers: { host: HOST, "x-forwarded-proto": "https", "cf-visitor": '{"scheme":"https"}', "cf-connecting-ip": "198.51.100.7", ...headers }, ...(body === undefined ? {} : { body }) });
  const person = (name: string) => {
    const user = addUser(app.store, name);
    const cookie = `__Host-chat-session=${app.accounts.startSession(user.id)}`;
    const send = async (method: string, path: string, body?: unknown) => {
      const r = await ask(method, path, { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body === undefined ? undefined : JSON.stringify(body));
      return { status: r.status, body: (await r.json()) as any };
    };
    const image = async (bytes: number) => {
      const data = new Uint8Array(bytes);
      data.set([0xff, 0xd8, 0xff]);
      const form = new FormData();
      form.set("file", new File([data], "a.jpg", { type: "image/jpeg" }));
      return ((await (await ask("POST", "/api/attachments", { cookie }, form)).json()) as { id: string }).id;
    };
    const chat = async () => (await send("POST", "/api/chats", {})).body.chat.id as string;
    return { user, cookie, send, image, chat };
  };
  return { app, base, port: server.port!, ask, person, asked, finish: () => waiting.splice(0).forEach((go) => go({ status: "done" })) };
}

/** A request exactly as written, and the answer's head. */
async function raw(port: number, text: string): Promise<string> {
  let got = "";
  await new Promise<void>((end) => {
    void Bun.connect({ hostname: "127.0.0.1", port, socket: { open: (s) => void s.write(text), data: (s, d) => { got += d.toString(); s.end(); }, close: () => end(), error: () => end() } });
  });
  return got;
}

describe("visitors over plain http", () => {
  const over = { "x-forwarded-proto": "http", "cf-visitor": '{"scheme":"http"}' };

  test("pages, shared links and the scripts go to the same address with https", async () => {
    const s = site();
    for (const path of ["/", "/s/abc?x=1&y=%2F", "/chat/123", "/connect.sh", "/connect.ps1", "/assets/a.js", "/a%0d%0aSet-Cookie:x", "/%2f%2fevil.example"]) {
      for (const method of ["GET", "HEAD"]) {
        const r = await s.ask(method, path, over);
        expect([path, r.status, r.headers.get("location"), r.headers.get("cache-control")]).toEqual([path, 308, `https://${HOST}${path}`, "no-store"]);
        expect(r.headers.get("set-cookie")).toBeNull();
      }
    }
  });
  test("whatever is asked for, it stays on this host", async () => {
    const s = site();
    for (const target of ["//evil.example", "//evil.example/%2e%2e", "/\\evil.example", "/\\\\evil.example/x", "/%5cevil.example", "http://evil.example/x", "https://evil.example//y", "/@evil.example", "/..//evil.example"]) {
      const head = await raw(s.port, `GET ${target} HTTP/1.1\r\nHost: ${HOST}\r\nX-Forwarded-Proto: http\r\n\r\n`);
      const to = /^location: (.*)\r$/im.exec(head)?.[1];
      if (to === undefined) expect(head).toMatch(/^HTTP\/1.1 4/);
      else expect([target, new URL(to).protocol, new URL(to).host]).toEqual([target, "https:", HOST]);
    }
    for (const host of ["evil.example", `${HOST}.evil.example`, `${HOST}:80`, `${HOST}@evil.example`, ""]) {
      const head = await raw(s.port, `GET / HTTP/1.1\r\nHost: ${host}\r\nX-Forwarded-Proto: http\r\nX-Forwarded-Host: evil.example\r\n\r\n`);
      expect([host, /^location/im.test(head), /^HTTP\/1.1 4/.test(head)]).toEqual([host, false, true]);
    }
    const none = site({ allowed_hosts: [] }); // no name is known then
    expect((await none.ask("GET", "/", over)).status).toBe(421);
  });
  test("the API refuses, and looks at nothing", async () => {
    const s = site();
    const ada = s.person("Ada");
    const { secret } = (await ada.send("POST", "/api/keys", { name: "k" })).body;
    for (const [method, path] of [["GET", "/api/chats"], ["POST", "/api/chats"], ["POST", "/api/sign-in"], ["GET", "/api/nothing"], ["POST", "/"], ["DELETE", "/x"]] as const) {
      const r = await s.ask(method, path, { ...over, cookie: ada.cookie, "content-type": "application/json" }, method === "GET" ? undefined : "{}");
      expect([path, r.status, ((await r.json()) as any).error.message]).toEqual([path, 403, expect.stringContaining("https://")]);
      expect(r.headers.get("set-cookie")).toBeNull();
    }
    let looked = 0;
    const find = s.app.store.db.query.bind(s.app.store.db);
    s.app.store.db.query = ((sql: string) => (looked++, find(sql))) as never;
    for (const path of ["/v1/models", "/v1/chat/completions", "/v1/nothing", "/v1"]) {
      const r = await s.ask("GET", path, { ...over, authorization: `Bearer ${secret}` });
      const { error } = (await r.json()) as any;
      expect([path, r.status, error.code]).toEqual([path, 403, "https_required"]);
      expect(error.message).toContain(`https://${HOST}/v1`);
      expect(error.message).toContain("make a new one");
    }
    expect(looked).toBe(0);
  });
  test("forged, doubled and odd headers: one that says http is enough; none is fine", async () => {
    const s = site();
    const status = async (h: Record<string, string>) => (await fetch(`${s.base}/`, { redirect: "manual", headers: { host: HOST, ...h } })).status;
    expect(await status({})).toBe(200);
    expect(await status({ "x-forwarded-proto": "https" })).toBe(200);
    expect(await status({ "x-forwarded-proto": "", "cf-visitor": "nonsense" })).toBe(200);
    for (const h of [{ "x-forwarded-proto": "http" }, { "x-forwarded-proto": "HTTP" }, { "x-forwarded-proto": "https, http" }, { "x-forwarded-proto": "http,https" }, { "x-forwarded-proto": "https", "cf-visitor": '{"scheme":"http"}' }, { "cf-visitor": '{ "scheme" : "http" }' }]) expect([h, await status(h as never)]).toEqual([h, 308]);
    expect(await raw(s.port, `GET / HTTP/1.1\r\nHost: ${HOST}\r\nX-Forwarded-Proto: https\r\nX-Forwarded-Proto: http\r\n\r\n`)).toMatch(/^HTTP\/1.1 308/);
  });
  test("the container's own check works, and without https in the config nothing changes", async () => {
    const s = site();
    expect((await fetch(`${s.base}/healthz`)).status).toBe(200);
    expect((await s.ask("GET", "/healthz", over)).status).toBe(200);
    const plain = site({ https: false });
    const r = await plain.ask("GET", "/", over);
    expect([r.status, r.headers.get("strict-transport-security")]).toEqual([200, null]);
  });
});

test("over https: browsers are told to stay with it, on every kind of answer", async () => {
  const s = site();
  for (const path of ["/", "/api/chats", "/api/session", "/v1/models", "/connect.sh", "/widget-frame", "/s/x", "/assets/none.js"]) {
    expect([path, (await s.ask("GET", path)).headers.get("strict-transport-security")]).toEqual([path, "max-age=31536000"]);
  }
  expect(await (await s.ask("GET", "/connect.sh")).text()).toContain(`https://${HOST}`);
});

describe("limits per person", () => {
  test("replies at the same time; others don't notice, and one that ends makes room", async () => {
    const s = site();
    const [ada, bob] = [s.person("Ada"), s.person("Bob")];
    const send = async (who: typeof ada, chat: string) => who.send("POST", `/api/chats/${chat}/messages`, { text: "hello" });
    const chats: string[] = [];
    for (let i = 0; i < REPLIES_AT_ONCE; i++) {
      chats.push(await ada.chat());
      expect((await send(ada, chats[i]!)).status).toBe(202);
    }
    const more = await ada.chat();
    const no = await send(ada, more);
    expect([no.status, no.body.error.message]).toEqual([429, `${REPLIES_AT_ONCE} replies are being written for you already. Wait until one is finished, or stop one.`]);
    expect((await ada.send("GET", `/api/chats/${more}`)).body.messages).toEqual([]);
    expect((await send(bob, await bob.chat())).status).toBe(202);
    await ada.send("POST", `/api/chats/${chats[0]}/stop`, {});
    await until(async () => (await send(ada, more)).status === 202);
  });
  test("open streams: refused above that, with nothing left behind", async () => {
    const s = site();
    const [ada, bob] = [s.person("Ada"), s.person("Bob")];
    const chat = await ada.chat();
    await ada.send("POST", `/api/chats/${chat}/messages`, { text: "hello" });
    const gone = new AbortController();
    const follow = (who: typeof ada, id: string) => fetch(`${s.base}/api/chats/${id}/stream`, { headers: { host: HOST, cookie: who.cookie }, signal: gone.signal });
    const all = await Promise.all(Array.from({ length: STREAMS_AT_ONCE }, () => follow(ada, chat)));
    expect(all.every((r) => r.status === 200)).toBe(true);
    const no = await follow(ada, chat);
    expect([no.status, no.headers.get("retry-after"), ((await no.json()) as any).error.message]).toEqual([429, "5", expect.stringContaining("Close some")]);
    const theirs = await bob.chat();
    await bob.send("POST", `/api/chats/${theirs}/messages`, { text: "hello" });
    expect((await follow(bob, theirs)).status).toBe(200);
    gone.abort();
    await Bun.sleep(100);
    const again = new AbortController();
    expect((await fetch(`${s.base}/api/chats/${chat}/stream`, { headers: { host: HOST, cookie: ada.cookie }, signal: again.signal })).status).toBe(200);
    again.abort();
  });
});

describe("large images", () => {
  test("too many in one message are refused, and the message isn't stored", async () => {
    const s = site();
    const ada = s.person("Ada");
    const ids = await Promise.all([1, 2, 3].map(() => ada.image(7 * MIB)));
    const chat = await ada.chat();
    const no = await ada.send("POST", `/api/chats/${chat}/messages`, { text: "look", attachments: ids });
    expect([no.status, no.body.error.message]).toEqual([413, "These images are too large together: 21 MB, and one message can have 20 MB. Remove some, or send them in several messages."]);
    expect((await ada.send("GET", `/api/chats/${chat}`)).body.messages).toEqual([]);
    expect((await ada.send("POST", `/api/chats/${chat}/messages`, { text: "look", attachments: ids.slice(0, 2) })).status).toBe(202);
  });
  test("a chat that has more: the newest go to the model, and it's told about the others", async () => {
    const s = site();
    const ada = s.person("Ada");
    const chat = await ada.chat();
    let parentId: string | null = null;
    for (const [i, n] of [2, 1, 1].entries()) {
      const attachments = await Promise.all(Array.from({ length: n }, () => ada.image(7 * MIB)));
      const r = await ada.send("POST", `/api/chats/${chat}/messages`, { text: "look", attachments, parentId });
      expect(r.status).toBe(202);
      parentId = r.body.messageId;
      await until(() => s.asked.length === i + 1);
      s.finish();
      await until(() => !s.app.runs.isBusy(chat));
    }
    const last = s.asked.at(-1)!.filter((m) => m.role === "user");
    expect(last.map((m) => m.images?.length)).toEqual([0, 1, 1]);
    expect(last[0]!.text).toStartWith("look\n\n[In the files: uploads/a.jpg, uploads/a (2).jpg]\n\n[The 2 images of this message were left out");
    expect(last[1]!.text).toBe("look\n\n[In the files: uploads/a (3).jpg]");
  });
  test("which ones", () => {
    const list = [9, 9, 9, 1].map((mib, i) => ({ id: String(i), size: mib * MIB }));
    expect([...newestThatFit(list).sent].sort()).toEqual(["1", "2", "3"]);
    expect(newestThatFit([{ id: "a", size: 1 }, { id: "b", size: CHAT_IMAGES }, { id: "c", size: 1 }])).toEqual({ sent: new Set(["c"]), size: 1 });
    expect(MESSAGE_IMAGES).toBeLessThanOrEqual(CHAT_IMAGES); // else the message just sent could lose its own
    expect(leftOutNote(0, 3)).toBe("");
    expect(leftOutNote(1, 3)).toContain("The first 1 of the 3 images of this message was left out");
    expect(leftOutNote(1, 1)).toContain("The image of this message was left out");
  });
  test("several people at once take turns, in their order; whoever stops waiting is gone", async () => {
    const room = new ImageRoom();
    const said: string[] = [];
    const never = new AbortController().signal;
    const take = (name: string, mib: number, signal = never) => room.take(mib * MIB, signal, (on) => said.push(`${name} ${on}`));
    const [a, b] = [await take("a", 12), await take("b", 12)];
    const stop = new AbortController();
    const c = take("c", 20, stop.signal);
    const d = take("d", 1);
    let got = false;
    void d.then(() => (got = true));
    await Bun.sleep(5);
    expect([said, got]).toEqual([["c true", "d true"], false]);
    stop.abort(new Error("stopped"));
    expect(c).rejects.toThrow("stopped");
    a();
    a();
    (await d)();
    b();
    expect(said).toEqual(["c true", "d true", "d false"]);
    (await take("e", 24))();
    (await take("none", 0))();
    expect(said).toHaveLength(3);
  });
});

describe("a shared link, for people without an account", () => {
  const PAGE = `<!doctype html><img src="data:image/png;base64,iVBORw0KGgo="><script>new THREE.Scene()</script>`;
  async function shared(content = PAGE) {
    const s = site();
    const ada = s.person("Ada");
    const { store } = s.app;
    const chat = store.createChat(ada.user.id, false, 600);
    const add = (role: "user" | "assistant", parent_id: string | null) => {
      const m = store.insertMessage({ chat_id: chat.id, parent_id, role, content: "x", thinking: "", thinking_ms: null, status: "done", error: null, effort: null, usage: null });
      store.setCurrentLeaf(chat.id, m.id);
      return m.id;
    };
    const file = store.addFileRow(chat.id, add("assistant", add("user", null)), { path: "page.html", op: "write", content, size: content.length, lines: 1, versions: true, title: "Page", ref: null }).id;
    const r = await ada.send("POST", `/api/chats/${chat.id}/shares`, { file, access: "anyone" });
    expect(r.status).toBe(201); // allowed without anyone changing a setting
    return { s, token: r.body.share.token as string };
  }
  test("opens: the page, its data, the frame and the download; an http link ends at the same place", async () => {
    const { s, token } = await shared();
    expect((await s.ask("GET", `/s/${token}`)).status).toBe(200);
    expect(((await (await s.ask("GET", `/api/shared/${token}`)).json()) as any).content).toBe(PAGE);
    expect((await s.ask("GET", "/widget-frame")).status).toBe(200);
    const d = await s.ask("GET", `/api/shared/${token}/download`);
    expect([d.status, await d.text()]).toEqual([200, PAGE]);
    const r = await s.ask("GET", `/s/${token}`, { "x-forwarded-proto": "http" });
    expect([r.status, r.headers.get("location")]).toEqual([308, `https://${HOST}/s/${token}`]);
  });
  test("a family behind one address opens and reloads it; they're all let in", async () => {
    const { s, token } = await shared();
    const got = await Promise.all(Array.from({ length: 6 * 10 }, () => s.ask("GET", `/api/shared/${token}`).then((r) => r.status)));
    expect(new Set(got)).toEqual(new Set([200]));
  });
  test("whatever is in the file, the server doesn't take long over it", async () => {
    for (const text of [")".repeat(250_000), "`".repeat(250_000), "[".repeat(250_000), `a${"\u0301\u0316".repeat(60_000)}`, "<div>".repeat(50_000)]) {
      const { s, token } = await shared(text);
      const at = performance.now();
      expect((await s.ask("GET", `/api/shared/${token}`)).status).toBe(200);
      expect((await s.ask("GET", `/api/shared/${token}/download`)).status).toBe(200);
      expect(performance.now() - at).toBeLessThan(500);
    }
  });
});
