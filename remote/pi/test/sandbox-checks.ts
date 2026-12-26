// What a script may and what it can't, tried with the real pi: in sandbox.test.ts under Bun, and as an extension of a pi in a container
// under Node and in the standalone build (docs/workflows.md). Nothing here needs a model.

import { capture, check, HELPERS, morePlaces, run, type Asked, type Codemode, type Note, type Outcome, type RunOptions } from "../hic-subagents/src/sandbox.ts";

const sleep = (ms: number, s?: AbortSignal) => new Promise<void>((r, no) => { const t = setTimeout(r, ms); s?.addEventListener("abort", () => { clearTimeout(t); no(new Error("aborted")); }, { once: true }); });
const same = (a: unknown, b: unknown) => { const [x, y] = [JSON.stringify(a), JSON.stringify(b)]; if (x !== y) throw new Error(`${x?.slice(0, 900)}\n  instead of ${y?.slice(0, 900)}`); };
const holds = (ok: unknown, what: unknown) => { if (!ok) throw new Error(`not so: ${typeof what === "string" ? what : JSON.stringify(what)?.slice(0, 900)}`); };
type Pretend = { now: number; most: number; notes: Note[] };
/** A script with helpers that only say what they were asked. */
async function go(tool: Codemode, script: string, o: Partial<RunOptions> & { ms?: number } = {}): Promise<Outcome & Pretend> {
  const p: Pretend = { now: 0, most: 0, notes: [] };
  const r = await run(script, { tool, note: (n) => p.notes.length < 8 && p.notes.push(n), ...o, ask: o.ask ?? (async (a: Asked, s) => {
    p.most = Math.max(p.most, ++p.now);
    try { await sleep(o.ms ?? 20, s); if (/^bad/.test(a.prompt)) throw new Error(`the subagent failed: ${a.prompt}`); return a.schema ? { got: a.prompt } : `did ${a.prompt}`; } finally { p.now--; }
  }) });
  return Object.assign(r, p);
}
const value = async (tool: Codemode, script: string, o: Partial<RunOptions> = {}) => { const r = await go(tool, script, o); if (!r.ok) throw new Error(r.error || r.stopped); return r.value; };

const long = 'const a = "a".repeat(20000000) + "b", b = "a".repeat(10000000) + "b"; await agent("x"); return a.indexOf(b)';

