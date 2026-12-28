// What the pages that have the session open know, and what they still have to be told. Without a page it only remembers what isn't
// in the session's file yet. Nothing here waits for anything: pi calls it while an answer is written.

import { asSent, imageIn, Mapping, type Mark, type Entry, type Message, type Result } from "./items.ts";
import { fit, isPlain, OUT_BYTES, oneLine, plain, PART_BYTES, sizeOf, SNAP_BYTES, TEXT_BYTES, type Item, type ItemOf, type Said, type Source } from "./protocol.ts";
import { Hider, hideSecrets } from "./secrets.ts";

/** How often pages are told what was written, and what a running command says. */
const EVERY = 100, TOOL_EVERY = 400;
/** Of what a tool said, as much is looked through for secrets. */
const LOOK = 64_000;
/** And of a file or a change, of which only the beginning is shown: there can be hundreds. A key that begins there ends in it. */
const LOOK_AHEAD = 4 * OUT_BYTES;

interface Streaming { item: ItemOf<"text"> | ItemOf<"thinking">; hider: Hider; waiting: string[]; bytes: number; full: boolean }
/** A call that is being written: its place in the message, and the end of its text without secrets. */
interface Draft { m: Message; i: number; dirty: boolean; told: number; hider: Hider; seen: string; head: string; text: string; cut: boolean }
/** Of a text that is being written, about this much of the end is sent each time. */
const DRAFT = 2500;
interface Running { result?: Result; dirty: boolean; told: number }

export interface FeedOptions {
  say: (m: Said) => void;
  /** The entries of the session's branch, the oldest first. */
  branch: () => readonly Entry[];
  /** What is hidden wherever it is, besides what looks secret. */
  secrets: () => readonly string[];
  ms?: Map<string, number>;
  questions?: ItemOf<"question">[];
}

/** Most characters of a question's title, of its text and of an option, and most options: what the server passes on. */
const ASKED = { title: 1000, text: 8000, option: 1000, options: 100 };
/** Whether a page would show all of a question, as it is in pi. If anything is hidden, cut or cleaned, nobody can say yes to it from
 * there: what was left out may be the part that counts. */
export function isWhole(q: Pick<ItemOf<"question">, "title" | "text" | "options">, secrets: readonly string[]): boolean {
  const same = (s: string, most: number) => s.length <= most && isPlain(s) && hideSecrets(s, secrets) === s;
  return same(q.title, ASKED.title) && same(q.text, ASKED.text) && q.options.length <= ASKED.options && q.options.every((o) => same(o, ASKED.option));
}

/** An item as it leaves the computer: without secrets, and not too big. */
export function seal(item: Item, secrets: readonly string[]): Item {
  const hide = (s: string) => hideSecrets(s, secrets);
  const short = (s: string, most: number) => { const t = hide(plain(s.slice(0, most * 2))); return t.length > most ? `${t.slice(0, most - 1)}…` : t; };
  switch (item.kind) {
    case "user": case "text": case "thinking": case "note": { const t = fit(hide(item.text.slice(0, TEXT_BYTES * 2)), TEXT_BYTES); return { ...item, text: t.text, ...("typed" in item && item.typed ? { typed: fit(hide(item.typed), OUT_BYTES).text } : {}), ...("files" in item && item.files ? { files: item.files.map(hide) } : {}), ...(t.cut || item.text.length > TEXT_BYTES * 2 ? { cut: true } : {}) }; }
    case "question": {
      const there = item.there || !isWhole(item, secrets);
      return {
        ...item, title: short(item.title, ASKED.title), text: short(item.text, ASKED.text), ...(there ? { there, options: [], input: false } : {}),
        ...(item.answer === undefined ? {} : { answer: short(item.answer, 1000) }),
      };
    }
    case "tool": {
      const out: ItemOf<"tool"> = { ...item, name: oneLine(item.name, 100), what: short(item.what, 4000) };
      if (item.out !== undefined) {
        // The end says how it went; of a patch and of a file the beginning says what it's about.
        const end = (item.tool !== "edit" && item.tool !== "write") || item.state === "error" || item.writing === true;
        const near = end ? item.out.slice(-LOOK) : item.out.slice(0, LOOK_AHEAD);
        const t = fit(hide(headless(near)), OUT_BYTES, end);
        // A whole line to begin with.
        const line = t.cut && end ? t.text.indexOf("\n") + 1 : 0;
        out.out = line > 0 && line < 400 ? t.text.slice(line) : t.text;
        if (t.cut || near !== item.out) out.cut = true;
      }
      if (item.results) out.results = item.results.map((r): Source => ({ ...r, title: hide(r.title), url: hide(r.url), ...(r.text ? { text: hide(r.text) } : {}) }));
      if (item.page) out.page = { url: hide(item.page.url), title: hide(item.page.title) };
      return out;
    }
  }
}
/** The end of a private key whose beginning was cut off. */
export const headless = (s: string): string => {
  const end = s.search(/-----END [A-Z0-9 ]{0,40}PRIVATE KEY/);
  return end < 0 || s.slice(0, end).includes("-----BEGIN") ? s : `[hidden]\n${s.slice(end)}`;
};

