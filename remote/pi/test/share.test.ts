import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Feed } from "../src/feed.ts";
import { Link, type Socket } from "../src/link.ts";
import { plainText, type Block } from "../src/look.ts";
import { newCode, Permission, shown, tryCode, UNUSED_DAYS } from "../src/permission.ts";
import { Share, type Host } from "../src/share.ts";
import { Standin } from "./standin.ts";

const KEY = "sk-inf-0123456789abcdef";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let dir = "", server: Standin, open: Share[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hic-")); server = new Standin(KEY); open = []; });
afterEach(async () => { for (const s of open) await s.close(); server.stop(); rmSync(dir, { recursive: true, force: true }); });

function share(more: Partial<ConstructorParameters<typeof Share>[0]> = {}) {
  const did: string[] = [], seen: string[] = [];
  const permission = new Permission(join(dir, "hic", "state.json"));
  let s!: Share;
  const feed = new Feed({ say: (m) => s.say(m), branch: () => [{ type: "message", id: "1", parentId: null, timestamp: "", message: { role: "user", timestamp: 1, content: "hi" } }], secrets: () => [KEY] });
  const host: Host = {
    session: { id: "s1", name: () => "A name", folder: "/work/shop" }, now: () => ({ state: "idle", since: 5, ended: "done" }),
    facts: () => ({ model: "M", level: "high", context: { used: 1, size: 2 }, name: "A name" }),
    send: (t) => { did.push(`send ${t}`); return undefined; }, answer: (i, a) => { did.push(`answer ${i} ${JSON.stringify(a)}`); return i === "q" ? undefined : i === "t" ? "there" : "answered"; }, stop: () => { did.push("stop"); },
    show: (b: Block | undefined) => { seen.push(b ? plainText(b) : "-"); }, changed: () => {}, ended: (b) => { did.push("ended"); seen.push(plainText(b)); void s.close("off"); },
  };
  s = new Share({ setup: { provider: "chat.example.com", address: server.address }, key: KEY, permission, feed, host, ...more });
  open.push(s);
  return { s, did, seen, permission, feed, answer: async (m: Record<string, unknown>) => { const a = server.until((x) => (x.t === "ack" || x.t === "pair")); server.say(m); return a; } };
}

test("nothing but the end of it without permission, then a code, then everything", async () => {
  const { s, did, seen, permission, answer } = share();
  const hello = await server.until((m) => m.t === "hello");
  expect(hello).toMatchObject({ v: 1, key: KEY, session: { id: "s1", name: "A name", folder: "/work/shop" }, state: "idle", since: 5, ended: "done", facts: { model: "M" }, replies: false });
  await server.until((m) => m.t === "replies" && m.allowed === false);
  expect(seen[0]).toContain(shown(s.code!.code));
  expect(seen[0]).toContain("now, for Sam");
  for (const m of [{ t: "send", id: "1", text: "x" }, { t: "answer", id: "2", item: "q", choice: 0 }, { t: "stop", id: "3" }]) expect(await answer(m)).toMatchObject({ ok: false, why: "permission" });
  expect(did).toEqual([]);
  expect(await answer({ t: "code", viewer: "v", code: "AAAAAA" })).toMatchObject({ t: "pair", to: "v", ok: false, left: 4 });
  expect(seen.at(-1)).toContain("4 tries left");
  const typed = server.until((m) => m.t === "replies" && m.allowed === true);
  expect(await answer({ t: "code", viewer: "v", code: ` ${shown(s.code!.code).toLowerCase()} ` })).toMatchObject({ ok: true });
  await typed;
  expect(JSON.parse(readFileSync(permission.file, "utf8")).allowed).toMatchObject([{ server: server.address, person: "p1", name: "Sam" }]);
  if (process.platform !== "win32") expect(statSync(permission.file).mode & 0o777).toBe(0o600);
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
  // Taken back in another pi: this one asks the file each time.
  new Permission(permission.file).take(server.address);
  expect(await answer({ t: "send", id: "7", text: "go" })).toMatchObject({ ok: false, why: "permission" });
  const bye = server.until((m) => m.t === "bye");
  server.say({ t: "off", id: "8" });
  expect(await bye).toEqual({ t: "bye", why: "off" });
  expect(did.at(-1)).toBe("ended");
});

test("a code is over after five tries, and after ten minutes", async () => {
  const { s, seen, answer } = share();
  await server.until((m) => m.t === "replies");
  const right = s.code!.code;
  for (let left = 4; left >= 0; left--) expect(await answer({ t: "code", viewer: "v", code: "222222" === right ? "333333" : "222222" })).toMatchObject({ ok: false, left });
  expect(await answer({ t: "code", viewer: "v", code: right })).toMatchObject({ ok: false, left: 0 });
  expect(seen.at(-1)).toContain("too often");
  const c = newCode(1000);
  expect(tryCode({ ...c }, c.code, 1000 + 10 * 60_000).ok).toBe(false);
  expect(tryCode({ ...c }, c.code, 1000 + 10 * 60_000 - 1).ok).toBe(true);
  const used = { ...c };
  tryCode(used, c.code, 1001);
  expect(tryCode(used, c.code, 1002).ok).toBe(false);
  expect(new Set(Array.from({ length: 300 }, () => newCode().code)).size).toBe(300);
});

test("the permission is for one person and one server", async () => {
  const { permission } = share();
  permission.give(server.address, "p2", "Kim");
  permission.give("https://other.example", "p1", "Sam");
  await server.until((m) => m.t === "replies" && m.allowed === false);
  expect(permission.given(server.address, "")).toBeUndefined();
});

test("a broken file means no permission, not a broken pi", () => {
  const p = new Permission(join(dir, "s.json"));
  writeFileSync(p.file, "{ nope");
  expect(p.given("a", "b")).toBeUndefined();
  p.give("a", "b", "c");
  expect(p.given("a", "b")).toBeDefined();
  expect(p.device()).toBe(p.device());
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
  await server.until((m) => m.t === "replies");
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
  expect(socket.sent.length).toBe(2);
  expect(JSON.parse(socket.sent[1]!).since).toBe(999);
  // Pieces of one text that wait together go together.
  socket.bufferedAmount = 2_000_000;
  for (let i = 0; i < 500; i++) link.send({ t: "add", id: "a", text: `${i} ` });
  socket.bufferedAmount = 0;
  await sleep(150);
  expect(socket.sent.length).toBe(3);
  await link.stop();
});

test("a silent connection is kept alive, and a dead one is left", async () => {
  const socket = new Slow();
  const ups: boolean[] = [];
  const link = new Link({ url: "ws://x", hello: () => ({ t: "hello" }), hear: () => {}, up: (on) => ups.push(on), lost: () => {}, make: () => socket, quiet: 50, dead: 300, first: 5000 });
  link.start();
  socket.fire("open");
  socket.fire("message", { data: '{"t":"welcome"}' });
  await sleep(180);
  expect(socket.sent.slice(1)).toContain('{"t":"ping"}');
  await sleep(250);
  expect(ups).toEqual([true, false]);
  await link.stop();
});

test("a permission ends after a month without use, and using it makes it last", () => {
  const DAY = 86_400_000, file = join(dir, "s.json");
  let now = Date.parse("2026-12-23T12:00:00Z");
  const p = new Permission(file, "here", () => now), has = () => p.given("s", "a") !== undefined;
  p.give("s", "a", "Sam");
  now += (UNUSED_DAYS - 1) * DAY;
  expect(has()).toBe(true);
  p.use("s", "a");
  now += (UNUSED_DAYS - 1) * DAY;
  expect([has(), p.any("s")?.name]).toEqual([true, "Sam"]);
  now += 2 * DAY;
  expect([has(), p.any("s")]).toEqual([false, undefined]);
  // It doesn't come back by using it, and a clock that was wrong doesn't make it last for ever.
  p.use("s", "a");
  expect(has()).toBe(false);
  p.give("s", "a", "Sam");
  now -= 400 * DAY;
  expect(has()).toBe(false);
});

test("copied to another computer the file allows nothing, and that one gets a number of its own", () => {
  const a = new Permission(join(dir, "a.json"), "one"), id = a.device();
  a.give("s", "p", "Sam");
  expect(new Permission(a.file, "one").given("s", "p")).toBeDefined();
  copyFileSync(a.file, join(dir, "b.json"));
  const b = new Permission(join(dir, "b.json"), "two");
  expect(b.given("s", "p")).toBeUndefined();
  expect(b.device()).not.toBe(id);
  expect(b.device()).toBe(b.device());
  b.give("s", "p", "Sam");
  expect(b.given("s", "p")).toBeDefined();
  expect(a.device()).toBe(id);
  // What it knows the computer by isn't in the file.
  expect(readFileSync(a.file, "utf8")).not.toContain("one");
  expect(new Permission(a.file).given("s", "p")).toBeUndefined();
});

test("the switch for sending only what's new is kept with everything else in the file", () => {
  const p = new Permission(join(dir, "s.json"), "here");
  expect(p.threads()).toBe(true);
  writeFileSync(p.file, '{"threads": false}');
  expect(p.threads()).toBe(false);
  p.give("s", "a", "Sam");
  expect([p.threads(), p.given("s", "a") !== undefined, new Permission(p.file, "elsewhere").threads()]).toEqual([false, true, false]);
});
