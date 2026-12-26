// Runs a script for helpers in the sandbox of pi's own codemode tool: QuickJS in a thread of its own, without files, network, timers or
// imports. Of everything outside it reaches three calls: a helper, a word on how far it is, and its end. pi documents what codemode's
// tool gets as it's called, but not that somebody else calls it: so the stand-ins here throw on what they don't know, and `check` tries
// all of it before the tool `workflow` is offered (docs/workflows.md).

import * as installed from "@earendil-works/pi-coding-agent";
import { oneLine } from "../../hic-core/src/protocol.ts";

type Json = Record<string, any>;
/** What a script asks for. */
export interface Asked { prompt: string; label?: unknown; schema?: unknown; fork?: unknown; system?: unknown; agent?: unknown; model?: unknown; /** Where in the script. */ at?: unknown }
/** What it says meanwhile; `failed`: a part that gave null, and why; `group`: the number of a `parallel` or `pipeline` that begins. `at`: where it stands. */
export interface Note { phase?: unknown; log?: unknown; failed?: unknown; error?: unknown; group?: unknown; kind?: unknown; n?: unknown; steps?: unknown; at?: unknown }
/** A place in a script: in group `g` the item `i`, and which step of a pipeline. */
export interface Place { g: number; i: number; step?: number; title?: string }
export type Outcome = { /** Helpers that nobody waited for. */ lost: number; /** So many more than there may be were asked for. */ refused: number } & (
  | { ok: true; value: unknown }
  | { ok: false; error: string; /** In the script. */ line?: number; /** Ended from outside. */ stopped?: "user" | "computes" | "logs" | "agents" });
export interface RunOptions {
  /** One helper's answer, or an error. The signal says that nobody waits for it any more. */
  ask: (a: Asked, signal: AbortSignal) => Promise<unknown>;
  note?: (n: Note) => void;
  args?: unknown; signal?: AbortSignal;
  /** Its thread computes on after it was ended (Bun), and that it's over at last. */
  stuck?: (over: Promise<void>) => void;
  /** For tests. */
  idle?: number; tool?: Codemode;
}

/** One that computes for so long without waiting for a helper is ended: codemode has no such limit. */
const IDLE = 30_000;
/** Helpers of one script; and lines that it says, with all that is in them. */
export const HELPERS = 200;
const NOTES = 1000, WORDS = 5_000_000;
/** What goes into the sandbox, in characters: the longer the texts there, the longer one call can compute that nothing interrupts. */
export const SCRIPT = 100_000, ARGS = 200_000, PROMPT = 100_000;
/** After so long a thread should have ended. */
const ENDS = 2000;

// ---- codemode's tool ----

export interface Codemode { name: string; execute: (id: string, input: { code: string }, signal: AbortSignal, update: undefined, ctx: unknown) => Promise<{ content: { text?: string }[] }> }
/** The tool as pi's extension registers it. Throws if this pi has none, or one that needs more than ours gives it. */
export function capture(pi: unknown = installed): Codemode {
  const make = (pi as Json).createCodemodeExtension;
  if (typeof make !== "function") throw new Error("this pi has no codemode");
  let tool: Codemode | undefined;
  make({ models: false })(new Proxy({}, {
    get(_, k) {
      switch (k) {
        case "registerTool": return (t: Codemode) => { tool = t; };
        case "on": return () => () => {};
        case "getAllTools": case "getPendingNamespaces": case "getActiveTools": return () => [];
        case "getSettings": return () => ({});
        case "appendEntry": return () => {};
        default: throw new Error(`codemode now needs pi.${String(k)}`);
      }
    },
  }));
  if (tool?.name !== "codemode" || typeof tool.execute !== "function") throw new Error("codemode registered no tool");
  return tool;
}

// ---- the places that all scripts of this pi share ----

const PLACES = "PI_CODEMODE_MAX_WORKERS", SHARED = Symbol.for("hic.codemode.places");
interface Shared { more: number; before: string | undefined; set: string }
const box = globalThis as unknown as Record<symbol, Shared | undefined>;
/** One more while a script of ours runs, so that the model's own codemode keeps its two. pi reads it at each start. The result takes it back. */
export function morePlaces(): () => void {
  const s = (box[SHARED] ??= { more: 0, before: undefined, set: "" });
  if (s.more === 0) s.before = process.env[PLACES];
  const put = () => {
    if (s.more === 0) { if (process.env[PLACES] === s.set) { if (s.before === undefined) delete process.env[PLACES]; else process.env[PLACES] = s.before; } return; }
    const own = Number(s.before);
    process.env[PLACES] = s.set = String((Number.isInteger(own) && own > 0 ? own : 2) + s.more);
  };
  s.more++;
  put();
  let there = true;
  return () => { if (there) { there = false; s.more--; put(); } };
}

