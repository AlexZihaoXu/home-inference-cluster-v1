// Turns at the node (INF-7). Every model request to a node goes through its one NodeQueue: at most as many at a time as
// the node has slots, and a long reply is written in slices, so that it can't keep everyone else waiting. At the end of a
// slice the reply goes to the back of the queue when someone waits, else it goes on at once.
//
// It sits below pi, as the `fetch` pi uses: pi sends one request and reads one ordinary stream, whatever happens here.
// The node pauses and resumes the reply exactly (docs/node-api.md, Pausing and resuming); a node that can't do that
// ignores `pause_after` and writes the whole reply in one go.

import type { Count, Use } from "./usage/ledger.ts";

/** Who is asking: one reply with all its model turns, or one piece of short work. */
export interface Caller {
  /** Requests of the same chat share its turn: they don't get more by being many. */
  chat: string;
  /** People take turns too: someone with many chats doesn't get more than someone with one. Without it, each chat counts
   * as a person. */
  person?: string;
  /** Short work (a title) goes before replies. */
  short?: boolean;
  /** What its use is counted as; "chat" if it isn't said. */
  category?: Use["category"];
  key?: Use["key"];
  /** true: it now waits for its turn; false: it's writing (again). Only called when it has to wait. */
  onWait?: (waiting: boolean) => void;
  /** Whether the node answered a request at all (false: no connection). */
  onReached?: (reached: boolean) => void;
}

interface Ticket {
  chat: string;
  person: string;
  short: boolean;
  /** Its turn isn't used up: a reply that comes back from running a tool. */
  goesOn: boolean;
  start: () => void;
}

/** Whose turn it is. */
export class Turns {
  private busy = 0;
  private writing: Array<Pick<Ticket, "chat" | "person">> = [];
  private waiting: Ticket[] = [];

  constructor(private slots = Infinity) {}

  setSlots(n: number) {
    this.slots = n;
    this.next();
  }

  get someoneWaits(): boolean {
    return this.waiting.length > 0;
  }

  /** Resolves when it may write; `give` ends the turn. Rejects when the signal aborts first. */
  take(asked: Pick<Ticket, "chat" | "short" | "goesOn"> & { person?: string }, signal: AbortSignal, onWait: () => void): Promise<void> {
    if (signal.aborted) return Promise.reject(aborted());
    const t = { ...asked, person: asked.person ?? asked.chat };
    if (this.busy < this.slots) {
      this.begin(t);
      return Promise.resolve();
    }
    onWait();
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        this.waiting.splice(this.waiting.indexOf(ticket), 1);
        reject(aborted());
      };
      const ticket: Ticket = {
        ...t,
        start: () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(ticket);
    });
  }

  give(chat: string) {
    this.busy--;
    const [{ person }] = this.writing.splice(this.writing.findIndex((w) => w.chat === chat), 1) as [Pick<Ticket, "person">];
    // What else this person asked for goes to the back, this chat's last: they just had a turn.
    const place = (t: Ticket) => (t.chat === chat ? 2 : t.person === person ? 1 : 0);
    this.waiting.sort((a, b) => place(a) - place(b));
    this.next();
  }

  private begin({ chat, person }: Pick<Ticket, "chat" | "person">) {
    this.busy++;
    this.writing.push({ chat, person });
  }

  /**
   * Short work first, then a reply whose turn isn't used up, then the others in the order they came. A person with several
   * requests counts once: a second one at the same time goes behind the first one of everyone else. So does a chat, among
   * the same person's.
   */
  private next() {
    while (this.busy < this.slots && this.waiting.length > 0) {
      const counter = (key: "chat" | "person") => {
        const n = new Map<string, number>();
        const before = (t: Pick<Ticket, "chat" | "person">) => {
          const had = n.get(t[key]) ?? 0;
          n.set(t[key], had + 1);
          return had;
        };
        this.writing.forEach(before);
        return before;
      };
      const [ofChat, ofPerson] = [counter("chat"), counter("person")];
      const list = this.waiting.map((t) => ({ t, chat: ofChat(t) })).sort((a, b) => a.chat - b.chat);
      const ranked = list.map(({ t }) => {
        const before = ofPerson(t);
        return { t, rank: t.short ? -2 : t.goesOn ? -1 : before };
      });
      const { t } = ranked.reduce((best, x) => (x.rank < best.rank ? x : best));
      this.waiting.splice(this.waiting.indexOf(t), 1);
      this.begin(t);
      t.start();
    }
  }
}

