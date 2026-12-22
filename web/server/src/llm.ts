// The model side: our node as an OpenAI-compatible provider for pi (pi-ai + pi-agent-core), with
// the web tools when the node's model takes tools. Effort levels come from the node's /v1/models.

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
import { FILES_PROMPT } from "./files/prompt.ts";
import { cleanTitle as fileTitle } from "./files/tools.ts";
import { NodeQueue } from "./node-queue.ts";
import { PHOTOS_PROMPT } from "./photos/prompt.ts";
import type { Count, Use } from "./usage/ledger.ts";
import type { GenerateResult, GenerateSink } from "./runs.ts";
import { readNodeChunk, type NodeFinal } from "./stats.ts";
import { TOOL_LIMIT_TEXT, type StepView, type StoredSteps } from "./steps.ts";
import { TOOLS_PROMPT } from "./web/tools.ts";
import { widgetsPrompt } from "./widgets.ts";

/** The node can't be reached at all: it's off, or the way to it is. The UI shows it as it is. */
export const NODE_OFFLINE = "The model is offline right now. Your message is saved; use Retry when it's back.";

/** Tool calls allowed in one reply; later calls get an error result asking for the answer. */
export const MAX_TOOL_CALLS = 24;
/** Model turns in one reply, as a backstop. */
export const MAX_MODEL_TURNS = 20;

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
      const text: TextContent = { type: "text", text: m.text };
      out.push({ role: "user", content: images.length ? [text, ...images] : m.text, timestamp: m.timestamp });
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
          content: [{ type: "text", text: r ? r.content : "Not run: the reply was stopped." }],
        } as ToolResultMessage;
        out.push(result);
      }
    }
    if (turns[turns.length - 1]!.calls.length > 0) out.push(assistant([{ type: "text", text: "(no reply)" }], m.timestamp));
  }
  return out;
}

/** How answers are written (kept short: it is part of every request). */
const STYLE_PROMPT =
  "Talk like a knowledgeable friend: plain words, contractions, no report. Give the answer first, in a sentence or two, then only what helps with this question, and stop. " +
  "Match the length to the question: a casual one-line question gets a short reply. " +
  "Prefer short paragraphs; use a list for steps or several options, and a small table only when several things are compared on several points. " +
  "Use headings only for long answers with separate parts, never for one or two sections. " +
  "When asked to compare or choose, say what you would pick and why. No introductions, summaries or conclusions that repeat the answer.";

/** `web`, `widgets`, `files`: which of them this request can use. */
export function systemPrompt(now = new Date(), web = false, widgets = false, files = false): string {
  const base = `You are a helpful assistant. ${STYLE_PROMPT} Current date: ${now.toISOString().slice(0, 10)}.`;
  return [base, ...(widgets ? [widgetsPrompt(files)] : []), ...(files ? [FILES_PROMPT] : []), ...(web ? [TOOLS_PROMPT, PHOTOS_PROMPT] : [])].join("\n\n");
}

/** Whether a chunk of the node's stream brings something written: the node sends one for each token. */
function hasToken(chunk: unknown): boolean {
  const d = (chunk as { choices?: Array<{ delta?: Record<string, unknown> }> } | null)?.choices?.[0]?.delta;
  return !!d && !!(d.content || d.reasoning_content || d.tool_calls);
}

export class NodeClient {
  private info: NodeModelInfo | null = null;
  private model: Model<"openai-completions"> | null = null;
  private listed: NodeModelInfo[] = [];
  private fetchedAt = 0;
  private pending: Promise<void> | null = null;
  readonly models: MutableModels = createModels({ identity: { attribution: null } });
  /** Every model request to the node goes through here: use its `caller(…)` as the request's fetch. */
  readonly queue: NodeQueue;

  constructor(
    private readonly url: string,
    private readonly key: string,
    private readonly modelId?: string,
    private readonly maxOutput?: number,
    private readonly opt: {
      /** Tokens a reply writes before others get a turn. */
      slice?: number | (() => number);
      /** Counts what each request uses. */
      count?: (use: Use) => (c: Count) => void;
      /** The node has listed its models. */
      onModels?: (list: NodeModelInfo[]) => void;
    } = {},
  ) {
    this.queue = new NodeQueue(opt.slice ?? 2048, { count: opt.count });
  }

