// Only what's new goes to a node (INF-15). A node remembers conversations for a while, each under a name made of its
// messages (docs/node-api.md, "Sending only what's new"). Here is which names a node should still know: names and sizes,
// never content. When it doesn't know one after all, it says so before anything runs, and gets everything once.
//
// Whoever asks has names of their own: the web chat's messages have a picture's id in place of the picture, and a program may
// have written its JSON in another way than this server does. So each name here leads to the node's name for the same.

import { createHash } from "node:crypto";

type Json = Record<string, any>;

/** The name of a conversation without messages. */
export const START = createHash("sha256").update("inference-thread-v1").digest();
/** The name after one more message: its JSON, byte for byte as it is sent. */
export const next = (before: Uint8Array, message: string | Uint8Array): Buffer => createHash("sha256").update(before).update(message).digest();

/** A person at a node. Nobody can choose it, and the node doesn't learn who it is. */
export const scopeOf = (person: string): string => createHash("sha256").update(`inference-scope:${person}`).digest("hex").slice(0, 32);

export const UNKNOWN = "thread_unknown";
/** What the server itself says when nobody has the earlier messages. */
export const NOT_KNOWN = { code: UNKNOWN, type: "invalid_request_error", message: "This conversation isn't remembered (any more). Send all of its messages.", param: "thread.base" };

/** How much a conversation is, up to some message. */
export interface Size { messages: number; bytes: number; chars: number; images: number }
const NOTHING: Size = { messages: 0, bytes: 0, chars: 0, images: 0 };

interface Entry extends Size { node: Buffer; at: number }

const MAX_KNOWN = 10_000;
/** Said to be unknown this much earlier than the node forgets it. */
const EARLY_MS = 10_000;

/** The names one node should know. */
export class Known {
  /** How long the node remembers. */
  ttlMs = 0;
  /** The least recently used first. */
  private readonly all = new Map<string, Entry>();

  constructor(private readonly clock = () => performance.now()) {}

  get(scope: string, name: Buffer): Entry | null {
    const key = scope + name.toString("base64");
    const e = this.all.get(key);
    if (!e) return null;
    if (this.clock() - e.at < Math.max(this.ttlMs - EARLY_MS, this.ttlMs / 2)) return e;
    this.all.delete(key);
    return null;
  }

  put(scope: string, name: Buffer, e: Omit<Entry, "at">) {
    const key = scope + name.toString("base64");
    this.all.delete(key);
    this.all.set(key, { ...e, at: this.clock() });
    if (this.all.size > MAX_KNOWN) this.all.delete(this.all.keys().next().value!);
  }

  forget(scope: string, name: Buffer) {
    this.all.delete(scope + name.toString("base64"));
  }

  clear() {
    this.all.clear();
  }

  get size(): number {
    return this.all.size;
  }
}

/** Reads pictures by their ids; `done` once they were sent. */
export type Pictures = (ids: string[], signal: AbortSignal) => Promise<{ get: (id: string) => string; done: () => void }>;
/** What stands for a picture's data until it's sent. */
export const pictureRef = (id: string) => `picture:${id}`;
const REF = /^(data:[^,]{1,60};base64,)picture:([A-Za-z0-9]{1,64})$/;

interface Message {
  /** What the node gets; null: with the pictures put in first. */
  json: string | null;
  message: Json;
  pictures: string[];
  user: boolean;
}

// For replies that end without the node's numbers, and to choose a node.
const CHARS_PER_TOKEN = 4;
const IMAGE_TOKENS = 1000;

/** The characters in a piece of a reply, or in a message. */
export function lengthOf(m: Json | undefined): number {
  const text = (s: unknown) => (typeof s === "string" ? s.length : 0);
  const calls = Array.isArray(m?.tool_calls) ? (m.tool_calls as Json[]) : [];
  return text(m?.content) + text(m?.reasoning_content) + calls.reduce((n, c) => n + text(c?.function?.name) + text(c?.function?.arguments), 0);
}
export const tokensIn = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN);

/** What a node is sent: the messages after `from` (all of them, if there is none), and what it calls the whole of them. */
export interface Load { json: string; from: Buffer | null; name: Buffer; done: () => void; keep: (known: Known) => void }

/** The conversation of one request: its messages, or those after the ones that only a node has. */
export class Talk {
  /** Everything else in the request. */
  readonly fields: Json;
  /** Whether a node remembers it now, so that `name` can be gone on from. While it waits for its turn: whether one probably will. */
  kept = false;
  private messages: Message[];
  /** After each message; the first: before all of them. */
  private readonly names: Buffer[];
  private readonly sizes: Size[];
  private readonly scope: string | null;
  private readonly tools: number;
  /** The node's name for it, once it's there. */
  private there: Buffer | null = null;
  private readonly o: { person?: string; base?: Buffer; pictures?: Pictures };