const aborted = () => new DOMException("The operation was aborted.", "AbortError");

/** What a reply that can't go on ends with. The UI shows it as it is. */
export const CUT_OFF = "Cut off: the node lost the rest of this reply (it may have restarted).";

type Json = Record<string, any>;
type Fetch = (input: string, init: RequestInit) => Promise<Response>;

const KEEP_ALIVE_MS = 5000;
/** A node that is full with others' requests is asked again for this long. */
const BUSY_FOR_MS = 10 * 60_000;
/** A resumed reply that is silent for this long is waiting at the node (others use it too). */
const SILENT_MS = 1500;
/** How often what a running reply has used is saved, in case the server is killed. */
const COUNT_MS = 1000;
/** The speed is an average over about this many tokens, the newest. */
const SPEED_OVER = 5000;

export class NodeQueue {
  readonly turns = new Turns();
  /** The paused replies at the node, by resume id, with what frees them. */
  private readonly paused = new Map<string, () => Promise<unknown>>();
  /** Tokens a reply may write in one turn. Asked at the start of each. */
  private readonly slice: () => number;
  /** Saves the use of each reply being written. */
  private readonly counting = new Set<() => void>();
  private stopped = false;
  private readonly written = { tokens: 0, ms: 0 };

  constructor(
    slice: number | (() => number),
    private readonly opt: { fetch?: Fetch; retryMs?: number; silentMs?: number; count?: (use: Use) => (c: Count) => void } = {},
  ) {
    this.slice = typeof slice === "number" ? () => slice : slice;
  }

  /** How fast one reply is written, from the last ones; null when nothing was written yet. */
  get tokensPerS(): number | null {
    return this.written.tokens >= 100 && this.written.ms > 0 ? (this.written.tokens / this.written.ms) * 1000 : null;
  }

  private measured(tokens: number, ms: number) {
    const w = this.written;
    const keep = Math.min(1, SPEED_OVER / (w.tokens || 1));
    [w.tokens, w.ms] = [w.tokens * keep + tokens, w.ms * keep + ms];
  }

  /** The server stops: save what was used, and free what nobody will resume any more. */
  async shutdown() {
    this.counting.forEach((save) => save());
    this.stopped = true;
    await Promise.all([...this.paused.values()].map((free) => free()));
  }

