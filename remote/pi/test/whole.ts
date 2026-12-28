// The packages as pi loads them, whole, in a pretend pi: each one from its own index.ts and, as in life, with its own copy of all modules.

import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "./pi.ts";
import "./pi.ts";

export const ROOT = join(import.meta.dir, "..");
export const PARTS = ["hic-background-tasks", "hic-subagents", "hic-todos", "hic-artifacts", "hic-notify", "hic-cron"], ALL = ["hic-core", ...PARTS];

/** The packages as they're installed, in a new folder. `old`: those that are of another version. */
export function installed(names: readonly string[], old: readonly string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "hic-whole-"));
  for (const n of names) {
    cpSync(join(ROOT, n), join(dir, n), { recursive: true });
    if (old.includes(n)) { const p = JSON.parse(readFileSync(join(dir, n, "package.json"), "utf8")) as Json; writeFileSync(join(dir, n, "package.json"), JSON.stringify({ ...p, version: "1.0.0" })); }
    if (n === "hic-core") writeFileSync(join(dir, n, "hic.json"), '{"provider":"chat.example.com","address":"http://127.0.0.1:1"}');
  }
  return dir;
}

type Handler = (e: Json, c: Json) => unknown;
/** One pi with one session. After `reload` its packages are new ones, and the process is the same. */
export class Whole {
  tools = new Map<string, Json>(); commands = new Map<string, Json>(); active = ["read", "bash", "edit", "write"];
  readonly notes: string[] = []; readonly sent: { m: Json; o: Json }[] = []; readonly entries: Json[] = []; readonly status = new Map<string, string | undefined>(); readonly wrong: unknown[] = [];
  /** How steps are drawn of tools that aren't there yet, and what there was of both when pi drew the conversation again after `reload`. */
  drawers: ((tool: string, next: () => unknown) => Json)[] = []; early: { tools: string[]; drawn: string[] } | undefined;
  drawEntry: Json | undefined; provider: Json | undefined;
  private on = new Map<string, Handler[]>();
  private bus = new Map<string, ((x: unknown) => void)[]>();
  readonly ctx: Json;
  constructor(readonly mode = "rpc", readonly branch: Json[] = []) {
    const dir = mkdtempSync(join(tmpdir(), "hic-pi-"));
    process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
    mkdirSync(join(dir, "agent"));
    const model = { provider: "chat.example.com", id: "ours", name: "Ours", contextWindow: 200_000 };
    this.ctx = {
      mode, hasUI: mode !== "print" && mode !== "json", cwd: dir, isIdle: () => true, isProjectTrusted: () => true, model, thinkingLevel: "low", getContextUsage: () => undefined, abort: () => {},
      modelRegistry: { runtime: { streamSimple: () => {} }, find: () => model, getAvailable: () => [model], getProvider: () => ({ baseUrl: "http://127.0.0.1:1/v1" }), getProviderAuth: async () => ({ auth: { apiKey: "sk-inf-0123456789abcdef" } }) },
      sessionManager: { getSessionId: () => "s1", getBranch: () => branch, getEntries: () => [...branch, ...this.entries], getHeader: () => ({ type: "session", version: 3 }) },
      ui: { theme: { fg: (_: string, t: string) => t }, setStatus: (k: string, t?: string) => this.status.set(k, t), setWidget: () => {}, notify: (t: string) => this.notes.push(t), select: async () => undefined, confirm: async () => false },
    };
  }
  /** As pi does it: one after the other, each waited for. One that throws is an error of that package. */
  async load(files: readonly string[]): Promise<this> {
    const pi = {
      registerTool: (t: Json) => { this.tools.set(t.name, t); if (!this.active.includes(t.name)) this.active.push(t.name); }, registerCommand: (n: string, c: Json) => this.commands.set(n, c), registerToolRenderer: (f: Json) => this.drawers.push(f), registerMessageRenderer: () => {}, registerEntryRenderer: (_: string, f: Json) => { this.drawEntry = f; }, registerProvider: (p: Json) => { this.provider = p; },
      getActiveTools: () => this.active, getAllTools: () => [{ name: "bash", sourceInfo: { source: "builtin" } }, ...[...this.tools.values()].filter((t) => t.name !== "bash")], getSettings: () => ({}), getCommands: () => [], getThinkingLevel: () => "low", getSessionName: () => undefined,
      sendMessage: (m: Json, o: Json) => this.sent.push({ m, o }), sendUserMessage: () => {}, appendEntry: (customType: string, data: Json) => this.entries.push({ type: "custom", customType, data }), appendUsage: () => {},
      on: (e: string, f: Handler) => this.on.set(e, [...(this.on.get(e) ?? []), f]),
      events: { on: (e: string, f: (x: unknown) => void) => this.bus.set(e, [...(this.bus.get(e) ?? []), f]), emit: (e: string, x: unknown) => { for (const f of this.bus.get(e) ?? []) try { f(x); } catch (w) { this.wrong.push(w); } } },
    };
    for (const f of files) try { await (await import(f)).default(pi); } catch (w) { this.wrong.push(w); }
    return this;
  }
  packages(dir: string, order: readonly string[]): Promise<this> { return this.load(order.map((n) => join(dir, n, "src/index.ts"))); }
  async emit(e: string, x: Json = {}): Promise<unknown[]> { const out: unknown[] = []; for (const f of this.on.get(e) ?? []) try { out.push(await f(x, this.ctx)); } catch (w) { this.wrong.push(w); } return out; }
  begin(reason = "startup"): Promise<unknown[]> { return this.emit("session_start", { reason }); }
  close(reason = "quit"): Promise<unknown[]> { return this.emit("session_shutdown", { reason }); }
  async reload(dir: string, order: readonly string[]): Promise<void> {
    await this.close("reload");
    this.drawers = [];
    [this.tools, this.commands, this.on, this.bus, this.active] = [new Map(), new Map(), new Map(), new Map(), ["read", "bash", "edit", "write"]];
    await this.packages(dir, order);
    this.early = { tools: [...this.tools.keys()], drawn: ["agent", "message", "workflow", "run_decide", "job_context", "job_decide", "other"].filter((n) => this.drawers.some((f) => f(n, () => undefined)?.renderResult)) };
    await this.begin("reload");
  }
  async call(name: string, a: Json): Promise<string> { const r = await this.tools.get(name)!.execute(`c${Math.random()}`, a, undefined, undefined, { ...this.ctx, tools: [], executeTool: async () => ({ isError: false, result: { content: [] } }) }); return r.content[0].text; }
  /** What the model gets of each tool, in the order that it gets them in. */
  said(): Json[] { return this.active.flatMap((n) => { const t = this.tools.get(n); return t ? [{ name: n, description: t.description, promptSnippet: t.promptSnippet, promptGuidelines: t.promptGuidelines, parameters: t.parameters }] : []; }); }
}
