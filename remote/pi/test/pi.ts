// What the package needs of pi, as far as the tests go: bash that runs commands in the way it's given, and sessions for helpers whose
// model is a function of the test. The real pi is tried in containers.

import { mock } from "bun:test";
import { createContext, runInContext } from "node:vm";

export type Json = Record<string, any>;
let last = 0;
/** Never the same twice, as in life. */
const now = () => (last = Math.max(last + 1, Date.now()));
const plain = (text: string) => text.replace(/^\[(?:Message from (?:the (?:user|main agent)|subagent a\d+)|Automatic notice|Go on)[^\n]*\]\n?/, "");
export class Memory {
  entries: Json[];
  constructor(entries: Json[] = []) { this.entries = entries.filter((e) => e.type !== "session"); }
  appendCustomMessageEntry(customType: string, content: string, display: boolean) { this.entries.push({ type: "custom_message", id: `e${this.entries.length + 1}`, timestamp: new Date().toISOString(), customType, content, display }); }
  getEntries() { return [...this.entries]; }
  add(message: Json) { this.entries.push({ type: "message", id: `e${this.entries.length + 1}`, timestamp: new Date().toISOString(), message: { timestamp: now(), ...message } }); }
}
export const usage = (n: number) => ({ input: n - 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: n, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 } });
/** A helper's session: `model` says what its model does with a task. */
export class Pretend {
  static all: Pretend[] = [];
  static model: (s: Pretend, task: string) => Promise<void> = async (s, t) => s.says(`did: ${t}`);
  o: Json; heard = new Set<(e: Json) => void>(); over = new AbortController(); disposed = false; n = 0;
  /** What it was told, until its model reads it with `reads`. */
  told: { text: string; at: number }[] = [];
  agent = { steeringMode: "one-at-a-time", steer: (m: Json) => this.steer(m.content[0].text, m.timestamp), clearSteeringQueue: () => this.unsteer() };
  steer(text: string, at: number) { this.told.push({ text, at }); }
  unsteer() { this.told = []; }
  /** Without the line that says who wrote it: that one is in its memory. */
  reads(): string[] { const all = this.told; this.told = []; return all.map((x) => this.read(x.text, x.at)); }
  private read(text: string, at: number): string { const m = { role: "user", content: [{ type: "text", text }], timestamp: at }; this.tell({ type: "message_start", message: m }); this.o.sessionManager.add(m); this.tell({ type: "message_end", message: m }); return plain(text); }
  get thinkingLevel() { return this.o.model?.reasoning ? this.o.thinkingLevel : "off"; }
  constructor(o: Json) { this.o = o; Pretend.all.push(this); }
  subscribe(f: (e: Json) => void) { this.heard.add(f); return () => this.heard.delete(f); }
  tell(e: Json) { for (const f of this.heard) f(e); }
  /** What waits already is read together with it, as pi does. */
  async prompt(text: string) { this.over = new AbortController(); this.tell({ type: "agent_start" }); await (this.model ?? Pretend.model)(this, [this.read(text, now()), ...this.reads()].join("\n\n")); }
  model?: (s: Pretend, task: string) => Promise<void>;
  /** What its memory has of the messages it got, as its model sees them. */
  got(): string[] { return this.o.sessionManager.entries.flatMap((e: Json) => (e.message?.role === "user" ? [typeof e.message.content === "string" ? e.message.content : e.message.content[0].text] : [])); }
  async abort() { this.over.abort(); }
  dispose() { this.disposed = true; }
  says(text: string, more: Json = {}) { const m = { role: "assistant", content: [{ type: "text", text }], usage: usage(1000), stopReason: "stop", timestamp: now(), ...more }; this.tell({ type: "message_start", message: m }); this.o.sessionManager.add(m); this.tell({ type: "message_end", message: m }); }
  async calls(name: string, args: Json): Promise<Json> {
    const id = `h${this.o.sessionManager.entries.length}-${++this.n}`, m = { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }], usage: usage(500), stopReason: "toolUse", timestamp: now() };
    this.o.sessionManager.add(m);
    this.tell({ type: "message_end", message: m });
    this.tell({ type: "tool_execution_start", toolCallId: id, toolName: name, args });
    let r: Json;
    try { r = await this.o.customTools.find((t: Json) => t.name === name).execute(id, args, this.over.signal, () => {}); } catch (e) { r = { content: [{ type: "text", text: (e as Error).message }], isError: true }; }
    this.o.sessionManager.add({ role: "toolResult", toolCallId: id, toolName: name, content: r.content, ...(r.details ? { details: r.details } : {}), isError: r.isError === true });
    this.tell({ type: "tool_execution_end", toolCallId: id, toolName: name, isError: r.isError === true });
    return r;
  }
  /** As pi does it: the answer that is being written ends there, and what waits is still read. */
  async waits() { await new Promise<void>((r) => this.over.signal.addEventListener("abort", () => r(), { once: true })); this.reads(); this.says("half of it", { stopReason: "aborted" }); }
}