  /** The `fetch` for one caller's requests to /v1/chat/completions. */
  caller(c: Caller): typeof fetch {
    const turn = { left: 0 }; // tokens left of this caller's turn
    return ((input: string | URL | Request, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        this.reply(c, turn, String(input), init, resolve).catch(reject);
      })) as typeof fetch;
  }

  /** Writes one reply, slice by slice, into the one response given to `answer`. Rejects like fetch would. */
  private async reply(c: Caller, turn: { left: number }, url: string, init: RequestInit, answer: (r: Response) => void) {
    const post: Fetch = this.opt.fetch ?? fetch;
    const body = JSON.parse(init.body as string) as Json;
    const closed = new AbortController();
    const signal = init.signal ? AbortSignal.any([init.signal, closed.signal]) : closed.signal;
    const out = new Out(answer, () => closed.abort());
    const all = new Joined((n, ms) => this.measured(n, ms));

    // What it uses. The row is written with the first token, so that nothing is lost if the server is killed.
    const count = this.opt.count?.({ person: c.person, category: c.category ?? "chat", key: c.key, model: String(body.model) });
    let accepted = false; // the node has taken it
    let begun = false; // something was written
    let countedAt = -Infinity;
    const save = () => {
      if (!count || this.stopped || !(begun || (accepted && signal.aborted))) return;
      countedAt = performance.now();
      try {
        count(all.count(() => guessInput(body)));
      } catch (err) {
        console.error("usage: not saved:", err instanceof Error ? err.message : err);
      }
    };
    this.counting.add(save);

    let writing = false; // this reply holds one of the node's slots
    const give = () => {
      if (writing) this.turns.give(c.chat);
      writing = false;
    };
    let waiting = false;
    const wait = (on: boolean) => {
      if (on) out.open(); // keep-alives
      if (waiting !== on) c.onWait?.((waiting = on));
    };

    const started = performance.now();
    let resumeId: string | null = null; // null: the first slice
    let last: string | null = null; // the newest resume id
    const free = (id: string) => {
      this.paused.delete(id);
      return post(`${url}/${id}`, { method: "DELETE", headers: init.headers, signal: AbortSignal.timeout(5000) }).catch(() => {});
    };

    /** One slice. `error`: the node's error; `clean`: nothing was written before it. */
    const part = async (): Promise<{ error?: Json; status?: number; clean?: boolean; next?: string; ended?: boolean }> => {
      const ask = resumeId ? { model: body.model, resume_id: resumeId } : body;
      const res = await post(url, {
        ...init, signal, body: JSON.stringify({ ...ask, stream: true, stream_options: { include_usage: true }, pause_after: turn.left }),
      }).catch((err) => {
        if (!signal.aborted) c.onReached?.(false);
        throw err;
      });
      c.onReached?.(true);
      if (!res.ok) return { error: await errorOf(res), status: res.status, clean: true };
      accepted = true;
      out.open();
      let clean = true;
      let next: string | undefined;
      let ended = false;
      const silent = resumeId ? setTimeout(() => wait(true), this.opt.silentMs ?? SILENT_MS) : undefined;
      try {
        for await (const e of readEvents(res)) {
          if (e.error) return { error: e.error, clean };
          const choice = e.choices?.[0];
          if (clean && (choice?.finish_reason || (choice && choice.delta?.role === undefined))) {
            clean = false;
            begun = true;
            clearTimeout(silent);
            wait(false);
            all.goesOn();
            if (resumeId) this.paused.delete(resumeId);
          }
          if (choice?.finish_reason === "paused") {
            const id = (last = next = String(choice.resume_id));
            this.paused.set(id, () => free(id));
            continue;
          }
          ended ||= !!choice?.finish_reason;
          const chunk = all.add(e);
          if (chunk) out.send(chunk);
          if (performance.now() - countedAt >= COUNT_MS) save();
        }
      } finally {
        clearTimeout(silent);
      }
      return { next, ended };
    };

    try {
      let busySince: number | null = null;
      for (;;) {
        if (!writing) {
          await this.turns.take({ chat: c.chat, person: c.person, short: c.short === true, goesOn: turn.left > 0 }, signal, () => wait(true));
          writing = true;
          if (!resumeId) wait(false);
        }
        if (turn.left <= 0) turn.left = this.slice();
        if (!resumeId) all.queuedMs = performance.now() - started;
        const r = await part();
        const busy = r.error && r.clean && (r.error.code === "queue_full" || r.error.code === "queue_timeout");
        if (busy && Date.now() - (busySince ??= Date.now()) < BUSY_FOR_MS) {
          // The node is full with others' requests and has not looked at this one: ask again.
          accepted = begun;
          wait(true);
          await sleep(this.opt.retryMs ?? KEEP_ALIVE_MS, signal);
          continue;
        }
        if (r.error) {
          if (resumeId) throw new Error(CUT_OFF);
          out.error(r.error, r.status);
          return;
        }
        busySince = null;
        turn.left -= all.partTokens;
        if (!r.next) {
          if (!r.ended && resumeId) throw new Error(CUT_OFF);
          if (turn.left < this.slice() / 8) turn.left = 0; // too little left for another request: that one is a new turn
          give();
          if (all.usage && body.stream_options?.include_usage) out.send(all.usage);
          if (r.ended) out.write("data: [DONE]\n\n");
          out.end();
          return;
        }
        save();
        all.pausedAt = performance.now();
        resumeId = r.next;
        turn.left = 0;
        signal.throwIfAborted();
        if (this.turns.someoneWaits) give();
      }
    } catch (err) {
      if (signal.aborted || !resumeId) {
        out.fail(err);
        throw err;
      }
      // What was written stays; it is never written again.
      if (all.usage) out.send(all.usage);
      out.error({ code: "cut_off", type: "server_error", message: CUT_OFF });
    } finally {
      save();
      this.counting.delete(save);
      give();
      wait(false);
      if (last && this.paused.has(last)) void free(last); // stopped or cut off: it won't be resumed
    }
  }
}

