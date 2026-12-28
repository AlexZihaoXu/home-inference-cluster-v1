import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Browse } from "../hic-core/src/browse.ts";
import { Finder } from "../hic-core/src/find.ts";
import { Trees } from "../hic-core/src/tree.ts";
import { Feed } from "../hic-core/src/feed.ts";
import { Follow } from "../hic-subagents/src/follow.ts";
import { Helpers } from "../hic-subagents/src/helpers.ts";
import { Link, type Socket } from "../hic-core/src/link.ts";
import { plainText, type Block } from "../hic-core/src/look.ts";
import type { Todo } from "../hic-core/src/protocol.ts";
import { Computer } from "../hic-core/src/computer.ts";
import { Programs } from "../hic-background-tasks/src/programs.ts";
import { Runs } from "../hic-core/src/runs.ts";
import { Share, type Host } from "../hic-core/src/share.ts";
import { Watch } from "../hic-background-tasks/src/watch.ts";
import { Standin } from "./standin.ts";

const KEY = "sk-inf-0123456789abcdef";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let dir = "", server: Standin, open: Share[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hic-")); server = new Standin(KEY); open = []; });
afterEach(async () => { for (const s of open) await s.close(); server.stop(); rmSync(dir, { recursive: true, force: true }); });

function share(more: Partial<ConstructorParameters<typeof Share>[0]> = {}) {
  const todos: Todo[] = [];
  const did: string[] = [], seen: string[] = [], folders: string[] = [], waits: { text: string; files: string[] }[] = [];
  const computer = new Computer(join(dir, "hic", "state.json"));
  let s!: Share;
  const feed = new Feed({ say: (m) => s.say(m), branch: () => [{ type: "message", id: "1", parentId: null, timestamp: "", message: { role: "user", timestamp: 1, content: "hi" } }], secrets: () => [KEY] });
  const programs = new Programs(), watch = new Watch({ programs, say: (m) => s.say(m), open: () => feed.open, secrets: () => [KEY], stop: (p) => programs.stop(p, "stopped") });
  const runs = new Runs({} as never, { background: { page: watch } } as never, (m) => s.say(m));
  const browse = new Browse({ root: () => dir, say: (m) => s.say(m), secrets: () => [KEY], every: 20, pace: 5 });
  const tree = new Trees({ root: () => dir, say: (m) => s.say(m), every: 20, pace: 5 }), finder = new Finder({ root: () => dir });
  const host: Host = {
    session: { id: "s1", name: () => "A name", folder: "/work/shop" }, now: () => ({ state: "idle", since: 5, ended: "done" }),
    facts: () => ({ model: "M", level: "high", context: { used: 1, size: 2 }, name: "A name" }),
    send: (t, f) => { did.push(`send ${t}${f ? ` + ${f.map((x) => `${x.name} ${x.type} ${readFileSync(x.path, "utf8")}`).join(", ")}` : ""}`); if (f) folders.push(dirname(f[0]!.path)); return t === "no" ? "plain" : undefined; }, commands: () => [{ name: "compact", kind: "pi", about: "" }], waits: () => waits, todos: () => todos,
    run: (t) => { if (!t.startsWith("/")) return undefined; did.push(`run ${t}`); return t === "/bad" ? Promise.reject(new Error("x")) : Promise.resolve(t === "/settings" ? { why: "inpi" } : {}); }, answer: (i, a) => { did.push(`answer ${i} ${JSON.stringify(a)}`); return i === "q" ? undefined : i === "t" ? "there" : "answered"; }, stop: () => { did.push("stop"); }, interrupt: () => { did.push("interrupt"); }, rename: (n) => { did.push(`name ${n}`); }, line: true,
    show: (b: Block | undefined) => { seen.push(b ? plainText(b) : "-"); }, changed: () => {}, ended: (b) => { did.push("ended"); seen.push(plainText(b)); void s.close("off"); },
  };
  s = new Share({ setup: { provider: "chat.example.com", address: server.address }, key: KEY, computer, feed, runs, browse, tree, finder, host, ...more });
  open.push(s);
  return { s, todos, waits, did, seen, folders, computer, feed, programs, watch, answer: async (m: Record<string, unknown>) => { const a = server.until((x) => x.t === "ack"); server.say(m); return a; } };
}

test("what waits is told to a page that opens, and when it changes", async () => {
  const { s, waits } = share();
  while (!s.up) await sleep(5);
  const told: any[] = [];
  const say = s.say.bind(s);
  s.say = (m) => { if (m.t === "waits") told.push(m.list); say(m); };
  waits.push({ text: `use ${KEY} for it`, files: [] });
  s.sayWaits();
  expect(told).toEqual([]); // nobody looks
  server.say({ t: "open", viewer: "v" });
  while (!told.length) await sleep(5);
  expect(told[0]).toHaveLength(1);
  expect(JSON.stringify(told)).not.toContain(KEY);
  s.sayWaits();
  expect(told).toHaveLength(1);
  waits.push({ text: "é".repeat(20_000), files: ["a.png"] });
  s.sayWaits();
  expect(told[1][1]).toMatchObject({ cut: true, files: ["a.png"] });
  waits.length = 0;
  s.sayWaits(); s.sayWaits();
  expect(told.slice(2)).toEqual([[]]);
});

test("the to-do list is told when it changes, and to each page that opens, also that there is none", async () => {
  const { s, todos } = share(), told: any[] = [], say = s.say.bind(s);
  while (!s.up) await sleep(5);
  s.say = (m) => { if (m.t === "todos") told.push(m.list); say(m); };
  todos.push({ text: `Try ${KEY}\nonce`, now: "Trying it", state: "now" }, { text: "Then", state: "blocked", why: `Waits for ${KEY}` });
  s.sayTodos();
  expect(told).toEqual([]); // nobody looks
  server.say({ t: "open", viewer: "v" });
  while (told.length < 1) await sleep(5);
  expect(told[0]).toEqual([{ text: expect.stringMatching(/^Try .* once$/), now: "Trying it", state: "now" }, { text: "Then", state: "blocked", why: expect.stringMatching(/^Waits for /) }]);
  expect(JSON.stringify(told)).not.toContain(KEY);
  s.sayTodos();
  expect(told).toHaveLength(1);
  todos.length = 0;
  s.sayTodos();
  server.say({ t: "open", viewer: "w" });
  while (told.length < 3) await sleep(5);
  expect(told.slice(1)).toEqual([[], []]);
});

test("shared for the person whose key it is, and what they do from HIC gets into pi", async () => {
  const { s, did, seen, computer, answer } = share();
  const hello = await server.until((m) => m.t === "hello");
  expect(hello).toMatchObject({ v: 1, key: KEY, session: { id: "s1", name: "A name", folder: "/work/shop" }, state: "idle", since: 5, ended: "done", facts: { model: "M" }, replies: true });
  while (!s.up) await sleep(5);
  expect(seen[0]).toContain("now, for Sam");
  expect(seen[0]).toContain("Whoever is signed in to HIC as you can use pi here");
  if (process.platform !== "win32") expect(statSync(computer.file).mode & 0o777).toBe(0o600);
  expect(await answer({ t: "send", id: "4", text: "go" })).toMatchObject({ id: "4", ok: true });
  // The same command again isn't done twice.
  expect(await answer({ t: "send", id: "4", text: "go" })).toMatchObject({ id: "4", ok: true });
  expect(await answer({ t: "answer", id: "5", item: "old", choice: 0 })).toMatchObject({ ok: false, why: "answered" });
  expect(await answer({ t: "answer", id: "5b", item: "t", choice: 0 })).toMatchObject({ ok: false, why: "there" });
  for (const [k, text] of ["", " ", "\u001b[2J", "\u202e"].entries()) expect(await answer({ t: "send", id: `6${k}`, text })).toMatchObject({ ok: false, why: "empty" });
  expect(await answer({ t: "send", id: "6x", text: "x".repeat(64_001) })).toMatchObject({ ok: false, why: "long" });
  expect(did).toEqual(["send go", 'answer old {"choice":0}', 'answer t {"choice":0}']);
  // What a terminal would obey doesn't get into pi; tabs and lines do.
  expect(await answer({ t: "send", id: "6y", text: "a \u001b]52;c;UFdORUQ=\u0007\u001b]0;TITLE\u0007b\u001b[31mred\u001b[0m\u001b[2J\u001b\u001b[2J[2J\u009b2J\tc\r\nd\u202ee" })).toMatchObject({ ok: true });
  expect(did.at(-1)).toBe("send a bred[2J2J\tc\nde");
  expect(await answer({ t: "answer", id: "6z", item: "q", text: "\u001b[2Jorders\u0007" })).toMatchObject({ ok: true });
  expect(did.at(-1)).toBe('answer q {"text":"orders"}');
  expect([hello.can, hello.running]).toEqual([["name", "programs", "commands", "files", "browse", "parts", "tree", "interrupt", "server"], 0]);
  expect(await answer({ t: "send", id: "c1", text: "/compact\u001b[2J" })).toEqual({ t: "ack", id: "c1", ok: true, ran: true });
  expect(did.at(-1)).toBe("run /compact");
  expect(await answer({ t: "send", id: "c2", text: "/settings" })).toMatchObject({ ok: false, why: "inpi" });
  expect(await answer({ t: "send", id: "c3", text: "/bad" })).toMatchObject({ ok: false, why: "failed" });
  const offered = server.until((m) => m.t === "commands");
  server.say({ t: "open", viewer: "c" });
  expect((await offered).list).toHaveLength(1);
  server.say({ t: "close", viewer: "c" });
  expect(await answer({ t: "interrupt", id: "6i" })).toMatchObject({ ok: true });
  expect(did.at(-1)).toBe("interrupt");
  expect(await answer({ t: "name", id: "7", text: " Fix\u001b[2J the\nlogin " })).toMatchObject({ ok: true });
  expect(did.at(-1)).toBe("name Fix the login");
  for (const [k, text] of ["", " \u202e", 5].entries()) expect(await answer({ t: "name", id: `7${k}`, text })).toMatchObject({ ok: false, why: "empty" });
  expect(did.at(-1)).toBe("name Fix the login");
  const bye = server.until((m) => m.t === "bye");
  server.say({ t: "off", id: "8" });
  expect(await bye).toEqual({ t: "bye", why: "off" });
  expect(did.at(-1)).toBe("ended");
});

test("subagents: said that there can be some, and their list to a page that opens", async () => {
  const helpers = new Helpers(), programs = new Programs();
  let s!: Share;
  const say = (m: any) => s.say(m), follow = new Follow({ helpers, say, open: () => true, secrets: () => [KEY], itemOf: () => undefined, stop: (h) => helpers.stop(h, "user"), write: (h, text, cut) => { const no = text === undefined ? undefined : helpers.tell(h, text, "hic"); if (cut) helpers.interrupt(h); return no; } });
  const made = share({ runs: new Runs({} as never, { background: { page: new Watch({ programs, say, open: () => true, secrets: () => [KEY], stop: async () => true }) }, agents: { on: true, page: follow } } as never, say) });
  s = made.s;
  const hello = await server.until((m) => m.t === "hello");
  expect(hello.can).toContain("agents");
  while (!s.up) await sleep(5);
  const first = server.until((m) => m.t === "agents");
  server.say({ t: "open", viewer: "v" });
  expect(await first).toEqual({ t: "agents", list: [] });
  helpers.start({ prompt: `use ${KEY}`, call: "c", make: () => new Promise(() => {}) });
  const state = server.until((m) => m.t === "state");
  s.sayRuns();
  expect(await state).toMatchObject({ running: 1 });
  const steps = server.until((m) => m.t === "agent");
  server.say({ t: "look", id: "L", program: "a1" });
  expect(await steps).toMatchObject({ to: "L", id: "a1", items: [{ kind: "user", text: expect.not.stringContaining(KEY) }] });
  expect(await made.answer({ t: "end", id: "e9", program: "a9" })).toMatchObject({ ok: false, why: "unknown" });
  expect(hello.can).toContain("steer");
  const tell = (id: string, text: unknown, program = "a1") => made.answer({ t: "tell", id, program, text });
  expect(await tell("t1", "only \u001b[31msrc")).toMatchObject({ ok: true });
  expect(await tell("t1", "only src")).toMatchObject({ ok: true }); // the same one again
  expect(helpers.get("a1")!.told!.map((x) => [x.text, x.from])).toEqual([["only src", "hic"]]);
  expect([await tell("t2", " "), await tell("t3", 5), await tell("t4", "x".repeat(64_001)), await tell("t5", "x", "a9")].map((a: any) => a.why)).toEqual(["empty", "empty", "long", "unknown"]);
  // To interrupt it no text is needed; the message itself still can't be empty.
  expect(await made.answer({ t: "tell", id: "t6", program: "a1", interrupt: true })).toMatchObject({ ok: true });
  expect(await made.answer({ t: "tell", id: "t7", program: "a1", text: "", interrupt: true })).toMatchObject({ ok: false, why: "empty" });
  expect(helpers.get("a1")!.told).toHaveLength(1);
  await helpers.stopAll("closed");
});

test("the files of its folder: a tree that opens and closes folders, and a search; both end with the page", async () => {
  const { s, answer } = share();
  while (!s.up) await sleep(5);
  mkdirSync(join(dir, "src/deep"), { recursive: true });
  writeFileSync(join(dir, "src/deep/Button.tsx"), "x");
  const told = (path: string) => server.until((m) => m.t === "tree" && m.to === "t" && m.folders.some((f: any) => f.path === path));
  let next = told("");
  server.say({ t: "tree", id: "t", open: [] });
  expect((await next).folders).toEqual([{ path: "", fresh: true, list: expect.arrayContaining([{ name: "src", dir: true }]) }]);
  next = told("src");
  server.say({ t: "tree", id: "t", open: ["src"] });
  expect((await next).folders).toEqual([{ path: "src", fresh: true, list: [{ name: "deep", dir: true }] }]);
  expect(await answer({ t: "find", id: "f1", words: "but" })).toEqual({ t: "ack", id: "f1", ok: true, hits: ["src/deep/Button.tsx"], more: false });
  // The connection breaks off: nobody looks any more.
  server.say({ t: "unlook", id: "t" });
  await sleep(50);
  const before = server.heard.length;
  writeFileSync(join(dir, "src/new.ts"), "");
  await sleep(80);
  expect(server.heard.slice(before).filter((m) => m.t === "tree")).toEqual([]);
});

test("a message with files: they're fetched with the key and saved, or nothing arrives", async () => {
  const { s, did, folders, answer } = share();
  while (!s.up) await sleep(5);
  server.files.set("f1", "one").set("f2", "two");
  const f = (id: string, more: object = {}) => ({ id, name: "a.txt", type: "text/plain", size: 3, ...more });
  expect(await answer({ t: "send", id: "1", text: "look", files: [f("f1"), f("f2", { type: "x" })] })).toEqual({ t: "ack", id: "1", ok: true });
  expect(did).toEqual(["send look + a.txt text/plain one, a (2).txt application/octet-stream two"]);
  if (process.platform !== "win32") expect([statSync(folders[0]!).mode & 0o777, statSync(join(folders[0]!, "a.txt")).mode & 0o777]).toEqual([0o700, 0o600]);
  // pi doesn't take it: the files go again.
  expect(await answer({ t: "send", id: "2", text: "no", files: [f("f1")] })).toMatchObject({ ok: false, why: "plain" });
  expect(existsSync(folders[1]!)).toBe(false);
  for (const [k, files] of [[f("gone")], [f("f1", { size: 2 })], [f("f1", { size: 4 })], [f("../x")], [], "x", [f("f1", { size: 31 << 20 })]].entries()) expect(await answer({ t: "send", id: `3${k}`, text: "x", files })).toMatchObject({ ok: false, why: "files" });
  expect(did).toHaveLength(2);
  rmSync(folders[0]!, { recursive: true });
});

test("a refused key ends it and says what to do; a server that's busy is asked again", async () => {
  server.refuse = { t: "no", code: "busy", text: "x", retry: 0.05 };
  const a = share();
  await server.until((m) => m.t === "hello");
  await server.until((m) => m.t === "hello");
  server.refuse = { t: "no", code: "version", text: "x" };
  while (!a.did.includes("ended")) await sleep(20);
  expect(a.seen.at(-1)).toContain("too old");
  const hellos = server.hellos;
  await sleep(1500);
  expect(server.hellos).toBe(hellos);
}, 10_000);

test("the server gone in the middle: it comes back, and the page has everything once", async () => {
  const { s, feed } = share();
  while (!s.up) await sleep(5);
  server.say({ t: "open", viewer: "v" });
  await server.until((m) => m.t === "snap");
  server.drop();
  await sleep(30);
  expect(s.up).toBe(false);
  feed.begin({ role: "user", timestamp: 2, content: "while away" });
  feed.end({ role: "user", timestamp: 2, content: "while away" });
  await server.until((m) => m.t === "snap", 5000);
  expect(s.up).toBe(true);
  expect(server.page("v").map((i: any) => i.text)).toEqual(["hi", "while away"]);
  expect(server.broken).toEqual([]);
}, 10_000);

class Slow implements Socket {
  readyState = 1; bufferedAmount = 0; sent: string[] = [];
  private readonly on: Record<string, ((e: any) => void)[]> = {};
  addEventListener(t: string, f: (e: any) => void) { (this.on[t] ??= []).push(f); }
  fire(t: string, e: any = {}) { for (const f of this.on[t] ?? []) f(e); }
  send(d: string) { this.sent.push(d); }
  /** Without the questions how far it is. */
  get told() { return this.sent.filter((d) => !d.includes('"ping"')); }
  close() { this.fire("close"); }
}
test("a network that takes nothing: what waits is bounded, and pages begin again when there's room", async () => {
  const socket = new Slow();
  let lost = 0;
  const link = new Link({ url: "ws://x", hello: () => ({ t: "hello" }), hear: () => {}, up: () => {}, lost: () => { lost++; }, make: () => socket });
  link.start();
  socket.fire("open");
  socket.fire("message", { data: '{"t":"welcome"}' });
  socket.bufferedAmount = 2_000_000;
  const t = performance.now();
  for (let i = 0; i < 5000; i++) link.send({ t: "item", item: { id: `i${i}`, text: "x".repeat(5000) } });
  for (let i = 0; i < 1000; i++) link.send({ t: "state", state: "working", since: i });
  expect(performance.now() - t).toBeLessThan(1000);
  await sleep(120);
  expect(lost).toBe(0);
  socket.bufferedAmount = 0;
  await sleep(150);
  expect(lost).toBe(1);
  expect(socket.told.length).toBe(2);
  expect(JSON.parse(socket.told[1]!).since).toBe(999);
  // Pieces of one text that wait together go together.
  socket.bufferedAmount = 2_000_000;
  for (let i = 0; i < 500; i++) link.send({ t: "add", id: "a", text: `${i} ` });
  socket.bufferedAmount = 0;
  await sleep(150);
  expect(socket.told.length).toBe(3);
  await link.stop();
});

test("a silent connection is kept alive, and a dead one is left", async () => {
  const socket = new Slow();
  const ups: boolean[] = [];
  const link = new Link({ url: "ws://x", hello: () => ({ t: "hello" }), hear: () => {}, up: (on) => ups.push(on), lost: () => {}, make: () => socket, every: 50, dead: 300, first: 5000 });
  link.start();
  socket.fire("open");
  socket.fire("message", { data: '{"t":"welcome"}' });
  await sleep(180);
  expect(socket.sent.slice(1)).toContain('{"t":"ping","n":1}');
  await sleep(250);
  expect(ups).toEqual([true, false]);
  await link.stop();
});

test("what was shared is remembered until somebody stops it, and only for the same person", async () => {
  const { s, computer, answer } = share(), was = () => computer.shared("s1", server.address);
  expect(was()).toEqual({ id: "s1", server: server.address, person: "" }); // also when HIC can't be reached yet
  while (!s.up) await sleep(5);
  const person = was()!.person;
  expect(person).not.toBe("");
  expect([computer.shared("s2", server.address), computer.shared("s1", "https://other.example")]).toEqual([undefined, undefined]);
  await s.close("closed");
  expect(was()?.person).toBe(person);
  const next = share({ again: true });
  while (!next.s.up) await sleep(5);
  expect(next.seen[0]).toContain("now, for Sam");
  await next.s.close("closed");
  computer.keep({ id: "s1", server: server.address, person: "somebody-else" });
  const other = share({ again: true });
  while (!other.did.includes("ended")) await sleep(5);
  expect([other.s.up, other.seen.at(-1), was()]).toEqual([false, "○ Remote control is off for this session: the key in pi is Sam's now\n  To turn it on there, use /remote-control", undefined]);
  // Stopped on the page.
  const last = share();
  while (!last.s.up) await sleep(5);
  expect(was()?.person).toBe(person);
  await last.answer({ t: "off", id: "1" });
  expect(was()).toBeUndefined();
});

test("a copy of the file on another computer shares nothing by itself, and there are at most 200", () => {
  const a = new Computer(join(dir, "k.json"), "one");
  for (let i = 0; i < 205; i++) a.keep({ id: `s${i}`, server: "https://h", person: "p" });
  expect([a.shared("s4", "https://h"), a.shared("s5", "https://h")?.id, new Computer(a.file, "two").shared("s9", "https://h")]).toEqual([undefined, "s5", undefined]);
  a.forget("s9");
  expect([a.shared("s9", "https://h"), a.shared("s10", "https://h")?.id]).toEqual([undefined, "s10"]);
  writeFileSync(a.file, JSON.stringify({ ...JSON.parse(readFileSync(a.file, "utf8")), shared: [null, 5, { id: "x" }] }));
  expect(a.shared("x", "https://h")).toBeUndefined();
});

test("a computer has one number; a copy of the file on another one gets its own; a broken file is no trouble", () => {
  const a = new Computer(join(dir, "a.json"), "one"), id = a.device();
  expect([new Computer(a.file, "one").device(), a.device()]).toEqual([id, id]);
  copyFileSync(a.file, join(dir, "b.json"));
  const b = new Computer(join(dir, "b.json"), "two");
  expect(b.device()).not.toBe(id);
  expect(b.device()).toBe(b.device());
  // What it knows the computer by isn't in the file.
  expect(readFileSync(a.file, "utf8")).not.toContain("one");
  writeFileSync(a.file, "{ nope");
  expect(a.device()).toBe(a.device());
});

test("the switch for sending only what's new is kept with everything else in the file", () => {
  const c = new Computer(join(dir, "s.json"), "here");
  expect(c.threads()).toBe(true);
  writeFileSync(c.file, '{"threads": false}');
  c.device();
  expect([c.threads(), new Computer(c.file, "elsewhere").threads()]).toEqual([false, false]);
});

test("how far the server is, and that it doesn't answer", async () => {
  const socket = new Slow(), beats: (number | null)[] = [];
  const link = new Link({ url: "ws://x", hello: () => ({ t: "hello" }), hear: () => {}, up: () => {}, lost: () => {}, beat: (ms) => beats.push(ms), make: () => socket, every: 80 });
  link.start();
  socket.fire("open");
  socket.fire("message", { data: '{"t":"welcome"}' });
  await sleep(30);
  expect(JSON.parse(socket.sent[1]!)).toEqual({ t: "ping", n: 1 });
  socket.fire("message", { data: '{"t":"pong","n":7}' });
  expect(beats).toEqual([]);
  socket.fire("message", { data: '{"t":"pong","n":1}' });
  expect(beats[0]).toBeGreaterThanOrEqual(25);
  await sleep(200);
  expect(beats.at(-1)).toBeNull();
  await link.stop();
});

const shell = { shell: "/bin/bash", args: ["-c"] };
test("commands in the background: how many is always told, which only to a page, and one is ended from there by its own name", async () => {
  const { s, programs, watch, answer } = share();
  programs.on = { changed: () => { s.sayRuns(); watch.changed(); } };
  while (!s.up) await sleep(5);
  const p = programs.start({ command: `API_KEY=${KEY} serve`, run: "echo up; sleep 30", cwd: tmpdir(), env: process.env, shell });
  const told = server.until((m) => m.t === "state");
  programs.background(p, "asked");
  expect(await told).toEqual({ t: "state", state: "idle", since: 5, ended: "done", running: 1 });
  expect(server.heard.some((m) => m.t === "programs")).toBe(false);
  const list = server.until((m) => m.t === "programs");
  server.say({ t: "open", viewer: "v" });
  expect(await list).toEqual({ t: "programs", list: [{ id: "bg-1", command: "API_KEY=[hidden] serve", state: "running", ms: expect.any(Number) }] });
  // Nothing that only looks like it: no process number, no part of a name, no object.
  for (const [i, program] of [String(p.child.pid), p.child.pid, "1", "bg-01", "x bg-1", "bg-2", { id: "bg-1" }, undefined].entries()) expect(await answer({ t: "end", id: `n${i}`, program })).toMatchObject({ ok: false, why: "unknown" });
  expect(p.ended).toBeUndefined();
  const over = server.until((m) => m.t === "programs" && m.list[0].state === "stopped");
  expect(await answer({ t: "end", id: "y", program: "bg-1" })).toEqual({ t: "ack", id: "y", ok: true });
  await over;
  expect([p.why, server.heard.filter((m) => m.t === "state").at(-1)!.running]).toEqual(["stopped", 0]);
  expect(await answer({ t: "end", id: "z", program: "bg-1" })).toMatchObject({ ok: true }); // it has ended already
});

test("after a break the server hears again what runs, and what a page looked at isn't sent on", async () => {
  const { s, programs, watch } = share();
  programs.on = { changed: () => { s.sayRuns(); watch.changed(); } };
  while (!s.up) await sleep(5);
  const p = programs.start({ command: "x", run: "while true; do echo tick; sleep 0.05; done", cwd: tmpdir(), env: process.env, shell });
  programs.background(p, "asked");
  server.say({ t: "look", id: "l1", program: "bg-1" });
  await server.until((m) => m.t === "out" && m.text.includes("tick"));
  const hello = server.until((m) => m.t === "hello", 5000);
  server.drop();
  expect(await hello).toMatchObject({ running: 1 });
  while (!s.up) await sleep(5);
  const n = server.heard.filter((m) => m.t === "out").length;
  await sleep(700);
  expect(server.heard.filter((m) => m.t === "out").length).toBe(n);
  await programs.stopAll("closed");
}, 10_000);

test("the folder's files: looked at over the connection, and a picture is brought with the key", async () => {
  const { s, answer } = share();
  while (!s.up) await sleep(5);
  writeFileSync(join(dir, "a.txt"), `one\nkey ${KEY}\n`);
  writeFileSync(join(dir, "p.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]));
  const file = server.until((m) => m.t === "file");
  server.say({ t: "look", id: "l1", path: "a.txt" });
  expect(await file).toMatchObject({ to: "l1", text: { from: 0, del: 0, add: "one\nkey [hidden]\n", fresh: true, whole: true } });
  server.say({ t: "unlook", id: "l1" });
  expect(await answer({ t: "give", id: "g1", to: "place1", path: "p.png" })).toEqual({ t: "ack", id: "g1", ok: true });
  expect(server.given.get("place1")).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]));
  expect(await answer({ t: "give", id: "g2", to: "place2", path: "a.txt" })).toMatchObject({ ok: false, why: "other" });
  expect(await answer({ t: "give", id: "g3", to: "place3", path: "../x" })).toMatchObject({ ok: false, why: "outside" });
  expect(await answer({ t: "give", id: "g4", to: "../x", path: "p.png" })).toMatchObject({ ok: false, why: "failed" });
  // Any file, in parts.
  expect(await answer({ t: "give", id: "p1", to: "part1", path: "a.txt", from: 0, most: 100, load: "x" })).toEqual({ t: "ack", id: "p1", ok: true, part: { n: 17, type: "text/plain", v: expect.any(String), last: true } });
  expect(new TextDecoder().decode(server.given.get("part1"))).toBe("one\nkey [hidden]\n");
  expect(await answer({ t: "give", id: "p2", to: "part2", path: "p.png", from: 4, most: 1, load: "x" })).toMatchObject({ ok: true, part: { n: 1, size: 6, last: false } });
  expect(await answer({ t: "give", id: "p3", to: "part3", path: "../x", from: 0, most: 1 })).toMatchObject({ ok: false, why: "outside" });
  // Of the conversation: this message has none.
  expect(await answer({ t: "give", id: "g5", to: "place5", item: "u1", n: 0 })).toMatchObject({ ok: false, why: "missing" });
  expect(await answer({ t: "give", id: "g6", to: "place6", item: 7, n: -1 })).toMatchObject({ ok: false, why: "missing" });
});

