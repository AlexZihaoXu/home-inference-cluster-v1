// Smoke test for the *bundled* server (dist/index.js), against the mock node.
// `bun test` covers the source; this catches bundler-only breakage (module init order and the like).
// Usage: bun test/bundle-smoke.ts [path/to/index.js]   (exits non-zero on failure)

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Subprocess } from "bun";
import { madeMap } from "./made-map.ts";

const bundle = resolve(process.argv[2] ?? join(import.meta.dir, "../dist/index.js"));
const KEY = "bundle-smoke-key-0123456789";
const procs: Subprocess[] = [];
const dir = mkdtempSync(join(tmpdir(), "web-bundle-"));

async function waitFor(proc: Subprocess, re: RegExp): Promise<RegExpExecArray> {
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  let out = "";
  for (;;) {
    const m = re.exec(out);
    if (m) {
      reader.releaseLock();
      return m;
    }
    const { value, done } = await reader.read();
    if (done) throw new Error(`process exited before printing ${re}: ${out}`);
    out += new TextDecoder().decode(value);
  }
}

function freePort(): number {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = s.port!;
  s.stop(true);
  return port;
}

async function main() {
  const mock = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--host", "127.0.0.1", "--port", "0"], {
    env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "2000" },
    stdout: "pipe",
    stderr: "inherit",
  });
  procs.push(mock);
  const nodeUrl = (await waitFor(mock, /listening on (http:\/\/\S+)/))[1]!;

  const port = freePort();
  writeFileSync(join(dir, "key"), KEY, { mode: 0o600 });
  mkdirSync(join(dir, "ui"));
  writeFileSync(join(dir, "ui/index.html"), "<!doctype html><title>t</title>");
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      listen: { host: "127.0.0.1", port },
      allowed_hosts: [`127.0.0.1:${port}`],
      node: { url: nodeUrl, key_file: join(dir, "key") },
      data_dir: join(dir, "data"),
      ui_dir: join(dir, "ui"),
      web_tools: "stub",
    }),
  );
  // The list of places, made from a map file by the bundled script (scripts/web.sh places).
  mkdirSync(join(dir, "maps"));
  madeMap(join(dir, "maps/world.pmtiles"), [{ z: 0, x: 0, y: 0, name: "Quillonmere" }], { max: 0 });
  const making = Bun.spawnSync([process.execPath, join(dirname(bundle), "make-index.js"), join(dir, "maps")]);
  if (making.exitCode !== 0) throw new Error(`the list of places after bundling: ${making.stderr}`);
  const web = Bun.spawn(["bun", bundle], { env: { ...process.env, WEB_CONFIG: join(dir, "config.json"), MAPS_DIR: join(dir, "maps") }, stdout: "pipe", stderr: "inherit" });
  procs.push(web);
  await waitFor(web, /listening on/);

  const base = `http://127.0.0.1:${port}`;
  let cookie = "";
  const post = async (path: string, body: unknown) => {
    const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return res.json() as Promise<any>;
  };
  await post("/api/setup", { name: "Admin", email: "admin@example.com", password: "first password" });
  const { chat } = await post("/api/chats", {});
  const sent = await post(`/api/chats/${chat.id}/messages`, { text: "Show me a table /table", parentId: null, attachments: [], effort: "low" });

  const deadline = Date.now() + 20_000;
  for (;;) {
    const data = (await (await fetch(`${base}/api/chats/${chat.id}`, { headers: { cookie } })).json()) as any;
    const reply = data.messages.find((m: any) => m.id === sent.messageId);
    if (reply && reply.status !== "streaming" && data.chat.title) {
      if (reply.status !== "done") throw new Error(`reply ended with ${reply.status}: ${reply.error}`);
      if (!reply.content.includes("|") || !reply.thinking) throw new Error("reply is missing the table or the thinking");
      console.log(`bundle smoke: ok (title "${data.chat.title}", ${reply.content.length} chars)`);
      break;
    }
    if (reply?.status === "error") throw new Error(`reply ended with error: ${reply.error}`);
    if (Date.now() > deadline) throw new Error(`timed out: ${JSON.stringify(reply)} title=${data.chat.title}`);
    await Bun.sleep(100);
  }

  // Tools through the bundled agent: search, open a page (stub tools: no network), answer.
  const tools = await post(`/api/chats/${chat.id}/messages`, { text: "RISC-V news /read", parentId: sent.messageId, attachments: [], effort: "low" });
  for (const end = Date.now() + 20_000; ; ) {
    const data = (await (await fetch(`${base}/api/chats/${chat.id}`, { headers: { cookie } })).json()) as any;
    const reply = data.messages.find((m: any) => m.id === tools.messageId);
    if (reply && reply.status !== "streaming") {
      const names = reply.steps.map((s: any) => `${s.name}:${s.status}`).join(",");
      if (reply.status !== "done" || names !== "web_search:done,open_page:done" || reply.sources.length === 0) {
        throw new Error(`tool reply: ${reply.status} ${reply.error ?? ""} steps=${names} sources=${reply.sources.length}`);
      }
      console.log(`bundle smoke: tools ok (${names}, ${reply.sources.length} sources)`);
      break;
    }
    if (Date.now() > end) throw new Error(`tool reply timed out: ${JSON.stringify(reply)}`);
    await Bun.sleep(100);
  }

  // A question for the location and its answer: the list of towns is a file next to the bundle.
  const { chat: there } = await post("/api/chats", {});
  const over = async (id: string) => {
    for (const end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(100)) {
      const { messages } = (await (await fetch(`${base}/api/chats/${there.id}`, { headers: { cookie } })).json()) as any;
      if (messages.at(-1).id === id && messages.at(-1).status !== "streaming") return messages;
    }
    throw new Error("the question timed out");
  };
  const question = await post(`/api/chats/${there.id}/messages`, { text: "/location", parentId: null });
  const step = (await over(question.messageId)).at(-1).steps[0]?.id;
  const given = await post(`/api/chats/${there.id}/messages`, { parentId: question.messageId, answer: { step, location: { lat: 64.15, lon: -21.94, accuracy: 1000 }, by: "once" } });
  const where = (await over(given.messageId)).at(-2).content;
  if (!where.includes("near Reykjavík")) throw new Error(`the nearest town after bundling: ${where}`);
  console.log("bundle smoke: the nearest town ok");
  const looked = await post(`/api/chats/${there.id}/messages`, { text: "/places", parentId: given.messageId });
  const places = (await over(looked.messageId)).at(-1).steps[0]?.view?.places;
  if (places?.map((p: any) => p.found[0]?.name).join() !== "Reykjavík,Akureyri,Selfoss,Quillonmere") throw new Error(`places after bundling: ${JSON.stringify(places)}`);
  console.log("bundle smoke: places ok");

  // Another program, with an API key.
  const { secret } = await post("/api/keys", { name: "Smoke" });
  const outside = await fetch(`${base}/v1/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
    body: JSON.stringify({ model: "mock-nemochonk_mxfp4", messages: [{ role: "user", content: "/table" }] }),
  });
  const said = (await outside.json()) as any;
  if (!outside.ok || !said.choices[0].message.content.includes("|")) throw new Error(`/v1: ${outside.status} ${said.error?.message}`);
  console.log("bundle smoke: /v1 with an API key ok");

  // The reset command, next to the running server.
  const reset = Bun.spawn(["bun", bundle, "reset-password"], { env: { ...process.env, WEB_CONFIG: join(dir, "config.json") }, stdin: new Blob(["second password\n"]), stdout: "pipe", stderr: "pipe" });
  if ((await reset.exited) !== 0) throw new Error(`reset-password failed: ${await new Response(reset.stderr).text()}`);
  if ((await fetch(`${base}/api/chats`, { headers: { cookie } })).status !== 401) throw new Error("reset-password left the old session");
  await post("/api/sign-in", { email: "admin@example.com", password: "second password" });
  console.log("bundle smoke: reset-password ok");

  // The command that fills the list for signing in with Google, before that server's first start.
  const google = { sign_in: "google", first_admin_email: "admin@example.com", firebase: { api_key: "made-up-key-0123456789", auth_domain: "made-up.firebaseapp.com", project_id: "made-up-project", app_id: "1:2:web:3" } };
  writeFileSync(join(dir, "google.json"), JSON.stringify({ ...google, data_dir: join(dir, "google", "data") }));
  const fill = Bun.spawn(["bun", bundle, "allow-people"], { env: { ...process.env, WEB_CONFIG: join(dir, "google.json") }, stdin: new Blob(["bea@example.com | Bea\r\n"]), stdout: "pipe", stderr: "pipe" });
  const told = await new Response(fill.stdout).text();
  if ((await fill.exited) !== 0 || !told.includes("1 added")) throw new Error(`allow-people failed: ${told}${await new Response(fill.stderr).text()}`);
  console.log("bundle smoke: allow-people ok");

  // A backup, next to the running server, in a process of its own.
  mkdirSync(join(dir, "backups"));
  const saved = Bun.spawn(["bun", bundle, "backup", join(dir, "backups")], { env: { ...process.env, WEB_CONFIG: join(dir, "config.json") }, stdout: "pipe", stderr: "pipe" });
  if ((await saved.exited) !== 0) throw new Error(`backup failed: ${await new Response(saved.stderr).text()}`);
  const copy = readdirSync(join(dir, "backups")).find((f) => f.endsWith(".sqlite.gz"));
  if (!copy || !gunzipSync(readFileSync(join(dir, "backups", copy))).includes("Show me a table /table")) throw new Error("backup: the chat isn't in it");
  console.log("bundle smoke: backup ok");

  // The process that reads web pages (the stub tools above went through it too, with plain text), and its libraries
  // (linkedom, Readability, Turndown) after bundling.
  const html = `<html><head><title>Bundled</title></head><body><article><h1>Bundled</h1>${"<p>Readable paragraph text for the bundle check, long enough for Readability.</p>".repeat(6)}<pre><code>x = 1</code></pre></article></body></html>`;
  const reader = Bun.spawn([process.execPath, join(dirname(bundle), "read-page.js")], { stdin: new Blob([`${JSON.stringify({ contentType: "text/html", maxChars: 20_000 })}\n`, html]), stdout: "pipe", stderr: "inherit", env: {} });
  const { page } = (await new Response(reader.stdout).json()) as { page?: { title: string; markdown: string } };
  if (page?.title !== "Bundled" || !page.markdown.includes("Readable paragraph") || !page.markdown.includes("```")) throw new Error(`extraction after bundling failed: ${JSON.stringify(page)?.slice(0, 200)}`);
  console.log(`bundle smoke: page reader ok (${page.markdown.length} chars)`);
}

let code = 0;
try {
  await main();
} catch (err) {
  console.error("bundle smoke: FAILED:", err instanceof Error ? err.message : err);
  code = 1;
} finally {
  for (const p of procs) p.kill();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
