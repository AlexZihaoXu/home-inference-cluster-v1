// The tool `agent` in a pretend pi, for the tests of it.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseOf } from "./base.ts";
import { Pretend, type Json } from "./pi.ts";
import { Computer } from "../hic-core/src/computer.ts";
const { awake } = await import("../hic-core/src/wake.ts"), { Background } = await import("../hic-background-tasks/src/background.ts"), { AgentTool } = await import("../hic-subagents/src/agent.ts");

/** One that the test moves. */
export class Hand {
  at = 1_800_000_000_000; private all = new Map<object, { at: number; f: () => void }>();
  now = () => this.at;
  set = (f: () => void, ms: number) => { const t = {}; this.all.set(t, { at: this.at + ms, f }); return t; };
  clear = (t: unknown) => { this.all.delete(t as object); };
  move(ms: number) { this.at += ms; for (const [t, x] of [...this.all]) if (x.at <= this.at) { this.all.delete(t); x.f(); } }
  get waiting() { return this.all.size; }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const until = async (f: () => unknown, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (f()) return; throw new Error("timed out"); };
const all: { close: (reason: string) => Promise<void> }[] = [];
/** After each test: a file says so itself, as this one is only loaded once for all of them. */
export const clear = async () => { for (const x of all.splice(0)) await x.close("quit"); Pretend.model = async (s, t) => s.says(`did: ${t}`); Pretend.all = []; };
export const MODEL = { provider: "hic", id: "ours", name: "Ours", contextWindow: 300_000 };

export function make(o: { mode?: string; tools?: string[]; other?: boolean; block?: (name: string, a: Json) => string | undefined; branch?: Json[]; reason?: string; dir?: string; confirm?: boolean; ui?: boolean; helpers?: boolean; clock?: Hand } = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "hic-agent-")), tools = new Map<string, Json>(), sent: { m: Json; o: Json }[] = [], entries: Json[] = [], status: (string | undefined)[] = [], notes: string[] = [], used: Json[] = [], ran: [string, Json][] = [], asked: string[] = [];
  const active = o.tools ?? ["read", "bash", "edit"];
  for (const name of ["read", "edit", "web_search", "subagent", "ask_user"]) tools.set(name, { name, description: `${name}.`, parameters: { type: "object", properties: {} }, execute: async (_: string, a: Json) => ({ content: [{ type: "text", text: `${name} ${JSON.stringify(a)}` }] }) });
  if (o.other) tools.set("agent", { name: "agent", theirs: true });
  const pi: Json = {
    registerTool: (t: Json) => { tools.set(t.name, t); if (!active.includes(t.name)) active.push(t.name); t.prepareLoadout?.({ registered: [...tools.values()].map((x) => ({ name: x.name, execute: (id: string, a: Json, s: unknown) => x.execute(id, a, s, undefined, caller) })) }); }, getActiveTools: () => active, getAllTools: () => [{ name: "bash", sourceInfo: { source: "builtin" } }, ...[...tools.values()].filter((t) => t.name !== "bash").map(({ prepareLoadout: _, ...t }) => t)], getSettings: () => ({ packages: ["x"], theme: "dark" }),
    /* The turn that it begins has begun. */ sendMessage: (m: Json, how: Json) => { sent.push({ m, o: how }); queueMicrotask(() => awake(ctx as never)); }, appendEntry: (customType: string, data: Json) => entries.push({ type: "custom", customType, data }), appendUsage: (u: Json) => used.push(u),
  };
  const registry = { runtime: { streamSimple: () => {} }, find: (p: string, id: string) => (p === MODEL.provider && id === MODEL.id ? MODEL : undefined), getAvailable: () => [MODEL, { provider: "far", id: "big", name: "Big", contextWindow: 100_000 }] };
  const ctx: Json = {
    mode: o.mode ?? "tui", hasUI: o.ui !== false, cwd: join(dir, "work"), isIdle: () => true, isProjectTrusted: () => true, model: MODEL, thinkingLevel: "low", modelRegistry: registry,
    sessionManager: { getSessionId: () => "s1", getBranch: () => o.branch ?? [], getHeader: () => ({ type: "session", version: 3, id: "s1" }) }, getContextUsage: () => ({ tokens: 150_000 }),
    ui: { theme: { fg: (_: string, t: string) => t }, setStatus: (_: string, t: string | undefined) => status.push(t), notify: (t: string) => notes.push(t), confirm: async (t: string) => { asked.push(t); return o.confirm === true; } },
  };
  /** What a tool gets, for code of ours that isn't a call. */
  const caller = { ...ctx, get tools() { return [...tools.values()].filter((x) => active.includes(x.name) && x.exposure !== "model-only"); }, executeTool: async () => ({ isError: false, result: { content: [] } }) };
  const computer = new Computer(join(dir, "agent", "hic", "state.json"));
  const base = baseOf(pi, { background: { count: () => b.programs.running().length, stop: (id: string) => b.stop(id) }, agents: { count: () => agents.helpers.running().length, stop: (id: string) => agents.stopById(id) } }), { mail, runs } = base;
  const states: string[] = [];
  const agents = new AgentTool(pi as never, { computer, agentDir: join(dir, "agent"), post: (p) => mail.post(p), there: () => runs.offerStop(), changed: (h, s) => { if (s) { states.push(`${h.id} ${h.state}`); runs.count(); } }, ...(o.clock ? { clock: o.clock } : {}) });
  const b = new Background(pi as never, { computer: { background: () => 60_000 } as never, mail, guide: "g", there: () => runs.offerStop(), changed: () => runs.count() });
  base.begin(ctx, o.reason ?? "startup");
  b.begin(ctx as never, o.reason ?? "startup");
  agents.begin(ctx as never, o.reason ?? "startup");
  agents.prompted({ contextFiles: [{ path: "/AGENTS.md", content: "rules" }], skills: [{ name: "theirs" }, { name: "artifacts" }], toolSnippets: { read: "Read files" }, toolGuidelines: { read: ["Read first"] } });
  const close = async (reason: string) => { await agents.close(reason); await b.close(reason); base.close(reason); };
  all.push({ close });
  let n = 0;
  const call = async (a: Json, more: { signal?: AbortSignal; update?: (r: Json) => void; name?: string } = {}): Promise<Json> => {
    const id = `call-${++n}`;
    let k = 0;
    const caller = { ...ctx, tools: [...tools.values()].filter((t) => active.includes(t.name) && t.exposure !== "model-only"), executeTool: async (name: string, args: Json, x: Json) => {
      const no = o.block?.(name, args);
      if (no) return { isError: true, result: { content: [{ type: "text", text: no }] } };
      ran.push([name, args]);
      try { const result = await tools.get(name)!.execute(`${id}/${++k}`, args, x.signal, x.onUpdate, ctx); return { isError: result.isError === true, result }; } catch (e) { return { isError: true, result: { content: [{ type: "text", text: (e as Error).message }] } }; }
    } };
    const r = await tools.get(more.name ?? "agent")!.execute(id, a, more.signal, more.update, caller);
    return { ...r, text: r.content[0].text };
  };
  return { caller, dir, pi, b, agents, tools, sent, entries, status, notes, used, ran, asked, call, close, ctx, computer, states };
}