export class Feed {
  readonly ms: Map<string, number>;
  readonly questions: ItemOf<"question">[];
  private readonly o: FeedOptions;
  private map: Mapping;
  private readonly viewers = new Set<string>();
  /** The items as pages have them, in order; only while there is a page. */
  private readonly items = new Map<string, Item>();
  private readonly writing = new Map<string, Streaming>();
  private readonly running = new Map<string, Running>();
  private readonly drafts = new Map<string, Draft>();
  /** Messages that aren't in the file yet: pi writes them down after it told us. */
  private late: Message[] = [];
  private current: Message | undefined;
  private readonly begun = new Map<string, number>();
  private lastEntry = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;

  constructor(o: FeedOptions) { this.o = o; this.ms = o.ms ?? new Map(); this.questions = o.questions ?? []; this.map = new Mapping(this.ms); }

  get open(): boolean { return this.viewers.size > 0; }

  /** A picture of the conversation: what the model saw. */
  picture(item: string, n: number): Buffer | undefined { return imageIn([...this.o.branch().flatMap((e) => (e.type === "message" && e.message ? [e.message] : [])), ...this.late], item, n); }

  // ---- pages ----

  view(viewer: string): void {
    if (!this.open) this.build();
    else this.flush();
    this.viewers.add(viewer);
    this.snap(viewer);
  }
  unview(viewer: string): void { if (this.viewers.delete(viewer) && !this.open) this.forget(); }
  /** The connection is gone, and with it every page. */
  close(): void { this.viewers.clear(); this.forget(); }
  /** All over again, for every page: another branch, or too much was waiting. */
  again(): void {
    if (!this.open) return;
    this.build();
    for (const v of this.viewers) this.snap(v);
  }
  private forget(): void { this.items.clear(); this.writing.clear(); this.drafts.clear(); clearTimeout(this.timer); this.timer = undefined; }

  private snap(to: string): void {
    // As many of the newest as go in, sent with the oldest first.
    let all = [...this.items.values()], sizes = all.map((i) => sizeOf(i) + 1);
    // What was said counts more than what is in the files.
    if (sizes.reduce((a, b) => a + b, 0) > SNAP_BYTES) { all = all.map((i) => { if (i.kind !== "tool" || i.tool !== "write" || i.state !== "ok") return i; const { out: _, cut: __, ...rest } = i; return rest; }); sizes = all.map((i) => sizeOf(i) + 1); }
    let from = all.length, bytes = 0;
    while (from > 0 && bytes + sizes[from - 1]! <= SNAP_BYTES) bytes += sizes[--from]!;
    const more = from > 0;
    for (let n = 0; ; n++) {
      let end = from, size = 0;
      while (end < all.length && (end === from || size + sizes[end]! <= PART_BYTES)) size += sizes[end++]!;
      const last = end >= all.length;
      this.o.say({ t: "snap", to, n, items: all.slice(from, end), more, last });
      from = end;
      if (last) break;
    }
  }

  /** Everything from the session itself, and what isn't in it yet. */
  private build(): void {
    this.forget();
    const map = (this.map = new Mapping(this.ms)), raw: Item[] = [], entries = this.o.branch();
    const place = new Map<string, number>();
    const put = (items: Item[]) => { for (const i of items) { const at = place.get(i.id); if (at === undefined) { place.set(i.id, raw.length); raw.push(i); } else raw[at] = i; } };
    for (const e of entries) put(map.entry(e));
    this.lastEntry = entries.at(-1)?.id ?? "";
    const written = new Set(entries.map((e) => e.message));
    this.late = this.late.filter((m) => !written.has(m));
    for (const m of this.late) put(map.message(m).filter((i) => i.kind === "tool" || !place.has(i.id)));
    const now = this.current;
    if (now) put(map.message(now));
    for (const [call, r] of this.running) { const i = r.result && map.tool(call, r.result, "running"); if (i) put([i]); }
    const secrets = this.o.secrets();
    // Questions aren't in the file. They go where they were asked.
    let q = 0;
    const questions = this.questions;
    for (const item of raw) {
      while (q < questions.length && questions[q]!.at < item.at) this.put(questions[q++]!, secrets);
      this.put(this.settled(item), secrets);
    }
    while (q < questions.length) this.put(questions[q++]!, secrets);
    if (now) this.resume(now);
  }
  private put(item: Item, secrets: readonly string[]): void { this.items.set(item.id, seal(item, secrets)); }