  /** Read /v1/models (cached for a minute). Throws when the node can't be reached. */
  async refresh(force = false): Promise<void> {
    if (!force && this.info && Date.now() - this.fetchedAt < 60_000) return;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      try {
        const res = await fetch(`${this.url}/v1/models`, {
          headers: { Authorization: `Bearer ${this.key}` },
          signal: AbortSignal.timeout(5000),
        }).catch((err) => {
          throw new Error(NODE_OFFLINE, { cause: err });
        });
        if (!res.ok) throw new Error(`node /v1/models answered ${res.status}`);
        const body = (await res.json()) as { data?: NodeModelInfo[] };
        const list = body.data ?? [];
        const pick = (this.modelId ? list.find((m) => m.id === this.modelId) : undefined)
          ?? list.find((m) => m.status === "ready") ?? list[0];
        if (!pick) throw new Error("the node lists no models");
        this.listed = list;
        this.opt.onModels?.(list);
        this.info = pick;
        this.model = buildModel(pick, this.url, this.maxOutput);
        this.fetchedAt = Date.now();
        this.queue.turns.setSlots(pick.slots && pick.slots > 0 ? pick.slots : Infinity);
        const key = this.key;
        this.models.setProvider(createProvider({
          id: "node",
          name: "node",
          baseUrl: `${this.url}/v1`,
          auth: { apiKey: { name: "node key", resolve: async () => ({ auth: { apiKey: key }, source: "config" }) } },
          models: [this.model],
          api: openAICompletionsApi(),
        }));
      } finally {
        this.pending = null;
      }
    })();
    return this.pending;
  }

  /** All models the node listed when it was last asked. */
  offered(): readonly NodeModelInfo[] {
    return this.listed;
  }

  /** Whether the node's model takes tools. */
  takesTools(): boolean {
    return this.info?.capabilities?.tools === true;
  }

  status(): { model: string | null; maxContext: number | null; images: boolean; tools: boolean; effort: EffortInfo; reachable: boolean } {
    return {
      model: this.info?.id ?? null,
      maxContext: this.info?.max_context ?? null,
      images: this.info?.capabilities?.images ?? false,
      tools: this.takesTools(),
      effort: effortInfo(this.info),
      reachable: this.info !== null && Date.now() - this.fetchedAt < 5 * 60_000,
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
    /** Whose reply it is: people take turns at the node, however many chats they have. */
    person?: string;
    signal: AbortSignal;
    sink: GenerateSink;
    tools?: AgentTool[];
    /** Teach the model to answer with widgets. */
    widgets?: boolean;
  }): Promise<GenerateResult> {
    // Asked anew: a node that was switched off a moment ago would leave the reply waiting for many minutes, because nothing
    // refuses the connection. This gives up after 5 s.
    await this.refresh(Date.now() - this.fetchedAt > 2000);
    let unreachable = false;
    const model = this.model!;
    const tools = opts.tools?.length && this.takesTools() ? opts.tools : [];
    // pi keeps usage but not the node's `timings` (or the applied effort): read them from the raw
    // chunks, which pi hands to this hook before it parses each one. One report per model turn.
    let node: NodeFinal | null = null;
    const nodeTurns: Array<NodeFinal | null> = [];
    let toolCalls = 0;
    let turns = 0;
    let cutOff = 0;
    const fetch = this.queue.caller({ chat: opts.sessionId, person: opts.person, category: "chat", onWait: opts.sink.waiting, onReached: (ok) => (unreachable = !ok) });
    const has = (name: string) => tools.some((t) => t.name === name);
    const agent = new Agent({
      initialState: {
        systemPrompt: systemPrompt(new Date(), has("web_search"), opts.widgets === true, has("write")),
        model,
        thinkingLevel: toPiLevel(opts.effort),
        tools,
        messages: toPiMessages(opts.history, model),
      },
      streamFn: (m, ctx, o) => this.models.streamSimple(m, ctx, { ...o, fetch }),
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
        toolCalls++;
        if (toolCalls > MAX_TOOL_CALLS) {
          return { block: true, reason: `${TOOL_LIMIT_TEXT} (${MAX_TOOL_CALLS} calls in one reply). Answer now with what you have.` };
        }
        return undefined;
      },
      finishTurn: ({ message }) => {
        // A call cut off by the length limit isn't run, and the model may write it all again: once, not for ever.
        if (message.stopReason === "length") cutOff++;
        return ++turns >= MAX_MODEL_TURNS || cutOff >= 2 ? { action: "end" } : undefined;
      },
    });
    let final: AssistantMessage | null = null;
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
          if (c?.type === "toolCall" && c.id && (c.name === "write" || c.name === "edit")) {
            const args = (c.arguments ?? {}) as Record<string, unknown>;
            // The arguments so far: the last one may be half written, and half a name isn't one.
            const whole = (k: string) => a.type === "toolcall_end" || Object.keys(args).at(-1) !== k;
            opts.sink.fileDraft({ id: c.id, name: c.name, path: whole("path") && typeof args.path === "string" ? args.path.slice(0, 200) : "", title: whole("title") ? (fileTitle(args.title) ?? undefined) : undefined, text: typeof args.content === "string" ? args.content : "" });
          }
        }
      } else if (ev.type === "message_end" && ev.message.role === "assistant") {
        final = ev.message as AssistantMessage;
        nodeTurns.push(node);
        const calls = final.content.filter((c): c is ToolCall => c.type === "toolCall");
        opts.sink.turnEnd(calls.map((c) => ({ id: c.id, name: c.name, args: (c.arguments ?? {}) as Record<string, unknown> })));
      } else if (ev.type === "tool_execution_start") {
        opts.sink.toolStart(ev.toolCallId);
      } else if (ev.type === "tool_execution_end") {
        const r = ev.result as { content?: Array<{ type: string; text?: string }>; details?: { view?: StepView } } | undefined;
        const content = (r?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
        opts.sink.toolEnd({
          id: ev.toolCallId, name: ev.toolName, isError: ev.isError, content,
          view: r?.details?.view ?? null, ms: typeof ev.durationMs === "number" ? Math.round(ev.durationMs) : null,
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
    }
    const msg = final as AssistantMessage | null;
    if (!msg) return opts.signal.aborted ? { status: "stopped" } : { status: "error", error: unreachable ? NODE_OFFLINE : (agent.state.errorMessage ?? "no reply") };
    const usage = { input: msg.usage.input, output: msg.usage.output, cacheRead: msg.usage.cacheRead, stopReason: msg.stopReason, durationMs: msg.durationMs ?? null };
    if (msg.stopReason === "aborted" || opts.signal.aborted) return { status: "stopped", usage, nodeTurns };
    if (msg.stopReason === "error") return { status: "error", error: unreachable ? NODE_OFFLINE : (msg.errorMessage ?? "the node reported an error"), usage, nodeTurns };
    return { status: "done", usage, nodeTurns };
  }

  /** A short chat title from the first exchange. Thinking off where the model allows it. */
  async title(user: string, assistant: string, whose: { chat: string; person?: string }, signal: AbortSignal): Promise<string | null> {
    await this.refresh();
    // A minute to write it; the time it waits for its turn is extra.
    const late = new AbortController();
    const limit = (ms: number) => setTimeout(() => late.abort(), ms);
    let timer = limit(60_000);
    const onWait = (waiting: boolean) => {
      clearTimeout(timer);
      timer = limit(waiting ? 15 * 60_000 : 60_000);
    };
    const model = this.model!;
    const prompt = [
      "Write a short title (2 to 6 words) for a conversation that starts like this.",
      "Reply with the title only: no quotes, no punctuation at the end.",
      "",
      `User: ${user.slice(0, 1500)}`,
      "",
      `Assistant: ${assistant.slice(0, 1500)}`,
    ].join("\n");
    const msg = await this.models.completeSimple(model, {
      systemPrompt: "You write short, specific chat titles.",
      messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
    }, { maxTokens: 256, signal: AbortSignal.any([signal, late.signal]), fetch: this.queue.caller({ ...whose, category: "title", short: true, onWait }) })
      .finally(() => clearTimeout(timer));
    if (msg.stopReason === "error" || msg.stopReason === "aborted") return null;
    const text = msg.content.filter((c): c is TextContent => c.type === "text").map((c) => c.text).join("");
    return cleanTitle(text);
  }
}

export function cleanTitle(raw: string): string | null {
  const line = raw.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  const t = line
    .replace(/^(title\s*:\s*)/i, "")
    .replace(/^[#*_`"'“”‘’\s]+|[*_`"'“”‘’\s]+$/g, "")
    .replace(/[.。]+$/, "")
    .trim()
    .slice(0, 80);
  return t.length > 0 ? t : null;
}
