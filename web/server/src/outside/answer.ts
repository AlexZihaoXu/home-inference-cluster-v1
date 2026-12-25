// The node's stream (as the queue joins it, node-queue.ts) in the form OpenAI's clients expect: nothing in it that they don't
// know, except the thinking in `reasoning_content`, a name many programs know and the others pass over.

import { type ApiError, cutOff, fromNode } from "./errors.ts";

type Json = Record<string, any>;

/** What comes in: a chunk, a sign of life, or the proper end. */
export type Piece = { chunk: Json } | "alive" | "done";

export async function* pieces(body: ReadableStream<Uint8Array>): AsyncGenerator<Piece> {
  const dec = new TextDecoder();
  let rest = "";
  for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
    const lines = (rest + dec.decode(bytes, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith(":")) yield "alive";
      else if (line.startsWith("data:")) {
        const data = line.slice(5).trim();
        if (data === "[DONE]") return void (yield "done");
        yield { chunk: JSON.parse(data) as Json };
      }
    }
  }
}

function usageOf(u: Json): Json {
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  const thinking = u.completion_tokens_details?.reasoning_tokens;
  return {
    prompt_tokens: n(u.prompt_tokens), completion_tokens: n(u.completion_tokens), total_tokens: n(u.prompt_tokens) + n(u.completion_tokens),
    prompt_tokens_details: { cached_tokens: n(u.prompt_tokens_details?.cached_tokens) },
    ...(typeof thinking === "number" ? { completion_tokens_details: { reasoning_tokens: thinking } } : {}),
  };
}

/** A comment: clients pass over it. */
const ALIVE = ": keep-alive\n\n";

const REASONS = ["stop", "length", "tool_calls", "content_filter"];
const reasonOf = (r: unknown): string | null => (r == null ? null : REASONS.includes(r as string) ? (r as string) : "stop");

/** `model`: the id it was asked for by; the node has its own. */
const headOf = (e: Json, object: string, model: string) => ({ id: e.id, object, created: e.created, model, ...(typeof e.system_fingerprint === "string" ? { system_fingerprint: e.system_fingerprint } : {}) });

interface Head { model: string; usage: boolean }

/** A chunk for the client; null: nothing for them. `usage`: they asked for it, and then each chunk has the field. */
export function chunkFor(e: Json, { model, usage }: Head): Json | null {
  const choice = e.choices?.[0];
  if (!choice) return e.usage && usage ? { ...headOf(e, "chat.completion.chunk", model), choices: [], usage: usageOf(e.usage) } : null;
  const d = (choice.delta ?? {}) as Json;
  const delta: Json = {};
  for (const k of ["role", "content", "reasoning_content"]) if (typeof d[k] === "string") delta[k] = d[k];
  if (Array.isArray(d.tool_calls)) {
    delta.tool_calls = d.tool_calls.map((c: Json) => ({
      index: c.index ?? 0, ...(c.id ? { id: c.id, type: "function" } : {}),
      function: { ...(c.function?.name ? { name: c.function.name } : {}), arguments: c.function?.arguments ?? "" },
    }));
  }
  return { ...headOf(e, "chat.completion.chunk", model), choices: [{ index: 0, delta, logprobs: null, finish_reason: reasonOf(choice.finish_reason) }], ...(usage ? { usage: null } : {}) };
}