  /** A call that nothing runs any more can't be running. */
  private settled(item: Item): Item {
    if (item.kind !== "tool" || item.state !== "running") return item;
    for (const call of this.running.keys()) if (this.map.idOf(call) === item.id) return item;
    const now = this.current?.timestamp;
    return this.busy && now !== undefined && item.at === now ? item : this.busy && this.late.some((m) => m.timestamp === item.at) ? item : { ...item, state: "error" };
  }

  /** The text that is written right now goes on from where it is. */
  private resume(m: Message): void {
    const i = Array.isArray(m.content) ? m.content.length - 1 : -1, id = `a${m.timestamp ?? 0}.${i}`, item = this.items.get(id);
    if (item?.kind === "tool") {
      const s = this.sketch(this.draft(id, m, i));
      if (s) this.items.set(id, s);
      return;
    }
    if (!item || (item.kind !== "text" && item.kind !== "thinking") || this.ms.has(id)) return;
    const b = (m.content as Record<string, unknown>[])[i]!, raw = String(b.text ?? b.thinking ?? "");
    const s = this.write({ ...item, text: "", open: true });
    s.waiting.push(raw);
    this.release(s, false);
  }

  // ---- what happens ----

  /** pi works, or it's done with everything. */
  working(on: boolean): void {
    this.busy = on;
    if (on) return;
    this.running.clear();
    this.current = undefined;
    this.sync();
    if (this.open) for (const item of this.items.values()) { const s = this.settled(item); if (s !== item) this.tell(s); }
  }

  /** What was added to the session that no event has told in full. */
  sync(): void {
    if (!this.open) { this.late = []; return; }
    const entries = this.o.branch();
    let from = entries.length;
    while (from > 0 && entries[from - 1]!.id !== this.lastEntry) from--;
    // Our place isn't on this branch: another one.
    if (from === 0 && this.lastEntry !== "" && entries.length > 0) { this.again(); return; }
    for (const e of entries.slice(from)) { this.late = this.late.filter((m) => m !== e.message); this.upsert(this.map.entry(e)); }
    this.lastEntry = entries.at(-1)?.id ?? "";
  }

  begin(m: Message, sent?: Pick<Mark, "typed" | "files">): void {
    if (m.role === "assistant") { this.current = m; return; }
    if (this.open && m.role !== "toolResult" && m.role !== "custom") this.upsert(this.map.message(m).map((i) => (sent && i.kind === "user" ? asSent(i, sent) : i)));
  }

