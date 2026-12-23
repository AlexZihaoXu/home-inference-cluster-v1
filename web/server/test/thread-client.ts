// A program's side of "Sending only what's new" (docs/api.md): a `fetch` that sends the server only the messages it doesn't
// have. To put into an OpenAI client, or to begin with when writing another. It needs nothing but Node's own modules.

import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

type Json = Record<string, any>;
type Fetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

const START = createHash("sha256").update("inference-thread-v1").digest();
const next = (before: Buffer, message: string) => createHash("sha256").update(before).update(message).digest();

/** The names of a conversation: after no message, after the first, … Each message is its JSON, as it will be sent. */
export function namesOf(messages: string[]): string[] {
  const names = [START];
  for (const m of messages) names.push(next(names.at(-1)!, m));
  return names.map((n) => n.toString("hex"));
}

export function onlyWhatsNew(fetch: Fetch = globalThis.fetch): Fetch {
  /** What the server said it has, the newest last. */
  const known = new Set<string>();
  let gzip = false;

  return async (url, init) => {
    if (!String(url).endsWith("/chat/completions") || typeof init?.body !== "string") return fetch(url, init);
    const { messages, ...rest } = JSON.parse(init.body) as Json;
    const raw = (messages as Json[]).map((m) => JSON.stringify(m));
    const names = namesOf(raw);

    const send = async (from: number) => {
      const fields = JSON.stringify({ ...rest, thread: from ? { base: names[from] } : {} });
      const body = `${fields.slice(0, -1)},"messages":[${raw.slice(from).join(",")}]}`;
      const headers = new Headers(init.headers);
      if (gzip) headers.set("Content-Encoding", "gzip");
      const res = await fetch(url, { ...init, headers, body: gzip ? gzipSync(body) : body });
      gzip = /\bgzip\b/.test(res.headers.get("accept-encoding") ?? "");
      return res;
    };

    /** The server has this conversation now, if it says so. */
    const learn = (res: Response) => {
      const name = res.headers.get("x-thread");
      if (name === null || name !== names.at(-1)) return res;
      known.delete(name);
      known.add(name);
      if (known.size > 1000) known.delete(known.values().next().value!);
      return res;
    };

    // The longest beginning the server has.
    let from = names.length - 1;
    while (from > 0 && !known.has(names[from]!)) from--;
    const res = learn(await send(from));
    if (from === 0) return res;
    const all = async () => {
      known.delete(names[from]!);
      return learn(await send(0)); // everything, once
    };
    if (res.status === 409) return isUnknown(await res.clone().text()) ? all() : res;
    // Whoever had to wait for a turn hears of it in the stream, which has begun by then: as its first event.
    const isStream = res.ok && res.body && res.headers.get("content-type")?.startsWith("text/event-stream");
    return isStream ? new Response(streamOf(checked(res.body!, all)), { status: res.status, headers: res.headers }) : res;
  };
}

const streamOf = (it: AsyncGenerator<Uint8Array>) => new ReadableStream<Uint8Array>({
  async pull(c) {
    const { done, value } = await it.next();
    if (done) c.close();
    else c.enqueue(value);
  },
  cancel: () => void it.return(undefined),
});

function isUnknown(json: string): boolean {
  try {
    return (JSON.parse(json) as Json).error?.code === "thread_unknown";
  } catch {
    return false;
  }
}

/** The stream as it is, or that of `all` if its first event says that the server doesn't have the beginning. */
async function* checked(stream: ReadableStream<Uint8Array>, all: () => Promise<Response>): AsyncGenerator<Uint8Array> {
  const dec = new TextDecoder();
  let text = "";
  let held: Uint8Array[] = [];
  let begun = false;
  for await (const bytes of stream as unknown as AsyncIterable<Uint8Array>) {
    if (!begun) {
      held.push(bytes);
      text += dec.decode(bytes, { stream: true });
      const event = /^data:(.*)\n/m.exec(text);
      if (event && isUnknown(event[1]!)) {
        const res = await all();
        if (res.ok) yield* res.body as unknown as AsyncIterable<Uint8Array>;
        else yield new TextEncoder().encode(`data: ${await res.text()}\n\n`);
        return;
      }
      if (!event && /^data/m.test(text)) continue; // half an event
      begun = !!event;
      yield* held;
      held = [];
    } else yield bytes;
  }
  yield* held;
}
