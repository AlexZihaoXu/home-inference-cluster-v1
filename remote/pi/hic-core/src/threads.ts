// Sends HIC only what's new in a conversation, and packed: docs/api.md, section 10. A `fetch` below pi's own OpenAI client, so all
// of pi stays as it is. It keeps the names of conversations (hashes), never their content.
//
// It must never make things worse. Whatever it doesn't expect goes to the server as pi wrote it.

import { createHash } from "node:crypto";
import * as zlib from "node:zlib";

export type Fetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Smaller ones aren't packed: they fit into the first few packets anyway. */
const PACK = 16_000;
/** Not worth it to go on from a beginning that saves less than this. */
const WORTH = 4_000;
/** Before a first request as big as this one it's worth asking the server whether it may be packed. */
const ASK = 200_000;
const NAMES = 5000;

const START = createHash("sha256").update("inference-thread-v1").digest();
/** The names of a conversation: after no message, after the first, … Each message is its JSON as it's sent. */
export function namesOf(messages: readonly string[]): string[] {
  let name = START;
  return [name.toString("hex"), ...messages.map((m) => (name = createHash("sha256").update(name).update(m).digest()).toString("hex"))];
}

/** A request's JSON taken apart without changing a byte: what is before the messages, each message, and what is after them.
 * Undefined if it isn't that, or already has a thread. Strings are jumped over, so a picture costs nothing. */
export function split(body: string): { head: string; messages: string[]; tail: string } | undefined {
  const space = (i: number) => { while (body.charCodeAt(i) <= 32) i++; return i; };
  /** Behind the string that begins at `i`. */
  const string = (i: number) => {
    for (let end = body.indexOf('"', i + 1); end > 0; end = body.indexOf('"', end + 1)) {
      let slashes = 0;
      while (body.charCodeAt(end - 1 - slashes) === 92) slashes++;
      if (slashes % 2 === 0) return end + 1;
    }
    throw new Error("a string without an end");
  };
  /** Behind the value that begins at `i`. */
  const value = (i: number) => {
    let deep = 0;
    for (; i < body.length; ) {
      const c = body.charCodeAt(i);
      if (c === 34) { i = string(i); if (deep === 0) return i; continue; }
      if (c === 123 || c === 91) deep++;
      else if (c === 125 || c === 93) { if (deep === 0) return i; if (--deep === 0) return i + 1; }
      else if (deep === 0 && (c === 44 || c <= 32)) return i;
      i++;
    }
    throw new Error("a value without an end");
  };
  try {
    let at = space(0), found: { head: string; messages: string[]; tail: string } | undefined;
    if (body[at] !== "{") return undefined;
    at = space(at + 1);
    while (body[at] === '"') {
      const end = string(at), key = body.slice(at + 1, end - 1);
      at = space(end);
      if (body[at] !== ":") return undefined;
      at = space(at + 1);
      if (key === "thread" || (key === "messages" && (found || body[at] !== "["))) return undefined;
      if (key === "messages") {
        const messages: string[] = [], from = at + 1;
        at = space(from);
        while (body[at] === "{") {
          const over = value(at);
          messages.push(body.slice(at, over));
          at = space(over);
          if (body[at] === ",") { at = space(at + 1); if (body[at] !== "{") return undefined; }
        }
        if (body[at] !== "]") return undefined;
        found = { head: body.slice(0, from), messages, tail: body.slice(at) };
        at++;
      } else at = value(at);
      at = space(at);
      if (body[at] === ",") at = space(at + 1); else break;
    }
    return body[at] === "}" && space(at + 1) >= body.length ? found : undefined;
  } catch { return undefined; }
}

/** All pictures of a request together, in base64: the server takes 32 MiB with everything else. Over MOST the oldest go until FEW are left. */
const MOST = 24 * 1024 * 1024, FEW = 12 * 1024 * 1024;
const LEFT_OUT = "[A picture that was here is left out: there are too many in this conversation by now. Read the file again if you need it.]";
type Part = { type?: unknown; image_url?: { url?: unknown } };

/**
 * The request without its oldest pictures when they are too large together, which the server could only refuse. Counted from the
 * beginning, so that the same ones are missing in the next request: what the server has of the conversation stays right.
 */