/** Codemode without its sandbox: the script runs here, with names of its own. What the real one keeps from it is tried in sandbox-checks.ts. */
export const codemode = {
  broken: false,
  async execute(_id: string, { code }: { code: string }, signal: AbortSignal, _update: undefined, ctx: Json) {
    if (codemode.broken) throw new Error("codemode now needs something else");
    const over = new AbortController(), text = (t: string) => ({ content: [{ type: "text", text: t }] });
    const tools = new Proxy({}, { get: (_, name: string) => async (a: Json) => {
      if (!ctx.tools.some((t: Json) => t.name === name)) throw new Error(`no tool ${name}`);
      const r = await ctx.executeTool(name, structuredClone(a), { signal: over.signal });
      if (r.isError) throw new Error(r.result.content[0].text);
      return r.result.structuredContent;
    } });
    const gone = new Promise<never>((_, no) => { const f = () => no(new Error("Script aborted")); if (signal.aborted) f(); else signal.addEventListener("abort", f, { once: true }); });
    // The two lines that stand before a body there are those of `Function` here too.
    const world = createContext({ tools });
    try { await Promise.race([gone, runInContext(`(async () => {${code}\n})()`, world, { filename: "<input>" })]); return text("Script completed"); } catch (e) { return text(`Script error:\n${(e as Error).message}`); } finally { over.abort(); }
  },
};
/** pi's line to write in: what is typed comes at the end, and Enter sends. */
class Input { value = ""; focused = false; onSubmit?: (s: string) => void; handleInput(d: string) { if (d === "confirm") this.onSubmit?.(this.value); else this.value += d; } render() { return [`> ${this.value}`]; } }
mock.module("@earendil-works/pi-tui", () => ({ Input, visibleWidth: (s: string) => Bun.stringWidth(s), wrapTextWithAnsi: (s: string) => [s], truncateToWidth: (s: string, n: number) => s.slice(0, n) }));
/** pi's lines below the editor. */
export class FooterComponent { render(_width: number) { return ["~/shop", "0%", "● RC ON"]; } }
mock.module("@earendil-works/pi-coding-agent", () => ({
  FooterComponent,
  CONFIG_DIR_NAME: ".pi", VERSION: "1.0.0-test", getAgentDir: () => process.env.PI_CODING_AGENT_DIR,
  createCodemodeExtension: () => (pi: Json) => { pi.on("session_start", () => {}); pi.registerTool({ name: "codemode", execute: codemode.execute }); },
  parseFrontmatter: (t: string) => { const [, head, body] = /^---\n([^]*?)\n---\n?([^]*)$/.exec(t) ?? [, "", t]; return { frontmatter: (head ? Bun.YAML.parse(head!) : {}) ?? {}, body }; },
  SettingsManager: { inMemory: (s: Json) => s },
  SessionManager: { inMemory: (_cwd: string, _o: unknown, entries?: Json[]) => new Memory(entries) },
  ModelRuntime: { create: async () => ({ own: true }) },
  DefaultResourceLoader: class { o: Json; constructor(o: Json) { this.o = o; } async reload() { /* nothing to read */ } },
  createAgentSession: async (o: Json) => ({ session: new Pretend(o) }),
  getShellConfig: (path?: string) => ({ shell: path ?? "/bin/bash", args: ["-c"] }),
  createBashToolDefinition: (cwd: string, o: Json = {}) => ({
    name: "bash", label: "bash", description: "Execute a bash command.", promptSnippet: "Execute bash commands",
    parameters: { type: "object", required: ["command"], properties: { command: { type: "string" }, timeout: { type: "number" } } },
    async execute(_id: string, a: Json, signal: AbortSignal | undefined, update?: (r: Json) => void) {
      if (!o.operations) return { content: [{ type: "text", text: "pi's own" }] };
      let out = "";
      try {
        const r = await o.operations.exec(`${o.commandPrefix ? `${o.commandPrefix}\n` : ""}${a.command}`, cwd, { signal, timeout: a.timeout, env: process.env, onData: (b: Buffer) => { out += b; update?.({ content: [{ type: "text", text: out }] }); } });
        if (r.exitCode === null) throw new Error("Command terminated without an exit code");
        return { content: [{ type: "text", text: `${out || "(no output)"}${r.exitCode ? `\n\nCommand exited with code ${r.exitCode}` : ""}` }], ...(r.exitCode ? { isError: true } : {}) };
      } catch (e) {
        const m = (e as Error).message;
        throw new Error(m === "aborted" ? `${out}\n\nCommand aborted` : m.startsWith("timeout:") ? `${out}\n\nCommand timed out after ${m.slice(8)} seconds` : m);
      }
    },
  }),
}));