/** Reads the whole answer into one object. Throws an ApiError when it broke off. `why`: the pool's reason, if no node took it. */
export async function whole(from: AsyncIterable<Piece>, model: string, why: () => string | null): Promise<Json> {
  let [head, usage, reason]: [Json | null, Json | null, string | null] = [null, null, null];
  const [content, thinking]: [string[], string[]] = [[], []];
  const calls = new Map<number, { id: string; type: "function"; function: { name: string; arguments: string } }>();
  let done = false;
  for await (const p of from) {
    if (p === "done") done = true;
    if (typeof p === "string") continue;
    const e = p.chunk;
    if (e.error) throw fromNode(e.error, why());
    if (e.usage) usage = e.usage;
    const choice = e.choices?.[0];
    if (!choice) continue;
    head ??= e;
    const d = (choice.delta ?? {}) as Json;
    if (d.content) content.push(d.content);
    if (d.reasoning_content) thinking.push(d.reasoning_content);
    for (const c of (d.tool_calls ?? []) as Json[]) {
      const i = c.index ?? 0;
      let call = calls.get(i);
      if (!call) calls.set(i, (call = { id: "", type: "function", function: { name: "", arguments: "" } }));
      if (c.id) call.id = c.id;
      if (c.function?.name) call.function.name = c.function.name;
      call.function.arguments += c.function?.arguments ?? "";
    }
    reason = reasonOf(choice.finish_reason) ?? reason;
  }
  if (!done || !head || reason === null) throw cutOff();
  const text = content.join("");
  return {
    ...headOf(head, "chat.completion", model),
    choices: [{
      index: 0,
      message: {
        role: "assistant", content: text === "" && calls.size > 0 ? null : text, refusal: null,
        ...(thinking.length ? { reasoning_content: thinking.join("") } : {}),
        ...(calls.size ? { tool_calls: [...calls].sort(([a], [b]) => a - b).map(([, c]) => c) } : {}),
      },
      logprobs: null, finish_reason: reason,
    }],
    ...(usage ? { usage: usageOf(usage) } : {}),
  };
}

/**
 * The same as a stream of server-sent events. `failed`: what to say when the reading itself fails, or null when nobody is
 * there any more. `over` is called once, however it ends.
 */
export function streamed(from: AsyncGenerator<Piece>, head: Head, o: { why: () => string | null; left: () => void; over: () => void; failed: (err: unknown) => ApiError | null }): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let ended = false;
  const over = () => {
    if (!ended) o.over();
    ended = true;
  };
  return new ReadableStream<Uint8Array>({
    // Bun sends the headers along with the first bytes: a caller that has to wait knows at once that it was accepted.
    start: (c) => c.enqueue(enc.encode(ALIVE)),
    async pull(c) {
      const say = (s: string) => c.enqueue(enc.encode(s));
      const event = (v: unknown) => say(`data: ${JSON.stringify(v)}\n\n`);
      const stop = (e: ApiError | null) => {
        if (e) event(e.body);
        c.close();
        over();
      };
      try {
        for (;;) {
          const { value: p, done } = await from.next();
          if (ended) return;
          if (done) return stop(cutOff()); // without the proper end
          if (p === "alive") return say(ALIVE);
          if (p === "done") {
            say("data: [DONE]\n\n");
            return stop(null);
          }
          if (p.chunk.error) return stop(fromNode(p.chunk.error, o.why()));
          const chunk = chunkFor(p.chunk, head);
          if (chunk) return event(chunk);
        }
      } catch (err) {
        if (!ended) stop(o.failed(err));
      }
    },
    cancel() {
      o.left();
      over();
    },
  });
}

/** What is on the way (Cloudflare: 125 s) takes a connection for dead on which nothing comes. */
export interface Quiet { afterMs: number; everyMs: number }
export const QUIET: Quiet = { afterMs: 60_000, everyMs: 20_000 };

/**
 * An answer in one piece that takes long: a newline now and again, which JSON may begin with, and then the answer. The status
 * is out by then, so when it fails the connection breaks off, and no client takes half an answer for a whole one.
 */
export function later(work: Promise<Json>, everyMs: number, o: { left: () => void; over: () => void; failed: (err: unknown) => ApiError | null }): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let beat: ReturnType<typeof setInterval> | undefined;
  let gone = false;
  return new ReadableStream<Uint8Array>({
    start(c) {
      const newline = () => c.enqueue(enc.encode("\n"));
      newline();
      beat = setInterval(newline, everyMs);
      const end = (how: () => void) => {
        clearInterval(beat);
        if (!gone) how();
        o.over();
      };
      work.then(
        (v) => end(() => (c.enqueue(enc.encode(JSON.stringify(v))), c.close())),
        (err) => {
          const e = o.failed(err);
          end(() => c.error(new Error(e?.code ?? "closed")));
        },
      );
    },
    cancel() {
      gone = true;
      clearInterval(beat);
      o.left();
    },
  });
}
