// The model side: our nodes as one OpenAI-compatible provider for pi (pi-ai + pi-agent-core), with
// the web tools when the model takes tools. Effort levels come from the nodes' /v1/models. Which node
// writes a reply is decided below pi, in nodes/pool.ts.

import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import {
  createModels,
  createProvider,
  type AssistantMessage,
  type ImageContent,
  type Message,
  type Model,
  type MutableModels,
  type TextContent,
  type ToolCall,
  type ToolResultMessage,
  type Usage,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { CLOCK_PROMPT } from "./accounts/clock.ts";
import { ARTIFACTS_PROMPT } from "./artifacts/prompt.ts";
import { ASK_PROMPT } from "./ask/prompt.ts";
import { AFTER_QUESTION, ASK_TOOL } from "./ask/tools.ts";
import type { Question } from "./chat-search/approvals.ts";
import { CHATS_PROMPT } from "./chat-search/prompt.ts";
import { SEARCH_TOOL } from "./chat-search/tools.ts";
import { FILES_PROMPT } from "./files/prompt.ts";
import { cleanTitle as fileTitle } from "./files/tools.ts";
import type { NodePool, Reply } from "./nodes/pool.ts";
import { pictureRef, type Pictures } from "./nodes/threads.ts";
import type { Caller } from "./node-queue.ts";
import { PHOTOS_PROMPT } from "./photos/prompt.ts";
import { purposesPrompt, STYLE_PROMPT } from "./purposes.ts";
import { PLACE_TOOL } from "./places/tool.ts";
import { PYTHON_TOOL } from "./python/tool.ts";
import type { GenerateResult, GenerateSink } from "./runs.ts";
import { readNodeChunk, type NodeFinal } from "./stats.ts";
import { type Picture, type StepView, type StoredSteps, type ToolStage } from "./steps.ts";
import { KNOWLEDGE, TOOL_HELP, toolsPrompt, topicsFor } from "./tool-docs/index.ts";
import { ToolBudget } from "./tool-budget.ts";
import { TOOLS_PROMPT } from "./web/tools.ts";
import { widgetsPrompt } from "./widgets.ts";

/** The node's effort vocabulary (docs/node-api.md §5), in order. */
export const NODE_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;
export type NodeLevel = (typeof NODE_LEVELS)[number];
type PiLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

const LABELS: Record<NodeLevel, string> = {
  none: "Instant", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Max",
};

export interface NodeModelInfo {
  id: string;
  status?: string;
  max_context: number;
  slots?: number;
  capabilities?: { thinking?: boolean; tools?: boolean; images?: boolean };
  thinking?: { levels?: string[]; default?: string; can_disable?: boolean };
  defaults?: { max_tokens?: number; reasoning_effort?: string };
}

export interface EffortInfo {
  levels: Array<{ id: NodeLevel; label: string }>;
  default: NodeLevel;
}

/** Effort stops for the UI: the node's levels in order; default Low when offered. */
export function effortInfo(info: NodeModelInfo | null): EffortInfo {
  const offered = new Set(info?.thinking?.levels ?? []);
  const levels = NODE_LEVELS.filter((l) => offered.has(l)).map((id) => ({ id, label: LABELS[id] }));
  if (levels.length === 0) return { levels: [], default: "none" };
  const ids = levels.map((l) => l.id);
  const nodeDefault = info?.thinking?.default as NodeLevel | undefined;
  const def = ids.includes("low") ? "low" : nodeDefault && ids.includes(nodeDefault) ? nodeDefault : ids[0]!;
  return { levels, default: def };
}

export function toPiLevel(level: NodeLevel): PiLevel {
  return level === "none" ? "off" : level;
}

/** `maxOutput`: the most tokens one turn may write (config max_output_tokens); else the node's own default. */
export function buildModel(info: NodeModelInfo, nodeUrl: string, maxOutput?: number): Model<"openai-completions"> {
  const lv = new Set(info.thinking?.levels ?? []);
  const map = (l: NodeLevel) => (lv.has(l) ? l : null);
  return {
    id: info.id,
    name: info.id,
    api: "openai-completions",
    provider: "node",
    baseUrl: `${nodeUrl}/v1`,
    reasoning: info.capabilities?.thinking ?? lv.size > 0,
    // Always "image": otherwise pi swaps images for "(image omitted…)". The node decides.
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: info.max_context,
    maxTokens: Math.min(maxOutput ?? info.defaults?.max_tokens ?? 16384, info.max_context),
    thinkingLevelMap: {
      off: map("none"), minimal: map("minimal"), low: map("low"), medium: map("medium"),
      high: map("high"), xhigh: map("xhigh"), max: null,
    },
    compat: {
      thinkingFormat: "openai",
      supportsReasoningEffort: true,
      supportsDeveloperRole: false,
      supportsStore: false,
      supportsUsageInStreaming: true,
      maxTokensField: "max_completion_tokens",
      promptCacheKeyMode: "disabled",
      sendSessionAffinityHeaders: false,
      supportsStrictMode: false,
    },
  };
}

const ZERO_USAGE: Usage = {
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export interface HistoryItem {
  role: "user" | "assistant";
  text: string;
  /** What the app tells the model in front of it (accounts/clock.ts). */
  before?: string;
  /** `data`: base64, or what stands for it until it's sent (`pictureRef`). */
  images?: Array<{ data: string; mimeType: string }>;
  /** A reply that used tools: its model turns, calls and results. */
  steps?: StoredSteps | null;
  timestamp: number;
}

/**
 * Our stored path → pi messages. Old thinking is not sent back; empty replies keep the turn order.
 * A reply that used tools becomes its turns again: assistant (text + tool calls), the tool results,
 * …, and the last turn's text. A call without a stored result (the reply was stopped) gets an error
 * result, and a reply that ended on tool calls gets "(no reply)" after them, so the node always sees
 * a complete exchange.
 */
export function toPiMessages(items: HistoryItem[], model: Model<"openai-completions">): Message[] {
  const out: Message[] = [];
  const assistant = (content: AssistantMessage["content"], timestamp: number, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage => ({
    role: "assistant", content, api: "openai-completions", provider: "node", model: model.id, usage: ZERO_USAGE, stopReason, timestamp,
  });
  for (const m of items) {
    if (m.role === "user") {
      const images: ImageContent[] = (m.images ?? []).map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
      const text: TextContent = { type: "text", text: (m.before ?? "") + m.text };
      out.push({ role: "user", content: images.length ? [text, ...images] : text.text, timestamp: m.timestamp });
      continue;
    }
    const turns = m.steps?.turns.filter((t) => t.calls.length > 0 || t.text) ?? [];
    if (!turns.some((t) => t.calls.length > 0)) {
      out.push(assistant([{ type: "text", text: m.text || "(no reply)" }], m.timestamp));
      continue;
    }
    for (const t of turns) {
      if (t.calls.length === 0) {
        out.push(assistant([{ type: "text", text: t.text || "(no reply)" }], m.timestamp));
        continue;
      }
      const calls: ToolCall[] = t.calls.map((c) => ({ type: "toolCall", id: c.id, name: c.name, arguments: c.args as ToolCall["arguments"] }));
      out.push(assistant([...(t.text ? [{ type: "text" as const, text: t.text }] : []), ...calls], m.timestamp, "toolUse"));
      for (const c of t.calls) {
        const r = t.results.find((x) => x.id === c.id);
        const result: ToolResultMessage = {
          role: "toolResult", toolCallId: c.id, toolName: c.name, isError: r ? r.isError : true, timestamp: m.timestamp,
          content: [{ type: "text", text: r ? r.content : "Not run: the reply was stopped." }, ...(r?.pictures ?? []).map((p) => ({ type: "image", data: pictureRef(p.id), mimeType: p.mime }))],
        } as ToolResultMessage;
        out.push(result);
      }
    }
    // (After a question to the person their answer comes next, and nothing was left out.)
    const end = turns[turns.length - 1]!;
    if (end.calls.length > 0 && !end.results.some((r) => r.view?.kind === "ask")) out.push(assistant([{ type: "text", text: "(no reply)" }], m.timestamp));
  }
  return out;
}

/** With tools: the reader hears something at once, not after a minute of steps. Last in the prompt, where it's followed best. */
const firstPrompt = (help: boolean) => `# Answer first, then work
When a reply takes tools or long thinking, first write the user one short sentence on what you're going to do, such as "I'll get the current scores for both.": after a moment's thought, before the first tool call. Then think and work as long as it takes. Do it once, not before each step. ${help ? `Opening one of your own pages (${TOOL_HELP}) needs no such sentence. ` : ""}When you can simply answer, just answer.`;

/** `web`, `widgets`, `files`, `maps` (in widgets): which of them this request can use. `names`: all its tools. */
export function systemPrompt(web = false, widgets = false, files = false, names: readonly string[] = [], maps = false): string {
  const base = `You are a helpful assistant. ${STYLE_PROMPT}\n\n${CLOCK_PROMPT}`;
  const purposes = purposesPrompt({ web, widgets, files, python: names.includes(PYTHON_TOOL), ask: names.includes(ASK_TOOL), guides: names.includes(TOOL_HELP) });
  const have = names.includes(TOOL_HELP) ? [toolsPrompt(topicsFor([...names, ...(widgets ? ["widgets"] : [])]), names.includes(KNOWLEDGE))] : [];
  return [base, purposes, ...have, ...(widgets ? [widgetsPrompt(files, maps, names.includes(PLACE_TOOL))] : []), ...(files ? [FILES_PROMPT] : []), ...(names.includes("publish_artifact") ? [ARTIFACTS_PROMPT] : []), ...(web ? [TOOLS_PROMPT, PHOTOS_PROMPT] : []), ...(names.includes(SEARCH_TOOL) ? [CHATS_PROMPT] : []), ...(names.includes(ASK_TOOL) ? [ASK_PROMPT] : []), ...(web || files ? [firstPrompt(names.includes(TOOL_HELP))] : [])].join("\n\n");
}

/** Whether a chunk of the node's stream brings something written: the node sends one for each token. */
function hasToken(chunk: unknown): boolean {
  const d = (chunk as { choices?: Array<{ delta?: Record<string, unknown> }> } | null)?.choices?.[0]?.delta;
  return !!d && !!(d.content || d.reasoning_content || d.tool_calls);
}

/** Stands for whichever node writes: the pool puts its address and key in. */
const SOME_NODE = "http://node.invalid";

export class NodeClient {
  private made: { info: NodeModelInfo; model: Model<"openai-completions"> } | null = null;
  readonly models: MutableModels = createModels({ identity: { attribution: null } });

  constructor(private readonly pool: NodePool, private readonly maxOutput?: number) {}

  /** What the model replies use can do. */
  private get info(): NodeModelInfo | null {
    return this.pool.current();
  }

  /** The nodes' state is known (from the last minute, unless `force`). Throws when no node can write now. */
  async refresh(force = false): Promise<void> {
    await this.pool.look(force ? 0 : 60_000);
    const info = this.info;
    if (!info || !this.pool.canUse(info.id)) throw new Error(this.pool.why(info?.id ?? null));
  }

  /** The model for a request. When there is none, that is a request that failed. */
  private modelFor(c: Caller): Model<"openai-completions"> {
    try {
      return this.current();
    } catch (err) {
      this.pool.unsent(c);
      throw err;
    }
  }

  /** The model for pi, as the nodes offer it now. */
  private current(): Model<"openai-completions"> {
    const info = this.info;
    if (!info) throw new Error(this.pool.why(null));
    if (this.made && JSON.stringify(this.made.info) === JSON.stringify(info)) return this.made.model;
    const model = buildModel(info, SOME_NODE, this.maxOutput);
    this.models.setProvider(createProvider({
      id: "node",
      name: "node",
      baseUrl: `${SOME_NODE}/v1`,
      auth: { apiKey: { name: "node key", resolve: async () => ({ auth: { apiKey: "set-by-the-pool" }, source: "config" }) } },
      models: [model],
      api: openAICompletionsApi(),
    }));
    this.made = { info, model };
    return model;
  }

  /** `none`: no node was added yet. */
  status(): { model: string | null; maxContext: number | null; images: boolean; tools: boolean; effort: EffortInfo; reachable: boolean; none: boolean } {
    const info = this.info;
    return {
      model: info?.id ?? null,
      maxContext: info?.max_context ?? null,
      images: info?.capabilities?.images ?? false,
      tools: info?.capabilities?.tools === true,
      effort: effortInfo(info),
      reachable: info !== null && this.pool.canUse(info.id),
      none: this.pool.empty,
    };
  }

  /** The effort to send: the requested level when the node offers it, else the default. */
  pickEffort(requested: unknown): NodeLevel {
    const e = effortInfo(this.info);
    const ids = e.levels.map((l) => l.id) as string[];
    return typeof requested === "string" && ids.includes(requested) ? (requested as NodeLevel) : e.default;
  }

  /** Write one reply for the given history (ending with a user message). Tools are used only when
   * given and the node's model takes them. */
  async generate(opts: {
    history: HistoryItem[];
    effort: NodeLevel;
    sessionId: string;
    /** What nodes know the chat by. */
    keep?: string;
    /** Whose reply it is: people take turns at the node, however many chats they have. */
    person?: string;
    /** When the message reached the server (performance.now()): the time to the first token counts from there. */
    since?: number;
    signal: AbortSignal;
    sink: GenerateSink;
    /** Reads the history's images, when a node needs them. */
    pictures?: Pictures;
    tools?: AgentTool[];
    /** Teach the model to answer with widgets. */
    widgets?: boolean;
    /** Maps too: this server has the files for them. */
    maps?: boolean;
  }): Promise<GenerateResult> {
    // Just after the start, or while nothing is known yet: what do the nodes say?
    const caller: Caller = { chat: opts.sessionId, keep: opts.keep, person: opts.person, category: "chat", since: opts.since ?? performance.now(), onWait: opts.sink.waiting, onRound: opts.sink.round, pictures: opts.pictures };
    if (!this.info) await this.pool.look();
    const model = this.modelFor(caller);
    const tools = opts.tools?.length && this.info?.capabilities?.tools === true ? opts.tools : [];
    // pi keeps usage but not the node's `timings` (or the applied effort): read them from the raw
    // chunks, which pi hands to this hook before it parses each one. One report per model turn.
    let node: NodeFinal | null = null;
    const nodeTurns: Array<NodeFinal | null> = [];
    const budget = new ToolBudget(model.contextWindow);
    /** It asked the person something: the reply is over, and their answer is the next message. */
    let asked = false;
    let cutOff = 0;
    const reply: Reply = this.pool.open(caller);
    const has = (name: string) => tools.some((t) => t.name === name);
    const agent = new Agent({
      initialState: {
        systemPrompt: systemPrompt(has("web_search"), opts.widgets === true, has("write"), tools.map((t) => t.name), opts.maps === true),
        model,
        thinkingLevel: toPiLevel(opts.effort),
        tools,
        messages: toPiMessages(opts.history, model),
      },
      streamFn: (m, ctx, o) => this.models.streamSimple(m, ctx, { ...o, fetch: reply.fetch }),
      sessionId: opts.sessionId,
      identity: { attribution: null },
      toolExecution: "sequential",
      onProviderStreamEvent: (chunk) => {
        node = readNodeChunk(node, chunk);
        if (hasToken(chunk)) opts.sink.token();
        const prompt = (chunk as { prompt?: { tokens?: unknown; new_tokens?: unknown } } | null)?.prompt;
        if (typeof prompt?.tokens === "number") opts.sink.prompt(prompt.tokens, typeof prompt.new_tokens === "number" ? prompt.new_tokens : null);
      },
      beforeToolCall: async () => {
        if (asked) return { block: true, reason: AFTER_QUESTION };
        const no = budget.refuse();
        return no ? { block: true, reason: no } : undefined;
      },
      finishTurn: ({ message }) => {
        // A call cut off by the length limit isn't run, and the model may write it all again: once, not for ever.
        cutOff = message.stopReason === "length" ? cutOff + 1 : 0;
        const u = message.usage, over = budget.turn(u.input + u.cacheRead + u.output);
        return over || cutOff >= 2 || asked ? { action: "end" } : undefined;
      },
    });
    let final: AssistantMessage | null = null;
    /** The call of Python that is being written. */
    let begun = "";
    agent.subscribe((ev) => {
      if (ev.type === "message_start" && ev.message.role === "assistant") {
        node = null;
        opts.sink.turnStart();
      } else if (ev.type === "message_update") {
        const a = ev.assistantMessageEvent;
        if (a.type === "thinking_delta") opts.sink.thinking(a.delta);
        else if (a.type === "text_delta") opts.sink.text(a.delta);
        else if (a.type === "toolcall_start" || a.type === "toolcall_delta" || a.type === "toolcall_end") {
          const c = a.partial.content[a.contentIndex];
          // Code can take a while to write. It's shown as it grows.
          if (c?.type === "toolCall" && c.id && c.name === PYTHON_TOOL) {
            if (begun !== c.id) opts.sink.toolStage?.((begun = c.id), "writing", c.name);
            const code = (c.arguments as Record<string, unknown> | undefined)?.code;
            if (typeof code === "string") opts.sink.toolCode?.(c.id, code);
          }
          if (c?.type === "toolCall" && c.id && (c.name === "write" || c.name === "edit")) {
            const args = (c.arguments ?? {}) as Record<string, unknown>;
            // The arguments so far: the last one may be half written, and half a name isn't one.
            const whole = (k: string) => a.type === "toolcall_end" || Object.keys(args).at(-1) !== k;
            opts.sink.fileDraft({ id: c.id, name: c.name, path: whole("path") && typeof args.path === "string" ? args.path.slice(0, 200) : "", title: whole("title") ? (fileTitle(args.title) ?? undefined) : undefined, text: typeof args.content === "string" ? args.content : "", edits: args.edits, whole: a.type === "toolcall_end" });
          }
        }
      } else if (ev.type === "message_end" && ev.message.role === "assistant") {
        final = ev.message as AssistantMessage;
        nodeTurns.push(node);
        const calls = final.content.filter((c): c is ToolCall => c.type === "toolCall");
        opts.sink.turnEnd(calls.map((c) => ({ id: c.id, name: c.name, args: (c.arguments ?? {}) as Record<string, unknown> })));
      } else if (ev.type === "tool_execution_start") {
        opts.sink.toolStart(ev.toolCallId);
      } else if (ev.type === "tool_execution_update") {
        const { stage, ask, output } = (ev.partialResult as { details?: { stage?: ToolStage; ask?: Question; output?: string } } | undefined)?.details ?? {};
        if (stage === "asking") reply.rest();
        if (stage) opts.sink.toolStage?.(ev.toolCallId, stage, ev.toolName, ask);
        if (output !== undefined) opts.sink.toolOutput?.(ev.toolCallId, output);
      } else if (ev.type === "tool_execution_end") {
        const r = ev.result as { content?: Array<{ type: string; text?: string }>; details?: { view?: StepView; pictures?: Picture[]; stored?: string; ends?: true } } | undefined;
        if (r?.details?.ends) asked = true;
        const content = (r?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
        budget.result(content.length);
        opts.sink.toolEnd({
          id: ev.toolCallId, name: ev.toolName, isError: ev.isError, content: r?.details?.stored ?? content,
          view: r?.details?.view ?? null, ...(r?.details?.pictures ? { pictures: r.details.pictures } : {}), ms: typeof ev.durationMs === "number" ? Math.round(ev.durationMs) : null,
        });
      }
    });
    const onAbort = () => agent.abort();
    if (opts.signal.aborted) return { status: "stopped" };
    opts.signal.addEventListener("abort", onAbort, { once: true });
    try {
      await agent.continue();
      await agent.waitForIdle();
    } finally {
      opts.signal.removeEventListener("abort", onAbort);
      reply.end();
    }
    const msg = final as AssistantMessage | null;
    if (!msg) return opts.signal.aborted ? { status: "stopped" } : { status: "error", error: reply.refused ?? agent.state.errorMessage ?? "no reply" };
    const usage = { input: msg.usage.input, output: msg.usage.output, cacheRead: msg.usage.cacheRead, stopReason: msg.stopReason, durationMs: msg.durationMs ?? null };
    if (msg.stopReason === "aborted" || opts.signal.aborted) return { status: "stopped", usage, nodeTurns };
    if (msg.stopReason === "error") return { status: "error", error: reply.refused ?? msg.errorMessage ?? "the node reported an error", usage, nodeTurns };
    return { status: "done", usage, nodeTurns };
  }

  /** A short chat title from the first exchange. Thinking off where the model allows it. */
  async title(user: string, assistant: string, whose: { chat: string; person?: string; keep?: string }, signal: AbortSignal): Promise<string | null> {
    // A minute to write it; the time it waits for its turn is extra.
    const late = new AbortController();
    const limit = (ms: number) => setTimeout(() => late.abort(), ms);
    let timer = limit(60_000);
    const onWait = (waiting: boolean) => {
      clearTimeout(timer);
      timer = limit(waiting ? 15 * 60_000 : 60_000);
    };
    const caller: Caller = { ...whose, category: "title", short: true, onWait };
    const model = this.modelFor(caller);
    const reply = this.pool.open(caller);
    const prompt = [
      "Write a short title (2 to 6 words) for a conversation that starts like this.",
      "Reply with one line and nothing else, without quotes or punctuation at the end: <title>the title</title>",
      "",
      `User: ${user.slice(0, 1500)}`,
      "",
      `Assistant: ${assistant.slice(0, 1500)}`,
    ].join("\n");
    const msg = await this.models.completeSimple(model, {
      systemPrompt: "You write short, specific chat titles.",
      messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
    }, { maxTokens: 256, signal: AbortSignal.any([signal, late.signal]), fetch: reply.fetch })
      .finally(() => {
        clearTimeout(timer);
        reply.end();
      });
    if (msg.stopReason === "error" || msg.stopReason === "aborted") return null;
    const text = msg.content.filter((c): c is TextContent => c.type === "text").map((c) => c.text).join("");
    return titleIn(text);
  }
}

/** The title in what the model wrote. Without thinking it sometimes thinks aloud first ("I need to write a short title…"), above all when
 * there is little to go by: that is never the title. Null: there is none, and the next reply gets a new try. */
export function titleIn(raw: string): string | null {
  const text = raw.slice(0, 5000), open = text.lastIndexOf("<title>");
  if (open >= 0) return cleanTitle(text.slice(open + 7).split("</title>", 1)[0]!);
  const t = cleanTitle(text);
  // Without the mark: only if it's one short line.
  return t && !text.trim().includes("\n") && t.length <= 60 && t.split(/\s+/).length <= 10 ? t : null;
}

export function cleanTitle(raw: string): string | null {
  // (Cut first: the patterns below take the square of a long run of such characters.)
  const line = (raw.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "").slice(0, 500);
  const t = line
    .replace(/^(title\s*:\s*)/i, "")
    .replace(/^[#*_`"'“”‘’\s]+|[*_`"'“”‘’\s]+$/g, "")
    .replace(/[.。]+$/, "")
    .trim()
    .slice(0, 80);
  return t.length > 0 ? t : null;
}
