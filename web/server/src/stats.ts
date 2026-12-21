// Answer stats: what the node reported for a reply (usage, timings) plus what the web server
// measured itself (it owns the run), stored with the message and turned into the numbers the UI
// shows. Nothing is estimated: a field we don't have stays null.

/** The node's final usage chunk (docs/node-api.md §4), as far as we read it. */
export interface NodeFinal {
  promptTokens: number | null; // usage.prompt_tokens
  cachedTokens: number | null; // usage.prompt_tokens_details.cached_tokens
  completionTokens: number | null; // usage.completion_tokens (thinking + answer)
  queueMs: number | null; // timings.queue_ms
  promptN: number | null; // timings.prompt_n: prompt tokens the engine actually read (not cached)
  promptMs: number | null; // timings.prompt_ms
  predictedN: number | null; // timings.predicted_n
  predictedMs: number | null; // timings.predicted_ms
  effort: string | null; // reasoning_effort, the level the node applied
  finishReason: string | null; // choices[0].finish_reason
}

/** Stored in messages.stats (JSON). Version 1. */
export interface StoredStats {
  v: 1;
  node: NodeFinal | null;
  /** Measured by the web server, in ms since the run started (the message was accepted). */
  firstTokenMs: number | null;
  lastTokenMs: number | null;
  totalMs: number | null;
}

/** What the API sends for an answer: ready to show. */
export interface AnswerStats {
  /** Output tokens, thinking and answer together (usage.completion_tokens). */
  outputTokens: number | null;
  /** Prompt tokens (usage.prompt_tokens), of which `cachedTokens` came from the node's prefix cache. */
  promptTokens: number | null;
  cachedTokens: number | null;
  /** Prompt processing: tokens/s over the tokens the engine actually read (engine timings). */
  promptTps: number | null;
  /** The prompt tokens the engine read (timings.prompt_n), in `promptMs`. */
  promptReadTokens: number | null;
  promptMs: number | null;
  /** Generation speed in tokens/s, after the first token. */
  generationTps: number | null;
  /** "engine": predicted_n / predicted_ms; "measured": by the web server from token arrival times. */
  generationSource: "engine" | "measured" | null;
  /** Time to first token: from the web server starting the run to the first streamed token (thinking
   * included). Includes any wait in the node's queue and reading the prompt. */
  ttftMs: number | null;
  /** Time spent waiting in the node's queue (engine timings), part of the time to first token. */
  queueMs: number | null;
  /** From the run's start to its end. */
  totalMs: number | null;
  /** The effort level the node applied. */
  effort: string | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/**
 * Read one raw chunk of the node's stream into `acc`. The usage chunk (empty choices) carries usage,
 * timings and reasoning_effort; the finish chunk carries finish_reason. Returns the updated value.
 */
export function readNodeChunk(acc: NodeFinal | null, chunk: unknown): NodeFinal | null {
  if (!chunk || typeof chunk !== "object") return acc;
  const c = chunk as Record<string, any>;
  const finish = Array.isArray(c.choices) ? str(c.choices[0]?.finish_reason) : null;
  const usage = c.usage && typeof c.usage === "object" ? c.usage : null;
  const timings = c.timings && typeof c.timings === "object" ? c.timings : null;
  if (!finish && !usage && !timings) return acc;
  const out: NodeFinal = acc ?? {
    promptTokens: null, cachedTokens: null, completionTokens: null, queueMs: null,
    promptN: null, promptMs: null, predictedN: null, predictedMs: null, effort: null, finishReason: null,
  };
  if (finish) out.finishReason = finish;
  if (usage) {
    out.promptTokens = num(usage.prompt_tokens);
    out.cachedTokens = num(usage.prompt_tokens_details?.cached_tokens);
    out.completionTokens = num(usage.completion_tokens);
  }
  if (timings) {
    out.queueMs = num(timings.queue_ms);
    out.promptN = num(timings.prompt_n);
    out.promptMs = num(timings.prompt_ms);
    out.predictedN = num(timings.predicted_n);
    out.predictedMs = num(timings.predicted_ms);
  }
  if (usage || timings) out.effort = str(c.reasoning_effort) ?? out.effort;
  return out;
}

export function parseStats(raw: string | null): StoredStats | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as StoredStats;
    return s && s.v === 1 ? s : null;
  } catch {
    return null;
  }
}

/** Stored stats → the numbers to show. */
export function deriveStats(s: StoredStats | null): AnswerStats | null {
  if (!s) return null;
  const n = s.node;
  const outputTokens = n?.completionTokens ?? null;

  // Generation speed: the engine's own decode timing when it sent one; else measured here from the
  // first and last token's arrival: n tokens arrive over n - 1 intervals.
  let generationTps: number | null = null;
  let generationSource: AnswerStats["generationSource"] = null;
  if (n?.predictedN && n.predictedMs && n.predictedMs > 0) {
    generationTps = (n.predictedN / n.predictedMs) * 1000;
    generationSource = "engine";
  } else if (outputTokens !== null && outputTokens >= 2 && s.firstTokenMs !== null && s.lastTokenMs !== null && s.lastTokenMs > s.firstTokenMs) {
    generationTps = ((outputTokens - 1) / (s.lastTokenMs - s.firstTokenMs)) * 1000;
    generationSource = "measured";
  }

  const promptTps = n?.promptN && n.promptMs && n.promptMs > 0 ? (n.promptN / n.promptMs) * 1000 : null;

  return {
    outputTokens,
    promptTokens: n?.promptTokens ?? null,
    cachedTokens: n?.promptTokens != null ? (n.cachedTokens ?? null) : null,
    promptTps,
    promptReadTokens: n?.promptN ?? null,
    promptMs: n?.promptMs ?? null,
    generationTps,
    generationSource,
    ttftMs: s.firstTokenMs,
    queueMs: n?.queueMs ?? null,
    totalMs: s.totalMs,
    effort: n?.effort ?? null,
  };
}