export function lighter(body: string): string {
  if (body.length <= MOST) return body;
  const all = JSON.parse(body) as { messages?: Array<{ content?: unknown }> };
  const kept: Array<{ parts: Part[]; at: number; size: number }> = [];
  let sum = 0, out = 0;
  for (const m of Array.isArray(all.messages) ? all.messages : []) {
    if (!Array.isArray(m?.content)) continue;
    const parts = m.content as Part[];
    parts.forEach((p, at) => {
      const url = p?.type === "image_url" ? p.image_url?.url : undefined;
      if (typeof url !== "string" || !url.startsWith("data:")) return;
      kept.push({ parts, at, size: url.length });
      if ((sum += url.length) <= MOST) return;
      while (sum > FEW && kept.length > 1) {
        const old = kept.shift()!;
        sum -= old.size;
        old.parts[old.at] = { type: "text", text: LEFT_OUT } as Part;
        out++;
      }
    });
  }
  return out ? JSON.stringify(all) : body;
}

const pack = (how: "zstd" | "gzip", body: string): Promise<Uint8Array> => new Promise((done, no) => {
  const then = (e: Error | null, out: Uint8Array) => (e ? no(e) : done(out));
  if (how === "zstd") zlib.zstdCompress(body, then);
  // A lot of pictures gets hardly smaller with more effort.
  else zlib.gzip(body, { level: body.length > 2_000_000 ? 1 : 6 }, then);
});

interface ServerError { code?: unknown; param?: unknown }
const errorIn = (json: string): ServerError | undefined => { try { const e = (JSON.parse(json) as { error?: ServerError }).error; return e !== null && typeof e === "object" ? e : undefined; } catch { return undefined; } };
const isUnknown = (json: string) => errorIn(json)?.code === "thread_unknown";

/** What is known of the server. It's kept over a /reload. */
export interface Memory {
  /** Names of conversations it has, the last used one at the end. */
  names: Set<string>;
  /** How it takes packed requests; undefined before it said so. */
  pack: "zstd" | "gzip" | "no" | undefined;
}
export const newMemory = (): Memory => ({ names: new Set(), pack: undefined });

export class Threads {
  private readonly origin: string;
  private readonly memory: Memory;
  private readonly on: () => boolean;
  /** The server doesn't do this, or something doesn't work: pi's own way, until the next session. */
  off = false;
  /** Failures of requests that were changed here, one after another. After one the next goes out as pi wrote it. */
  private failed = 0;
  private plain = false;
  /** Those failures are why it's off. */
  private doubted = false;

  constructor(origin: string, memory: Memory, on: () => boolean = () => true) { this.origin = origin; this.memory = memory; this.on = on; }

  /** Another session: it gets a new chance. */
  begin(): void { this.off = this.doubted = false; this.failed = 0; this.plain = false; }
  /** The server was gone: none of the failures was about our requests. */
  sure(): void { if (this.doubted) this.off = this.doubted = false; this.failed = 0; this.plain = false; }

  /** `fetch` for HIC. */
  over(fetch: Fetch): Fetch {
    return async (url, init) => {
      let parts: ReturnType<typeof split>, names: string[] = [];
      try { if (typeof init?.body === "string" && init.body.length > MOST && this.ours(url)) init = { ...init, body: lighter(init.body) }; } catch { /* as it was */ }
      try {
        if (!this.off && !this.plain && this.on() && typeof init?.body === "string" && this.ours(url) && !new Headers(init.headers).has("content-encoding")) {
          parts = split(init.body);
          if (parts?.messages.length) names = namesOf(parts.messages);
        }
      } catch { parts = undefined; }
      this.plain = false;
      return parts && names.length > 1 ? this.send(fetch, String(url), init!, parts, names) : fetch(url, init);
    };
  }

  private ours(url: string | URL | Request): boolean { const u = new URL(url instanceof Request ? url.url : url); return u.origin === this.origin && u.pathname.endsWith("/chat/completions"); }