/** The response of a joined reply: opened when there is something to say, kept alive while there isn't. */
class Out {
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private readonly body: ReadableStream<Uint8Array>;
  private readonly enc = new TextEncoder();
  private timer: ReturnType<typeof setInterval> | undefined;
  private last = 0;
  private done = false;

  constructor(private readonly answer: (r: Response) => void, onCancel: () => void) {
    this.body = new ReadableStream({
      start: (c) => void (this.controller = c),
      cancel: () => {
        this.close();
        onCancel();
      },
    });
  }

  open() {
    if (this.timer || this.done) return;
    this.last = Date.now();
    this.timer = setInterval(() => {
      if (Date.now() - this.last >= KEEP_ALIVE_MS) this.write(": keep-alive\n\n");
    }, KEEP_ALIVE_MS / 2);
    this.answer(new Response(this.body, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" } }));
  }

  write(s: string) {
    if (this.done) return;
    this.last = Date.now();
    this.controller.enqueue(this.enc.encode(s));
  }

  send(chunk: Json) {
    this.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }

  /** The node's error: as its HTTP answer when nothing was sent yet, else in the stream. */
  error(error: Json, status = 502) {
    if (!this.timer && !this.done) {
      this.close();
      this.answer(Response.json({ error }, { status }));
      return;
    }
    this.send({ error });
    this.end();
  }

  end() {
    if (!this.done) this.controller.close();
    this.close();
  }

  fail(err: unknown) {
    if (!this.done) this.controller.error(err);
    this.close();
  }

  private close() {
    this.done = true;
    clearInterval(this.timer);
  }
}

/** Puts the parts of a reply together: one id, one role, usage and timings added up. */
class Joined {
  /** Tokens of the last part. */
  partTokens = 0;
  /** ms before the first part: its wait here (the node adds its own). */
  queuedMs = 0;
  /** When the last part ended (performance.now()). */
  pausedAt: number | null = null;
  /** The usage chunk over all parts so far. */
  usage: Json | null = null;
  private pausedMs = 0;
  private head: { id: unknown; created: unknown } | null = null;
  /** Something other than thinking was written. */
  private said = false;
  /** What this part has written, until the node says how many tokens that was. */
  private pieces = 0;
  private chars = 0;
  /** The prompt's size, which the node says once it has read it. */
  private prompt: Json | null = null;

  constructor(private readonly measured: (tokens: number, ms: number) => void) {}

  /** What the reply has used so far. Input that a later part read again isn't the person's: the first part's counts. */
  count(guessInput: () => number): Count {
    const u = this.usage?.usage as Json | undefined;
    // A chunk is a token or a few.
    const open = Math.max(this.pieces, Math.ceil(this.chars / CHARS_PER_TOKEN));
    const thinking = u?.completion_tokens_details?.reasoning_tokens;
    return {
      input: u ? Number(u.prompt_tokens) || 0 : (Number(this.prompt?.tokens) || guessInput()),
      cached: Number(u ? u.prompt_tokens_details?.cached_tokens : this.prompt?.cached_tokens) || 0,
      disk: ((n: unknown) => (typeof n === "number" ? n : null))(u ? u.prompt_tokens_details?.disk_tokens : this.prompt?.disk_tokens),
      output: (Number(u?.completion_tokens) || 0) + open,
      thinking: typeof thinking === "number" ? thinking : null,
      estimated: !u || open > 0,
    };
  }

  /** The next part writes its first token. */
  goesOn() {
    if (this.pausedAt !== null) this.pausedMs += performance.now() - this.pausedAt;
    this.pausedAt = null;
    this.partTokens = 0;
  }

  /** The chunk to pass on, or null. */
  add(e: Json): Json | null {
    if (e.prompt) this.prompt ??= e.prompt;
    if (e.usage && !e.choices?.length) {
      this.addUsage(e);
      return null;
    }
    const choice = e.choices?.[0];
    if (!this.head) this.head = { id: e.id, created: e.created };
    else if (choice?.delta?.role !== undefined) return null;
    if (choice?.delta?.content || choice?.delta?.tool_calls) this.said = true;
    const n = lengthOf(choice?.delta);
    if (n > 0) this.pieces++;
    this.chars += n;
    // The node saw the last part only.
    if (choice?.truncated_in_thinking && this.said) delete choice.truncated_in_thinking;
    return { ...e, ...this.head };
  }

  private addUsage(e: Json) {
    this.partTokens = Number(e.usage.completion_tokens) || 0;
    this.pieces = this.chars = 0;
    if (e.timings?.predicted_n > 0 && e.timings.predicted_ms > 0) this.measured(e.timings.predicted_n, e.timings.predicted_ms);
    if (!this.usage) {
      this.usage = { ...e, ...this.head };
      if (e.timings) this.usage.timings = { ...e.timings, queue_ms: Math.round((Number(e.timings.queue_ms) || 0) + this.queuedMs) };
      return;
    }
    // Prompt tokens and reading speed stay the first part's: what a later part read again is part of the pause.
    const u = this.usage.usage;
    const add = (to: Json, from: Json | undefined, k: string) => {
      if (typeof from?.[k] === "number") to[k] = (Number(to[k]) || 0) + from[k];
    };
    add(u, e.usage, "completion_tokens");
    u.total_tokens = u.prompt_tokens + u.completion_tokens;
    if (u.completion_tokens_details) add(u.completion_tokens_details, e.usage.completion_tokens_details, "reasoning_tokens");
    if (this.usage.timings) {
      add(this.usage.timings, e.timings, "predicted_n");
      add(this.usage.timings, e.timings, "predicted_ms");
      this.usage.timings.paused_ms = Math.round(this.pausedMs); // not the node's: how long the reply stood still
    }
  }
}

// For replies that ended without the node's numbers.
const CHARS_PER_TOKEN = 4;
const IMAGE_TOKENS = 1000;

/** The characters in a piece of a reply, or in a message. */
function lengthOf(m: Json | undefined): number {
  const text = (s: unknown) => (typeof s === "string" ? s.length : 0);
  const calls = Array.isArray(m?.tool_calls) ? (m.tool_calls as Json[]) : [];
  return text(m?.content) + text(m?.reasoning_content) + calls.reduce((n, c) => n + text(c?.function?.name) + text(c?.function?.arguments), 0);
}

/** About how many tokens a request's prompt has. */
function guessInput(body: Json): number {
  let chars = body.tools ? JSON.stringify(body.tools).length : 0;
  let images = 0;
  for (const m of (body.messages ?? []) as Json[]) {
    chars += lengthOf(m) + 16; // what stands around each message
    if (Array.isArray(m.content)) for (const p of m.content as Json[]) p.type === "text" ? (chars += String(p.text ?? "").length) : images++;
  }
  return Math.ceil(chars / CHARS_PER_TOKEN) + images * IMAGE_TOKENS;
}

async function errorOf(res: Response): Promise<Json> {
  const text = await res.text().catch(() => "");
  try {
    const e = JSON.parse(text).error;
    if (e && typeof e === "object") return e;
  } catch {
    // not JSON
  }
  return { code: "node_error", message: text.slice(0, 200) || `the node answered ${res.status}` };
}

/** The JSON events of a stream, up to [DONE]. */
async function* readEvents(res: Response): AsyncGenerator<Json> {
  const dec = new TextDecoder();
  let rest = "";
  for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
    const lines = (rest + dec.decode(bytes, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      yield JSON.parse(data);
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