  /** A piece of an answer. The one thing that happens hundreds of times a second. */
  update(m: Message, e: { type: string; contentIndex?: number; delta?: string; toolCall?: unknown }): void {
    this.current = m;
    const i = e.contentIndex;
    if (i === undefined) return;
    // The answer begins anew, as HIC was away in the middle of it (outage.ts).
    if (i === 0 && e.type.endsWith("_start") && this.part >= 0) this.anew(m);
    // pi says that a part is over only when the whole answer is. But once the next one is written, it is.
    if (i !== this.part) { this.over(m, i); this.part = i; }
    if (e.type === "thinking_start") this.begun.set(`a${m.timestamp ?? 0}.${i}`, Date.now());
    if (e.type === "thinking_end") this.time(`a${m.timestamp ?? 0}.${i}`);
    if (!this.open) return;
    const at = m.timestamp ?? 0, id = `a${at}.${i}`;
    switch (e.type) {
      case "text_delta": case "thinking_delta": {
        let s = this.writing.get(id);
        if (!s) {
          const b = (m.content as Record<string, unknown>[])[i], text = String(b?.text ?? b?.thinking ?? "");
          if (!text.trim()) return;
          // It was over and goes on after all: with what it had.
          const more = this.items.has(id);
          s = this.write({ kind: e.type === "text_delta" ? "text" : "thinking", id, at, text: "", open: true });
          s.waiting.push(text);
          if (more) { this.release(s, false); if (e.type === "thinking_delta") this.begun.set(id, Date.now() - (this.ms.get(id) ?? 0)); }
          this.o.say({ t: "item", item: { ...s.item } });
        } else s.waiting.push(e.delta ?? "");
        this.later(EVERY);
        break;
      }
      case "toolcall_start": case "toolcall_delta": {
        this.draft(id, m, i).dirty = true;
        this.later(EVERY);
        break;
      }
      case "text_end": case "thinking_end": case "toolcall_end": {
        const b = (m.content as Record<string, unknown>[])[i], item = b && this.map.block(b, i, at);
        this.writing.delete(id);
        this.drafts.delete(id);
        if (item) this.upsert([item]);
      }
    }
  }
  private anew(m: Message): void {
    const mine = `a${m.timestamp ?? 0}.`;
    for (const all of [this.begun, this.writing, this.drafts, this.ms]) for (const id of [...all.keys()]) if (id.startsWith(mine)) all.delete(id);
    this.part = -1;
    this.again();
  }
  /** The part of the answer that is written now. */
  private part = -1;
  /** All parts but this one are over, for now. */
  private over(m: Message, now: number): void {
    const at = m.timestamp ?? 0, mine = `a${at}.`;
    for (const id of [...this.begun.keys()]) if (id !== `${mine}${now}`) this.time(id);
    for (const id of [...this.writing.keys(), ...this.drafts.keys()]) {
      if (id === `${mine}${now}` || !id.startsWith(mine)) continue;
      const i = Number(id.slice(mine.length)), b = (m.content as Record<string, unknown>[])[i], item = b && this.map.block(b, i, at);
      this.writing.delete(id);
      this.drafts.delete(id);
      if (item) this.upsert([item]);
    }
  }
  private draft(id: string, m: Message, i: number): Draft {
    let d = this.drafts.get(id);
    if (!d) this.drafts.set(id, (d = { m, i, dirty: false, told: 0, hider: new Hider(this.o.secrets()), seen: "", head: "", text: "", cut: false }));
    d.m = m;
    return d;
  }
  /** What a page is told of a call that is being written. */
  private sketch(d: Draft): Item | undefined {
    const b = (d.m.content as Record<string, unknown>[])[d.i], now = b && this.map.draft(b, d.i, d.m.timestamp ?? 0);
    if (!now) return undefined;
    if (!now.text.startsWith(d.seen)) Object.assign(d, { hider: new Hider(this.o.secrets()), seen: "", head: "", text: "", cut: false });
    // In pieces, as it comes: what could still become a secret waits, and one that began before the end is known.
    const more = plain(d.hider.push(now.text.slice(d.seen.length)));
    d.seen = now.text;
    if (d.head.length < 300) d.head = (d.head + more).slice(0, 300);
    d.text += more;
    if (d.text.length > DRAFT * 2) { const from = d.text.length - DRAFT, line = d.text.indexOf("\n", from); d.text = d.text.slice(line < 0 || line > from + 400 ? from : line + 1); d.cut = true; }
    const item = now.item;
    if (item.tool === "run") item.what = d.head.trimStart().split("\n")[0]!;
    if (d.text.trim()) item.out = d.text;
    return seal(d.cut ? { ...item, cut: true } : item, this.o.secrets());
  }
  private time(id: string): void {
    const since = this.begun.get(id);
    if (since === undefined) return;
    this.begun.delete(id);
    this.keep(id, Date.now() - since);
  }
  private keep(id: string, ms: number): void {
    this.ms.set(id, ms);
    if (this.ms.size > 4000) this.ms.delete(this.ms.keys().next().value!);
  }

  end(m: Message): void {
    // One of an extension's gets another time in the session's file, by which it's known. It's there in a moment.
    if (m.role === "custom") { setTimeout(() => { try { this.sync(); } catch { /* the session is over */ } }, 0).unref?.(); return; }
    if (m.role === "assistant") { this.current = undefined; this.begun.clear(); this.drafts.clear(); this.part = -1; }
    if (m.role === "toolResult") this.running.delete(String(m.toolCallId));
    this.late.push(m);
    if (this.late.length > 200) this.late.shift();
    if (!this.open) return;
    for (const id of this.writing.keys()) if (id.startsWith(`a${m.timestamp ?? 0}.`)) this.writing.delete(id);
    // A user's message was told when it began; another time it would be one from pi.
    if (m.role !== "user") this.upsert(this.map.message(m));
  }