  constructor(body: Json, o: {
    /** Whose it is. Without it nothing is remembered. */
    person?: string;
    /** The messages as the caller sent them, if that's what they make names of. */
    raw?: Uint8Array[];
    /** The messages come after those with this name, which are so much. */
    base?: { name: Buffer; size: Size };
    /** Messages have pictures by id. */
    pictures?: Pictures;
  } = {}) {
    const { messages, ...fields } = body;
    this.o = { person: o.person, base: o.base?.name, pictures: o.pictures }; // not `raw`: it holds on to the whole body
    this.fields = fields;
    this.scope = o.person === undefined ? null : knownAs(o.person, !!o.pictures);
    this.tools = fields.tools ? JSON.stringify(fields.tools).length : 0;
    this.names = [o.base?.name ?? START];
    this.sizes = [o.base?.size ?? NOTHING];
    this.messages = ((messages ?? []) as Json[]).map((m, i) => {
      const parts = Array.isArray(m.content) ? (m.content as Json[]) : [];
      const pictures = o.pictures ? parts.map(refOf).filter((id) => id !== null) : [];
      const json = JSON.stringify(m);
      const before = this.sizes[i]!;
      const texts = parts.filter((p) => p.type === "text").reduce((n, p) => n + String(p.text ?? "").length, 0);
      if (this.scope) this.names.push(next(this.names[i]!, o.raw?.[i] ?? json));
      this.sizes.push({
        messages: before.messages + 1, bytes: before.bytes + Buffer.byteLength(json) + 1,
        chars: before.chars + lengthOf(m) + texts + 16, // what stands around each message
        images: before.images + parts.filter((p) => p.type !== "text").length,
      });
      return { json: pictures.length ? null : json, message: pictures.length ? m : {}, pictures, user: m.role === "user" };
    });
  }

  get size(): Size {
    return this.sizes.at(-1)!;
  }
  /** What the caller can call it in a later request. */
  get name(): string {
    return this.names.at(-1)!.toString("hex");
  }
  /** About how many tokens the prompt has. */
  get tokens(): number {
    return tokensIn(this.tools + this.size.chars) + this.size.images * IMAGE_TOKENS;
  }
  /** Only a node that knows the beginning can take it. */
  get needs(): Buffer | null {
    return this.o.base ?? null;
  }

  /** Whether a node should have what this needs. */
  isKnownTo(known: Known): boolean {
    return this.scope !== null && known.get(this.scope, this.names[0]!) !== null;
  }

  /**
   * What to send to a node: what it doesn't know (`known`: null if it can't remember anything), or with `whole` all of it.
   * Null: it lacks the beginning, and so does this server.
   */
  async load(known: Known | null, whole: boolean, signal: AbortSignal): Promise<Load | null> {
    const scope = known && this.scope;
    let [from, at]: [Entry | null, number] = [null, 0];
    if (scope && !whole) {
      for (at = this.messages.length; at >= 0 && !(from = known.get(scope, this.names[at]!)); at--);
      at = Math.max(at, 0);
    }
    if (!from && this.o.base) return null;
    const list = this.messages.slice(at);
    const ids = list.flatMap((m) => m.pictures);
    const pictures = ids.length ? await this.o.pictures!(ids, signal) : null;
    try {
      const names = [from?.node ?? START];
      const json = list.map((m) => {
        const j = m.json ?? JSON.stringify({ ...m.message, content: (m.message.content as Json[]).map((p) => withPicture(p, pictures!.get)) });
        if (scope) names.push(next(names.at(-1)!, j));
        return j;
      }).join(",");
      const name = names.at(-1)!;
      const keep = (known: Known) => {
        if (!scope) return;
        this.there = name;
        // Where someone may go on: at the end, and before each of the person's messages, should they write it anew.
        const places = [...names.keys()].filter((i) => i > 0 && (at + i === this.messages.length || this.messages[at + i]!.user)).slice(-64);
        if (from) known.put(scope, this.names[at]!, from);
        for (const i of places) known.put(scope, this.names[at + i]!, { ...this.sizes[at + i]!, node: names[i]! });
      };
      return { json, from: from?.node ?? null, name, keep, done: () => pictures?.done() };
    } catch (err) {
      pictures?.done();
      throw err;
    }
  }

  /** The node didn't know what this began with, after all. */
  lost(known: Known, from: Buffer) {
    if (this.scope) for (const n of this.names) if (known.get(this.scope, n)?.node.equals(from)) known.forget(this.scope, n);
  }

  /** The node still has it, as of now. */
  touch(known: Known) {
    if (this.scope && this.there) known.put(this.scope, this.names.at(-1)!, { ...this.size, node: this.there });
  }

  /** The `thread` for a request that goes on with the reply. */
  get thread(): { scope: string; base: string } | undefined {
    return this.there && this.o.person !== undefined ? { scope: scopeOf(this.o.person), base: this.there.toString("hex") } : undefined;
  }
  get nodeScope(): string | null {
    return this.o.person === undefined ? null : scopeOf(this.o.person);
  }

  /** It's being answered: nobody will need the messages again. */
  free() {
    this.messages = [];
  }
}

/** Where a person's names are looked up. Those of the web chats, with ids of pictures in them, aren't for programs. */
export const knownAs = (person: string, chats = false): string => `${scopeOf(person)}${chats ? "w" : "p"}`;

const urlOf = (p: Json): string => (p?.type === "image_url" && typeof p.image_url?.url === "string" ? p.image_url.url : "");
const refOf = (p: Json): string | null => REF.exec(urlOf(p).slice(0, 200))?.[2] ?? null;
function withPicture(p: Json, get: (id: string) => string): Json {
  const m = REF.exec(urlOf(p).slice(0, 200));
  return m ? { ...p, image_url: { ...p.image_url, url: m[1]! + get(m[2]!) } } : p;
}