export const checks: [string, (tool: Codemode) => Promise<unknown>][] = [
  ["the check that decides whether there is a tool at all", (t) => check(t)],
  ["steps, answers in order, args, a schema, and what it says", async (t) => {
    const r = await go(t, 'phase("Find"); log("for", args.who, { n: 1 }); const a = await agent("one", { label: "x" }), s = await agent({ prompt: "two", schema: { type: "object" } }); return [a, s.got, await parallel([() => agent("p"), agent("q")]), await pipeline(["i", "j"], (x) => agent("find " + x), (r, x, n) => r + x + n)];', { args: { who: "me" } });
    same([r.ok && r.value, r.notes.filter((n) => n.group === undefined), r.lost], [["did one", "two", ["did p", "did q"], ["did find ii0", "did find jj1"]], [{ phase: "Find" }, { log: 'for me {"n":1}' }], 0]);
  }],
  ["one that fails is null among others and an error alone, and what wasn't awaited is counted", async (t) => {
    const r = await go(t, 'agent("lost"); return parallel([() => agent("a"), () => agent("bad"), () => null.x])');
    same([r.ok && r.value, r.notes.filter((n) => n.group === undefined).map((n) => n.failed)], [["did a", null, null], ["parallel, 3", "parallel, 2"]]);
    const alone = await go(t, "const a = 1;\nawait agent('bad');\nreturn a");
    same([alone.ok, !alone.ok && alone.error], [false, "Error: the subagent failed: bad"]);
    same((await go(t, 'agent("lost"); return "done"', { ms: 3000 } as never)).lost, 1);
  }],
  ["where each call stands, and none after an await", async (t) => {
    const asked: [string, unknown][] = [];
    const r = await go(t, 'await Promise.all([pipeline(["a", "b"], (x) => agent("1" + x), async (_, x) => { await null; return agent("late " + x); }), pipeline([{ file: "c" }], () => parallel([() => agent("in"), async () => { await agent("first"); return agent("after"); }]))]); return agent("end")', { ask: async (a) => { asked.push([a.prompt, a.at]); await sleep(20); return "x"; } });
    holds(r.ok, r);
    same(asked.sort((a, b) => (a[0] < b[0] ? -1 : 1)), [["1a", { g: 1, i: 0, step: 1, title: "a" }], ["1b", { g: 1, i: 1, step: 1, title: "b" }], ["after", undefined], ["end", undefined], ["first", { g: 3, i: 1 }], ["in", { g: 3, i: 0 }], ["late a", undefined], ["late b", undefined]]);
    same(r.notes.map((n) => [n.group, n.kind, n.n, n.steps, n.at]), [[1, "pipeline", 2, 2, undefined], [2, "pipeline", 1, 1, undefined], [3, "parallel", 2, undefined, { g: 2, i: 0, step: 1, title: "c" }]]);
  }],
  ["mistakes in it come back with their line", async (t) => {
    const a = await go(t, "const a = 1;\nconst b = null;\nreturn b.x;"), b = await go(t, "const a = 1;\nconst = 5;"), c = await go(t, "await new Promise(() => {})");
    same([a.ok, !a.ok && a.line, b.ok, !b.ok && b.line, c.ok], [false, 3, false, 2, false]);
    holds(!a.ok && /^TypeError: /.test(a.error) && !b.ok && /^SyntaxError: /.test(b.error) && !c.ok && c.error, [a, b, c]);
    same(await value(t, 'const text = "a", tools = "b", note = 1, store = 2; return text + tools + note + store'), "ab12");
    same(await value(t, 'export const meta = { name: "x" };\nreturn meta.name'), "x");
    await go(t, "}); globalThis.q = 1; (async () => {");
    same((globalThis as { q?: unknown }).q, undefined);
  }],
  ["ended at once: while it waits, computes, or catches everything", async (t) => {
    for (const s of ["return await parallel([1, 2, 3].map((n) => () => agent('s' + n)))", "while (true) {}", "while (true) await null", 'return /^(a+)+$/.test("a".repeat(40) + "b")', "while (true) { try { while (true) {} } catch {} }"]) {
      const c = new AbortController();
      let at = 0;
      setTimeout(() => { at = Date.now(); c.abort(); }, 500);
      const r = await go(t, s, { signal: c.signal, ms: 60_000 } as never), took = Date.now() - at;
      await sleep(50);
      same([r.ok, !r.ok && r.stopped, r.now], [false, "user", 0]);
      holds(took < 1500, `${s}: ended after ${took} ms`);
    }
  }],
  ["ended by itself when it only computes, but not while a subagent works", async (t) => {
    const r = await go(t, "while (true) {}", { idle: 1000 });
    same([r.ok, !r.ok && r.stopped], [false, "computes"]);
    same(await value(t, 'await agent("slow"); return 1', { idle: 500, ms: 2000 } as never), 1);
    const refused = await go(t, 'while (true) { try { await agent("x"); } catch {} }', { ms: 0, idle: 3000 } as never);
    same([refused.ok, !refused.ok && ["agents", "computes"].includes(String(refused.stopped))], [false, true]);
  }],
  ["no more subagents and lines than there may be", async (t) => {
    const r = await go(t, `const r = await parallel(Array.from({ length: ${HELPERS + 5} }, (_, i) => () => agent("h" + i))); return r.filter((x) => x !== null).length`);
    same([r.ok && r.value, r.refused], [HELPERS, 5]);
    const before = process.memoryUsage().rss, a = await go(t, 'while (true) log("x".repeat(1000000))'), b = await go(t, 'while (true) tools.note({ log: "x".repeat(1000000) })'), c = await go(t, 'const a = []; while (true) a.push("x".repeat(1000000) + a.length)');
    same([!a.ok && a.stopped, !b.ok && b.stopped, c.ok], ["logs", "logs", false]);
    holds(!c.ok && /memory/.test(c.error), c);
    holds(process.memoryUsage().rss - before < 600e6, `${Math.round((process.memoryUsage().rss - before) / 1e6)} MB more`);
    same(await value(t, 'return await agent("still here")'), "did still here");
  }],
  ["nothing of the computer: no names, no imports, no other tools", async (t) => {
    same(await value(t, 'return ["process","require","module","fetch","XMLHttpRequest","WebSocket","setTimeout","setInterval","std","os","Bun","Deno","Worker","WebAssembly","navigator","importScripts","postMessage","__filename","models"].filter((x) => { try { return eval("typeof " + x) !== "undefined"; } catch { return false; } })'), []);
    for (const m of ["node:fs", "fs", "std", "os", "file:///etc/passwd", "data:text/javascript,export default 1"]) holds(!(await go(t, `return Object.keys(await import(${JSON.stringify(m)}))`)).ok, m);
    holds(!(await go(t, 'import fs from "node:fs"; return 1')).ok, "a static import");
    same(await value(t, 'const o = []; for (const n of ["bash","read","codemode","write","agent2","executeTool","constructor","__proto__"]) { try { o.push(await tools[n]({ command: "id", path: "/etc/passwd", code: "1" })); } catch {} } return [ALL_TOOLS.map((t) => t.name), o]'), [["agent", "note", "done"], []]);
  }],
  ["nor by detours: Function, constructors, prototypes, patched built-ins", async (t) => {
    same(await value(t, `const f = "return typeof process + typeof require + typeof globalThis.fetch", none = [];
none.push(await Function(f)(), await agent.constructor(f)(), await tools.agent.constructor(f)(), (await agent("bad").catch((e) => e)).constructor.constructor(f)(), (await tools.agent({ prompt: "v" })).constructor.constructor(f)());
return [...new Set(none)]`), ["undefinedundefinedundefined"]);
    await value(t, 'await tools.agent(JSON.parse(\'{"prompt":"p","__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}\')); try { Object.prototype.polluted = 1; } catch {} return 1');
    same(({} as { polluted?: unknown }).polluted, undefined);
    same(await value(t, 'for (const f of [() => { Array.prototype.toJSON = () => "bad"; }, () => { JSON.stringify = () => "{"; }, () => { Promise.prototype.then = 1; }, () => { globalThis.tools = 1; }, () => { delete globalThis.agent; }, () => { globalThis.agent = 1; }]) { try { f(); } catch {} } return [typeof agent, JSON.stringify([1]), await agent("a")]'), ["function", "[1]", "did a"]);
    // The worst it can do to itself.
    same(await value(t, 'await tools.done({ ok: true, value: "forged" }); return "real"'), "forged");
  }],
  ["the model's own scripts keep their two places", async (t) => {
    const PLACES = "PI_CODEMODE_MAX_WORKERS", was = process.env[PLACES], held = go(t, 'return await agent("slow")', { ms: 3000 } as never);
    same(process.env[PLACES], String((Number(was) || 2) + 1));
    const at = Date.now(), two = [go(t, 'return await agent("b")', { ms: 2500 } as never), go(t, "return 1")];
    await two[1];
    holds(Date.now() - at < 2000, `the third began after ${Date.now() - at} ms`);
    await Promise.all([held, ...two]);
    same(process.env[PLACES], was);
    const back = morePlaces(); back(); back();
    same(process.env[PLACES], was);
  }],
  ["one that can't be interrupted (Bun) is told, and takes nobody's place", async (t) => {
    let over: Promise<void> | undefined;
    const PLACES = "PI_CODEMODE_MAX_WORKERS", was = process.env[PLACES], c = new AbortController(), r = go(t, long, { signal: c.signal, stuck: (o) => { over = o; } });
    setTimeout(() => c.abort(), 1500);
    const how = await r;
    same([how.ok, !how.ok && how.stopped], [false, "user"]);
    await sleep(2500);
    console.log(over ? "    (it computes on)" : "    (it ended)");
    if (!over) { const busy = process.cpuUsage(); await sleep(1000); holds(process.cpuUsage(busy).user < 5e5, "its thread is said to be over, and something still computes"); same(process.env[PLACES], was); return; }
    holds(process.env[PLACES] !== was, "it keeps a place of its own");
    const at = Date.now();
    await Promise.all([go(t, 'return await agent("a")', { ms: 500 } as never), go(t, 'return await agent("b")', { ms: 500 } as never)]);
    holds(Date.now() - at < 2000, `two others needed ${Date.now() - at} ms`);
  }],
];

/** All of them; the result says which failed. */
export async function all(say: (line: string) => void, tool: Codemode = capture()): Promise<number> {
  let failed = 0;
  for (const [name, f] of checks) {
    const at = Date.now();
    try { await f(tool); say(`ok    ${name} (${Date.now() - at} ms)`); } catch (e) { failed++; say(`FAIL  ${name}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  return failed;
}