  toolBegin(call: string): void { this.running.set(call, { dirty: false, told: 0 }); }
  toolUpdate(call: string, result: Result): void {
    const r = this.running.get(call);
    if (!r) return;
    r.result = result;
    r.dirty = true;
    if (this.open) this.later(EVERY);
  }
  toolEnd(call: string, result: Result, failed: boolean, ms: number | undefined): void {
    this.running.delete(call);
    const id = this.map.idOf(call) ?? this.idBefore(call);
    if (id && ms !== undefined) this.keep(id, ms);
    if (!this.open) return;
    const item = this.map.tool(call, result, failed ? "error" : "ok");
    if (item) this.upsert([item]);
  }
  /** The item of a call. */
  itemOf(call: string): string | undefined { return this.map.idOf(call) ?? this.idBefore(call); }
  /** The item of a call that no page has seen: found among the messages that came before. */
  private idBefore(call: string): string | undefined {
    for (let k = this.late.length - 1; k >= 0; k--) {
      const m = this.late[k]!, i = Array.isArray(m.content) ? m.content.findIndex((b) => b?.type === "toolCall" && b.id === call) : -1;
      if (i >= 0) return `a${m.timestamp ?? 0}.${i}`;
    }
    return undefined;
  }

  question(item: ItemOf<"question">): void {
    const at = this.questions.findIndex((q) => q.id === item.id);
    if (at < 0) { this.questions.push(item); if (this.questions.length > 200) this.questions.shift(); } else this.questions[at] = item;
    if (this.open) this.upsert([item]);
  }

  // ---- telling ----

  private upsert(items: Item[]): void {
    for (const item of items) {
      const was = this.items.get(item.id);
      // The file has the message without where it came from, if it was told live already.
      const sealed = seal(was?.kind === "user" && item.kind === "user" && was.from === "hic" && item.from !== "hic" ? { ...was, images: item.images } : item, this.o.secrets());
      if (was?.kind === "tool" && sealed.kind === "tool" && was.state !== "running" && sealed.state === "running") continue;
      this.tell(sealed);
    }
  }
  private tell(item: Item): void {
    const was = this.items.get(item.id);
    if (was && JSON.stringify(was) === JSON.stringify(item)) return;
    this.items.set(item.id, item);
    // In the order it happened: what was written before goes first.
    this.flush();
    this.o.say({ t: "item", item });
  }

  private write(item: Streaming["item"]): Streaming {
    const s: Streaming = { item, hider: new Hider(this.o.secrets()), waiting: [], bytes: 0, full: false };
    this.items.set(item.id, item);
    this.writing.set(item.id, s);
    return s;
  }
  private release(s: Streaming, tell: boolean): void {
    if (s.waiting.length === 0 || s.full) return;
    let text = s.hider.push(s.waiting.join(""));
    s.waiting = [];
    if (text === "") return;
    const t = fit(text, Math.max(0, TEXT_BYTES - s.bytes));
    text = t.text;
    s.bytes += Buffer.byteLength(JSON.stringify(text)) - 2;
    if (t.cut) { s.full = true; s.item.cut = true; }
    s.item.text += text;
    if (tell && text) this.o.say({ t: "add", id: s.item.id, text });
  }
  private later(ms: number): void {
    this.timer ??= setTimeout(() => { this.timer = undefined; try { this.flush(); } catch { this.close(); } }, ms);
    this.timer.unref?.();
  }
  private flush(): void {
    if (!this.open) return;
    for (const s of this.writing.values()) this.release(s, true);
    const now = Date.now();
    let soon = false;
    for (const d of this.drafts.values()) {
      if (!d.dirty) continue;
      if (now - d.told < TOOL_EVERY) { soon = true; continue; }
      d.dirty = false;
      d.told = now;
      const item = this.sketch(d);
      if (!item) continue;
      this.items.set(item.id, item);
      this.o.say({ t: "item", item });
    }
    for (const [call, r] of this.running) {
      if (!r.dirty || !r.result) continue;
      if (now - r.told < TOOL_EVERY) { soon = true; continue; }
      r.dirty = false;
      r.told = now;
      const item = this.map.tool(call, r.result, "running");
      if (!item) continue;
      const sealed = seal(item, this.o.secrets());
      this.items.set(sealed.id, sealed);
      this.o.say({ t: "item", item: sealed });
    }
    if (soon) this.later(TOOL_EVERY / 2);
  }
}