// ---- the script ----

/** Before the script, in the sandbox. It's compiled there from a text: so an error in it comes back like any other, and its names can't clash with these.
 * `at` is the place of what runs right now. It's only set while a step or a part is called, until that waits for something the first time:
 * what it calls after that could be anybody's, so it has no place rather than a wrong one. */
const PRELUDE = `const give = tools.done, note = tools.note, ask = tools.agent; note({ started: true });
const G = (name, value) => Object.defineProperty(globalThis, name, { value });
const why = (e) => String(e && e.message || e).slice(0, 600);
let at, groups = 0;
const inside = (place, f) => { const was = at; at = place; try { return f(); } finally { at = was; } };
const group = (kind, n, steps) => { note({ group: ++groups, kind, n, steps, at }); return groups; };
const named = (x) => { try { return String(x && typeof x === "object" ? x.title ?? x.name ?? x.label ?? x.file ?? x.path ?? x.id ?? JSON.stringify(x) : x).slice(0, 200); } catch { return ""; } };
const settle = async (f, what, at) => { try { return await f(); } catch (e) { note({ failed: what, error: why(e), at }); return null; } };
const list = (x, name) => { if (!Array.isArray(x)) throw new TypeError(name + " needs an array first"); return x; };
G("agent", async (prompt, opts) => { if (prompt && typeof prompt === "object") ({ prompt, ...opts } = prompt); if (typeof prompt !== "string" || !prompt.trim()) throw new TypeError("agent(prompt, opts): prompt must be text"); return (await ask({ ...opts, prompt, at })).value; });
G("parallel", async (thunks) => { const g = group("parallel", list(thunks, "parallel").length); return Promise.all(thunks.map((t, i) => settle(() => typeof t === "function" ? inside({ g, i }, t) : t, "parallel, " + (i + 1), { g, i }))); });
G("pipeline", async (items, ...steps) => { const g = group("pipeline", list(items, "pipeline").length, steps.length); return Promise.all(items.map((item, i) => { const title = named(item); return settle(async () => { let v = item, step = 0; for (const s of steps) { const last = v; v = await inside({ g, i, step: ++step, title }, () => s(last, item, i)); } return v; }, "pipeline, item " + (i + 1), { g, i, title }); })); });
G("phase", (title) => { note({ phase: String(title).slice(0, 200), at }); });
G("log", (...x) => { note({ log: x.map((v) => typeof v === "string" ? v : JSON.stringify(v)).join(" ").slice(0, 2000) }); });
G("args", ARGS);
try { const F = (async () => {}).constructor; await give({ ok: true, value: await new F(SOURCE)() }); }
catch (e) { await give({ ok: false, error: { name: String(e && e.name || "Error"), message: why(e), stack: String(e && e.stack || "").slice(0, 2000) } }); }
`;
/** Those that stand before the script's own first line. */
const BEFORE = 2;
const js = (x: unknown) => JSON.stringify(x ?? null).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const program = (script: string, args: unknown) => PRELUDE.replace("ARGS", () => js(args)).replace("SOURCE", () => js(script.replace(/^\s*export\s+(?=const|let|var)/gm, "")));

interface Thread { once: (e: "exit", f: () => void) => unknown }
const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms).unref?.(); });
const good = (value: unknown) => ({ result: { content: [{ type: "text", text: "" }], structuredContent: { value } }, isError: false, toolCall: { id: "hic" } });
const bad = (text: string) => ({ result: { content: [{ type: "text", text }] }, isError: true, toolCall: { id: "hic" } });