test("how the server is doing: only what makes sense, and not for longer than it's known", async () => {
  const { s } = share({ loadMs: 60 });
  while (!s.up) await sleep(5);
  const say = async (m: Record<string, unknown>) => { server.say({ t: "server", ...m }); await sleep(20); return s.load; };
  expect(await say({ slots: 4, requests: 6, waiting: 2, speed: 62, watts: 310, temp: 78, name: "x" })).toEqual({ slots: 4, requests: 6, waiting: 2, speed: 62, watts: 310, temp: 78 });
  expect(await say({ slots: 0, requests: 1, watts: 50 })).toEqual({ watts: 50 });
  expect([await say({ state: "offline", slots: null, requests: null, watts: null }), await say({ state: "starting", watts: 50 }), await say({ state: "ready", slots: 4, requests: 0 }), await say({ state: "\u001b[31m", slots: 4, requests: 0 })]).toEqual([{ state: "offline" }, { state: "starting" }, { slots: 4, requests: 0 }, { slots: 4, requests: 0 }]);
  for (const bad of [{ slots: 4, requests: "\u001b[31m", watts: -1 }, { slots: 1e9, requests: 2, speed: -1, watts: 1.5, temp: 500 }, { slots: null, requests: null, watts: null }, {}]) expect(await say(bad)).toBeUndefined();
  await say({ slots: 4, requests: 0 });
  await sleep(80);
  expect(s.load).toBeUndefined();
  await say({ slots: 4, requests: 0 });
  server.drop();
  while (s.up) await sleep(5);
  expect(s.load).toBeUndefined();
});

test("the server says that it restarts: pi knows, comes back soon, and hears that it's there", async () => {
  const { s } = share(), left: boolean[] = [];
  while (!s.up) await sleep(5);
  (s as any).o.host.leaves = (on: boolean) => { left.push(on); };
  server.say({ t: "restarting" });
  while (!left.length) await sleep(5);
  server.hold = true;
  server.drop();
  await sleep(50);
  expect(s.up).toBe(false);
  server.hold = false;
  // It doesn't wait for its next try.
  const t = Date.now();
  s.hurry();
  while (!s.up) await sleep(5);
  expect(Date.now() - t).toBeLessThan(500);
  s.hurry();
  await sleep(50);
  expect([left, server.hellos, s.up]).toEqual([[true, false], 2, true]);
}, 10_000);
