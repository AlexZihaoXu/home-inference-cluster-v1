// How the server stops: the real program with the mock node, and SIGTERM as at an update.

import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { FakePi } from "../../dev/fake-pi.ts";

type Json = Record<string, any>;
const NODE_KEY = "test-key-0123456789abcdef", MODEL = "mock-nemochonk_mxfp4";
const root = mkdtempSync(join(tmpdir(), "web-leave-"));
const running: Subprocess[] = [];
let n = 0;
afterEach(async () => { for (const p of running.splice(0)) { p.kill("SIGKILL"); await p.exited; } });
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function start(file: string, args: string[], env: Record<string, string>): Promise<{ p: Subprocess; url: string; out: () => string }> {
  const p = Bun.spawn(["bun", join(import.meta.dir, file), ...args], { env: { ...process.env, ...env }, stdout: "pipe", stderr: "inherit" });
  running.push(p);
  let out = "";
  const here = Promise.withResolvers<string>();
  void (async () => { for await (const b of p.stdout as ReadableStream<Uint8Array>) { out += new TextDecoder().decode(b); const m = /listening on (http:\/\/\S+)/.exec(out); if (m) here.resolve(m[1]!); } })();
  return { p, url: await here.promise, out: () => out };
}
async function site(speed: number) {
  const dir = join(root, `s${n++}`);
  mkdirSync(join(dir, "ui"), { recursive: true });
  writeFileSync(join(dir, "ui/index.html"), "<!doctype html>");
  writeFileSync(join(dir, "key"), NODE_KEY, { mode: 0o600 });
  const node = await start("../../dev/mock-node.ts", ["--port", "0"], { MOCK_NODE_KEY: NODE_KEY, MOCK_TOKENS_PER_S: String(speed), MOCK_SLOTS: "2", MOCK_THINK_SCALE: "0.1" });
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }), port = probe.port!;
  await probe.stop(true);
  writeFileSync(join(dir, "config.json"), JSON.stringify({ listen: { host: "127.0.0.1", port }, allowed_hosts: [`127.0.0.1:${port}`], node: { url: node.url, key_file: join(dir, "key"), model: MODEL }, data_dir: join(dir, "data"), ui_dir: join(dir, "ui"), web_tools: "off" }));
  const web = await start("../src/index.ts", [], { WEB_CONFIG: join(dir, "config.json") });
  let cookie = "";
  const ask = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(web.url + path, { method, headers: { "content-type": "application/json", cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return { status: r.status, body: (await r.json()) as Json };
  };
  await ask("POST", "/api/setup", { name: "Ada", email: "ada@example.com", password: "a long password" });
  const { secret } = (await ask("POST", "/api/keys", { name: "Laptop" })).body;
  const chat = (text: string) => fetch(`${web.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${secret}` }, body: JSON.stringify({ model: MODEL, stream: true, messages: [{ role: "user", content: text }] }) });
  return { web, ask, secret: secret as string, chat, dir };
}
/** Reads it to its end; `begun` once something was written. */
function reading(r: Response) {
  const begun = Promise.withResolvers<void>();
  let all = "";
  const end = (async () => { for await (const b of r.body as unknown as AsyncIterable<Uint8Array>) { all += new TextDecoder().decode(b); if (/"(?:content|reasoning_content)":"[^"]/.test(all)) begun.resolve(); } return all; })();
  return { begun: begun.promise, end, so: () => all };
}

test("SIGTERM: pi hears of it, nothing new begins, a short answer comes to its end and a long one gets a proper last word", async () => {
  const s = await site(60), pi = new FakePi({ url: s.web.url, key: s.secret, pace: 0, session: { id: "one", name: "One", folder: "~/x" } });
  await pi.connect();
  const { chat } = (await s.ask("POST", "/api/chats", {})).body;
  const slow = reading(await s.chat("/slow")), short = reading(await s.chat("/table"));
  await Promise.all([slow.begun, short.begun]);
  // Both places are taken, so this one waits for its turn.
  const waits = reading(await s.chat("/table"));
  const t = performance.now();
  s.web.p.kill("SIGTERM");
  await waits.end;
  expect(performance.now() - t).toBeLessThan(1500);
  expect(waits.so()).not.toContain('"content":"');
  expect(waits.so().trim().split("\n").at(-1)).toContain('"code":"server_restarting"');
  expect(pi.got.map((m) => m.t)).toContain("restarting");
  const health = await fetch(`${s.web.url}/healthz`);
  expect([health.status, await health.json()]).toEqual([503, { status: "restarting" }]);
  const no = await s.chat("/table");
  expect([no.status, no.headers.get("retry-after"), await no.json()]).toEqual([503, "5", { error: { message: "The server is restarting. Please retry your request in a few seconds.", type: "server_error", param: null, code: "server_restarting" } }]);
  expect(await s.ask("POST", `/api/chats/${chat.id}/messages`, { text: "Hello", parentId: null })).toMatchObject({ status: 503, body: { error: { message: expect.stringContaining("restarting") } } });
  expect((await fetch(`${s.web.url}/v1/remote`, { headers: { upgrade: "websocket", connection: "upgrade" } })).status).toBe(503);
  expect((await short.end).trim()).toEndWith("data: [DONE]");
  expect((await slow.end).trim().split("\n").at(-1)).toContain('"code":"server_restarting"');
  expect(await s.web.p.exited).toBe(0);
  expect(performance.now() - t).toBeGreaterThan(5000);
  expect(performance.now() - t).toBeLessThan(10_000);
  expect(s.web.out()).toContain("answers that were not done in 6 s: 1");
  pi.leave();
}, 30_000);

test("SIGTERM with nothing to do: it's gone in a moment; an answer in a chat that is short is kept whole", async () => {
  const s = await site(3000), t = performance.now();
  s.web.p.kill("SIGTERM");
  expect(await s.web.p.exited).toBe(0);
  expect(performance.now() - t).toBeLessThan(2500);
  const two = await site(150), { chat } = (await two.ask("POST", "/api/chats", {})).body, sent = (await two.ask("POST", `/api/chats/${chat.id}/messages`, { text: "/table", parentId: null, attachments: [], effort: "none" })).body;
  await Bun.sleep(300);
  const now = (await two.ask("GET", `/api/chats/${chat.id}`)).body.messages.find((m: Json) => m.id === sent.messageId);
  expect(now.status).toBe("streaming");
  two.web.p.kill("SIGTERM");
  expect(await two.web.p.exited).toBe(0);
  const again = await start("../src/index.ts", [], { WEB_CONFIG: join(two.dir, "config.json") });
  expect(again.url).toBe(two.web.url);
  expect((await two.ask("GET", `/api/chats/${chat.id}`)).body.messages.find((m: Json) => m.id === sent.messageId).status).toBe("done");
}, 30_000);