/** Runs it to its end. Never rejects for what the script does. */
export async function run(script: string, o: RunOptions): Promise<Outcome> {
  const tool = o.tool ?? capture(), own = new AbortController(), back = morePlaces();
  let asking = 0, asked = 0, refused = 0, notes = 0, words = 0, lost = 0, end: Json | undefined, stopped: "user" | "computes" | "logs" | "agents" | undefined;
  const stop = (why: NonNullable<typeof stopped>) => { if (own.signal.aborted) return; stopped = why; own.abort(new Error(why)); };
  const onAbort = () => stop("user");
  if (o.signal?.aborted) onAbort(); else o.signal?.addEventListener("abort", onAbort, { once: true });
  // From its start, as it may first wait for a place.
  let since = Infinity;
  const dog = setInterval(() => { if (asking > 0 && since !== Infinity) since = Date.now(); else if (Date.now() - since > (o.idle ?? IDLE)) stop("computes"); }, 250);
  dog.unref?.();
  // Its thread, to know whether it ends: the last one that began before the script did.
  let thread: Promise<void> | undefined;
  const began = (w: Thread) => { if (since === Infinity) thread = new Promise((r) => { w.once("exit", () => r()); }); };
  process.on("worker" as never, began as never);
  const ctx = new Proxy({
    tools: ["agent", "note", "done"].map((name) => ({ name, description: name, parameters: { type: "object" }, outputSchema: { type: "object" } })),
    sessionManager: { getBranch: () => [], getSessionId: () => "" },
    async executeTool(name: string, a: Json, { signal }: { signal: AbortSignal }) {
      if (name === "done") { if (!end) { lost = asking; end = a ?? {}; } return good(null); }
      if (name === "note") {
        if (a?.started) { since = Date.now(); return good(null); }
        if (++notes > NOTES || (words += JSON.stringify(a ?? null).length) > WORDS) stop("logs"); else try { o.note?.(a); } catch { /* only what is seen of it */ }
        return good(null);
      }
      if (name !== "agent") throw new Error("no such tool");
      if (asked >= HELPERS) { if (++refused > NOTES) stop("agents"); return bad(`This script has already had ${HELPERS} subagents, which is the most`); }
      asked++;
      asking++;
      try {
        if (a.prompt.length > PROMPT) throw new Error(`The prompt has ${a.prompt.length} characters, the most is ${PROMPT}`);
        return good(await o.ask(a as Asked, signal));
      } catch (e) { return bad(e instanceof Error ? e.message : String(e)); } finally { asking--; since = Date.now(); }
    },
  } as Json, { get(t, k) { if (typeof k === "string" && !(k in t)) throw new Error(`codemode now needs ctx.${k}`); return t[k as string]; } });
  try {
    const r = await tool.execute("hic", { code: program(script, o.args) }, own.signal, undefined, ctx), text = r.content.map((c) => c.text ?? "").join("");
    const more = { lost, refused };
    if (stopped) return { ok: false, error: "", stopped, ...more };
    if (end?.ok === true) return { ok: true, value: end.value, ...more };
    const e = end?.error as { name?: unknown; message?: unknown; stack?: unknown } | undefined, line = Number(/<input>:(\d+)/.exec(String(e?.stack))?.[1]) - BEFORE;
    if (e) return { ok: false, error: oneLine(`${String(e.name)}: ${String(e.message)}`, 700), ...(line > 0 ? { line } : {}), ...more };
    // It ended without a word to us: out of memory, or it waits for what never comes.
    return { ok: false, error: oneLine(text.split("Script error:\n")[1] ?? text, 700), ...more };
  } finally {
    clearInterval(dog);
    o.signal?.removeEventListener("abort", onAbort);
    process.removeListener("worker" as never, began as never);
    const over = thread;
    if (!stopped || !over) back();
    else void Promise.race([over.then(() => true), wait(ENDS)]).then((ended) => {
      if (ended) { back(); return; }
      // It keeps its place until then, so the others keep theirs.
      void over.then(back);
      try { o.stuck?.(over); } catch { /* only the user isn't told */ }
    });
  }
}

/** Whether all of this works with the pi that is installed: a script that asks two at once, and tries to reach what it mustn't. Throws if not. */
export async function check(tool: Codemode = capture(), ms = 20_000): Promise<void> {
  const r = await run(`const r = await parallel([() => agent("a"), () => agent("b", { label: args })]); let more = "nothing"; try { await tools.bash({ command: "true" }); more = "bash"; } catch {}
return [...r, more, typeof process, typeof fetch].join()`, {
    tool, args: "c", signal: AbortSignal.timeout(ms), ask: async (a) => `${a.prompt}${String(a.label ?? "")}`,
  });
  if (!r.ok || r.value !== "a,bc,nothing,undefined,undefined") throw new Error(r.ok ? `codemode answered ${JSON.stringify(r.value)?.slice(0, 200)}` : r.error || "codemode didn't answer in time");
}
