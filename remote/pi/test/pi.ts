// What the package needs of pi, as far as the tests go: bash that runs commands in the way it's given, and sessions for helpers whose
// model is a function of the test. The real pi is tried in containers.

import { mock } from "bun:test";

export type Json = Record<string, any>;
let last = 0;
/** Never the same twice, as in life. */
const now = () => (last = Math.max(last + 1, Date.now()));
export class Memory {
  entries: Json[] = [];
  getEntries() { return [...this.entries]; }
  add(message: Json) { this.entries.push({ type: "message", id: `e${this.entries.length + 1}`, timestamp: new Date().toISOString(), message: { timestamp: now(), ...message } }); }
}
export const usage = (n: number) => ({ input: n - 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: n, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 } });
/** A helper's session: `model` says what its model does with a task. */
export class Pretend {
  static all: Pretend[] = [];
  static model: (s: Pretend, task: string) => Promise<void> = async (s, t) => s.says(`did: ${t}`);
  o: Json; heard = new Set<(e: Json) => void>(); over = new AbortController(); disposed = false; n = 0;
  constructor(o: Json) { this.o = o; Pretend.all.push(this); }
  subscribe(f: (e: Json) => void) { this.heard.add(f); return () => this.heard.delete(f); }
  tell(e: Json) { for (const f of this.heard) f(e); }
  async prompt(text: string) { this.o.sessionManager.add({ role: "user", content: [{ type: "text", text }] }); await Pretend.model(this, text); }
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
    this.o.sessionManager.add({ role: "toolResult", toolCallId: id, toolName: name, content: r.content, isError: r.isError === true });
    this.tell({ type: "tool_execution_end", toolCallId: id, toolName: name, isError: r.isError === true });
    return r;
  }
  /** As pi does it: the answer that is being written ends there. */
  async waits() { await new Promise<void>((r) => this.over.signal.addEventListener("abort", () => r(), { once: true })); this.says("half of it", { stopReason: "aborted" }); }
}

mock.module("@earendil-works/pi-tui", () => ({ visibleWidth: (s: string) => s.length, wrapTextWithAnsi: (s: string) => [s], truncateToWidth: (s: string, n: number) => s.slice(0, n) }));
mock.module("@earendil-works/pi-coding-agent", () => ({
  CONFIG_DIR_NAME: ".pi",
  parseFrontmatter: (t: string) => { const [, head, body] = /^---\n([^]*?)\n---\n?([^]*)$/.exec(t) ?? [, "", t]; return { frontmatter: (head ? Bun.YAML.parse(head!) : {}) ?? {}, body }; },
  SettingsManager: { inMemory: (s: Json) => s },
  SessionManager: { inMemory: () => new Memory() },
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
