// The model side: our node as an OpenAI-compatible provider for pi (pi-ai + pi-agent-core),
// with no tools. Effort levels come from the node's /v1/models.

import { Agent } from "@earendil-works/pi-agent-core";
import {
  createModels,
  createProvider,
  type AssistantMessage,
  type ImageContent,
  type Message,
  type Model,
  type MutableModels,
  type TextContent,
  type Usage,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { GenerateResult, GenerateSink } from "./runs.ts";
import { readNodeChunk, type NodeFinal } from "./stats.ts";

/** The node's effort vocabulary (docs/node-api.md §5), in order. */
export const NODE_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;
export type NodeLevel = (typeof NODE_LEVELS)[number];
type PiLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

const LABELS: Record<NodeLevel, string> = {
  none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Max",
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

export function buildModel(info: NodeModelInfo, nodeUrl: string): Model<"openai-completions"> {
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
    maxTokens: info.defaults?.max_tokens ?? 16384,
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
  timestamp: number;
}

/** Our stored path → pi messages. Old thinking is not sent back; empty replies keep the turn order. */
export function toPiMessages(items: HistoryItem[], model: Model<"openai-completions">): Message[] {
  return items.map((m): Message => {
    if (m.role === "user") {
      const images: ImageContent[] = (m.images ?? []).map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
      const text: TextContent = { type: "text", text: m.text };
      return { role: "user", content: images.length ? [text, ...images] : m.text, timestamp: m.timestamp };
    }
    const msg: AssistantMessage = {
      role: "assistant",
      content: [{ type: "text", text: m.text || "(no reply)" }],
      api: "openai-completions",
      provider: "node",
      model: model.id,
      usage: ZERO_USAGE,
      stopReason: "stop",
      timestamp: m.timestamp,
    };
    return msg;
  });
}

export function systemPrompt(now = new Date()): string {
  return `You are a helpful assistant. Answer in Markdown when it helps. Current date: ${now.toISOString().slice(0, 10)}.`;
}

export class NodeClient {
  private info: NodeModelInfo | null = null;
  private model: Model<"openai-completions"> | null = null;
  private fetchedAt = 0;
  private pending: Promise<void> | null = null;
  readonly models: MutableModels = createModels({ identity: { attribution: null } });

  constructor(
    private readonly url: string,
    private readonly key: string,
    private readonly modelId?: string,
  ) {}

  /** Read /v1/models (cached for a minute). Throws when the node can't be reached. */
  async refresh(force = false): Promise<void> {
    if (!force && this.info && Date.now() - this.fetchedAt < 60_000) return;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      try {
        const res = await fetch(`${this.url}/v1/models`, {
          headers: { Authorization: `Bearer ${this.key}` },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`node /v1/models answered ${res.status}`);
        const body = (await res.json()) as { data?: NodeModelInfo[] };
        const list = body.data ?? [];
        const pick = (this.modelId ? list.find((m) => m.id === this.modelId) : undefined)
          ?? list.find((m) => m.status === "ready") ?? list[0];
        if (!pick) throw new Error("the node lists no models");
        this.info = pick;
        this.model = buildModel(pick, this.url);
        this.fetchedAt = Date.now();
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

  status(): { model: string | null; maxContext: number | null; images: boolean; effort: EffortInfo; reachable: boolean } {
    return {
      model: this.info?.id ?? null,
      maxContext: this.info?.max_context ?? null,
      images: this.info?.capabilities?.images ?? false,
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

  /** Write one reply for the given history (ending with a user message). */
  async generate(opts: {
    history: HistoryItem[];
    effort: NodeLevel;
    sessionId: string;
    signal: AbortSignal;
    sink: GenerateSink;
  }): Promise<GenerateResult> {
    await this.refresh();
    const model = this.model!;
    // pi keeps usage but not the node's `timings` (or the applied effort): read them from the raw
    // chunks, which pi hands to this hook before it parses each one.
    let node: NodeFinal | null = null;
    const agent = new Agent({
      initialState: {
        systemPrompt: systemPrompt(),
        model,
        thinkingLevel: toPiLevel(opts.effort),
        tools: [],
        messages: toPiMessages(opts.history, model),
      },
      streamFn: (m, ctx, o) => this.models.streamSimple(m, ctx, o),
      sessionId: opts.sessionId,
      identity: { attribution: null },
      onProviderStreamEvent: (chunk) => {
        node = readNodeChunk(node, chunk);
      },
    });
    let final: AssistantMessage | null = null;
    agent.subscribe((ev) => {
      if (ev.type === "message_update") {
        const a = ev.assistantMessageEvent;
        if (a.type === "thinking_delta") opts.sink.thinking(a.delta);
        else if (a.type === "text_delta") opts.sink.text(a.delta);
      } else if (ev.type === "message_end" && ev.message.role === "assistant") {
        final = ev.message as AssistantMessage;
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
    if (!msg) return opts.signal.aborted ? { status: "stopped" } : { status: "error", error: agent.state.errorMessage ?? "no reply" };
    const usage = { input: msg.usage.input, output: msg.usage.output, cacheRead: msg.usage.cacheRead, stopReason: msg.stopReason, durationMs: msg.durationMs ?? null };
    if (msg.stopReason === "aborted" || opts.signal.aborted) return { status: "stopped", usage, node };
    if (msg.stopReason === "error") return { status: "error", error: msg.errorMessage ?? "the node reported an error", usage, node };
    return { status: "done", usage, node };
  }

  /** A short chat title from the first exchange. Thinking off where the model allows it. */
  async title(user: string, assistant: string): Promise<string | null> {
    await this.refresh();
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
    }, { maxTokens: 256, signal: AbortSignal.timeout(60_000) });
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