  private async send(fetch: Fetch, url: string, init: RequestInit, parts: NonNullable<ReturnType<typeof split>>, names: string[]): Promise<Response> {
    const known = this.memory.names, body = init.body as string;
    // The longest beginning that the server has.
    let from = names.length - 1;
    while (from > 0 && !known.has(names[from]!)) from--;
    let saved = 0;
    for (let i = 0; i < from && saved < WORTH; i++) saved += parts.messages[i]!.length;
    if (saved < WORTH) from = 0;
    if (from === 0 && this.memory.pack === undefined && body.length > ASK) await this.ask(fetch, url, init);

    const go = async (from: number): Promise<Response> => {
      const thread = from ? `{"base":"${names[from]}"}` : "{}";
      const text = `{"thread":${thread},${parts.head.trimStart().slice(1)}${parts.messages.slice(from).join(",")}${parts.tail}`;
      const how = this.memory.pack, headers = new Headers(init.headers);
      let packed: Uint8Array | undefined;
      if ((how === "zstd" || how === "gzip") && text.length > PACK) {
        try { packed = await pack(how, text); headers.set("content-encoding", how); headers.delete("content-length"); } catch { this.memory.pack = "no"; packed = undefined; }
      }
      let res: Response;
      try { res = await fetch(url, { ...init, headers, body: (packed ?? text) as BodyInit }); } catch (e) {
        // Most likely the network; pi tries again. In case something on the way doesn't like our request, that one goes as it was.
        if (!init.signal?.aborted) this.doubt();
        throw e;
      }
      this.hear(res);
      if (res.ok) { this.learn(res, names); return res; }
      if (res.status === 409) return res;
      // Is it about what we did to it? The server's own errors have a code, and would come again.
      const e = errorIn(await res.clone().text().catch(() => ""));
      if (typeof e?.code === "string" && !/encoding/.test(e.code) && !String(e.param).startsWith("thread")) return res;
      if (![400, 411, 413, 415, 422, 501].includes(res.status)) { if (res.status >= 500) this.doubt(); return res; }
      this.off = true;
      void res.body?.cancel().catch(() => {});
      return fetch(url, init);
    };

    const res = await go(from);
    if (from === 0) return res;
    const all = () => { known.delete(names[from]!); return go(0); };
    if (res.status === 409) return isUnknown(await res.clone().text().catch(() => "")) ? all() : res;
    // Whoever had to wait for a turn hears of it in the stream, which has begun by then: as its first event.
    const stream = res.ok && res.body && res.headers.get("content-type")?.startsWith("text/event-stream");
    return stream ? new Response(checked(res.body!, all), { status: res.status, statusText: res.statusText, headers: res.headers }) : res;
  }

  private doubt(): void { this.plain = true; if (++this.failed >= 3 && !this.off) this.off = this.doubted = true; }

  /** Whether requests can be packed, said by every answer of the server. */
  private hear(res: Response): void {
    if (this.memory.pack === "no") return;
    const how = res.headers.get("accept-encoding") ?? "";
    this.memory.pack = /\bzstd\b/.test(how) && typeof zlib.zstdCompress === "function" ? "zstd" : /\bgzip\b/.test(how) ? "gzip" : undefined;
  }
  private async ask(fetch: Fetch, url: string, init: RequestInit): Promise<void> {
    try {
      const late = AbortSignal.timeout(2000), key = new Headers(init.headers).get("authorization");
      const res = await fetch(url.replace(/chat\/completions$/, "models"), { headers: key ? { authorization: key } : {}, signal: init.signal ? AbortSignal.any([init.signal, late]) : late });
      this.hear(res);
      await res.arrayBuffer(); // so that the connection can be used again
    } catch { /* then it isn't packed */ }
  }

  private learn(res: Response, names: string[]): void {
    this.failed = 0;
    const known = this.memory.names, name = res.headers.get("x-thread");
    if (name === null) {
      // It may only have had no room for this one; a server that never remembers anything is an old one.
      if (known.size === 0) this.off = true;
      return;
    }
    if (name !== names.at(-1)) { this.off = true; return; }
    // Every beginning of what it has it has too: for a branch, or when the last messages change.
    for (const n of names) { known.delete(n); known.add(n); }
    for (const n of known) { if (known.size <= NAMES) break; known.delete(n); }
  }
}

/** The stream as it is, or that of `all` if its first event says that the server doesn't have the beginning. */
function checked(body: ReadableStream<Uint8Array>, all: () => Promise<Response>): ReadableStream<Uint8Array> {
  let reader = body.getReader(), text = "", begun = false;
  const words = new TextDecoder(), held: Uint8Array[] = [];
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      for (;;) {
        const { done, value } = await reader.read();
        if (begun) { if (done) c.close(); else c.enqueue(value); return; }
        if (value) { held.push(value); text += words.decode(value, { stream: true }); }
        const event = /^data:(.*)\n/m.exec(text);
        if (event && isUnknown(event[1]!)) {
          begun = true;
          void reader.cancel().catch(() => {});
          const res = await all();
          if (res.ok && res.body) { reader = res.body.getReader(); continue; }
          const said = await res.text();
          c.enqueue(new TextEncoder().encode(`data: ${errorIn(said) ? JSON.stringify(JSON.parse(said)) : JSON.stringify({ error: { message: `The server answered with ${res.status}.` } })}\n\n`));
          c.close();
          return;
        }
        // Half an event waits for the rest; comments that only say that it takes longer go on.
        if (!event && !done && /^data/m.test(text)) continue;
        begun = event !== null;
        const some = held.length > 0;
        for (const h of held.splice(0)) c.enqueue(h);
        if (done) { c.close(); return; }
        if (some) return;
      }
    },
    cancel: (why) => reader.cancel(why),
  });
}
