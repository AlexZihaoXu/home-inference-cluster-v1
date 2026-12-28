// The tool `message`: the main agent and its helpers write to each other while they work. A message is read as one of the user's is, after a step (helpers.ts, and for
// the main agent mailbox.ts). Nothing here blocks: a question is only kept until it's answered, closed, or its receiver has ended, and whoever asked is told which.
// A helper with an open question that has nothing else to do waits without a place among those that work, until it's told something. All texts are in memory only.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { NEWS, type Post } from "../../hic-core/src/mailbox.ts";
import type { Entry } from "../../hic-core/src/items.ts";
import { oneLine } from "../../hic-core/src/protocol.ts";
import { blockView, drawnBefore, type Theme } from "../../hic-core/src/view.ts";
import { isOver, type Helper, type Helpers } from "./helpers.ts";
import * as look from "./look.ts";
import * as tell from "./tell.ts";

export const NAME = "message";
/** Characters of one; open questions of one agent; messages between two without any other work of theirs; and those of a helper for one task. */
export const LONG = 4000, OPEN = 5, PAIR = 6, ALL = 40;
/** Closed ones that are still known, so that whoever answers one late is told what became of it. */
const KEPT = 200;
/** What the main agent is reminded with. */
const REMINDER = "hic-message";

export type Who = "main" | Helper;
/** How a question ended: with a reply, closed by whoever was asked, taken back, or without anything. */
export type End = "replied" | "answered" | "not_needed" | "withdrawn" | "none";
/** Why no reply comes. */
export type Why = "ended" | "failed" | "stopped" | "reload" | "ring";
export interface Question { id: string; from: Who; to: Who; text: string; /** pi's id of the call. */ call: string; /** The main agent has it. A helper has read all before it can end. */ read?: true; reminded?: true; /** Those who wait for each other in a circle were told so. */ ring?: true; end?: End }

interface Asked { to?: unknown; text?: unknown; needs_reply?: unknown; reply_to?: unknown; close?: unknown; interrupt?: unknown }
type Json = Record<string, any>;
type Result = { content: { type: "text"; text: string }[]; details?: unknown };
interface Settling { entries?: unknown[]; outcome?: string }

export interface LettersOptions {
  helpers: Helpers; post: (p: Post) => void;
  /** The main agent waits for helpers, and this one asks it something: it must be able to answer. */
  asked: (h: Helper) => void;
  /** The main agent has more for one that is over: that is a new task. */
  again: (h: Helper, text: string, call: string, c: unknown) => Promise<Result>;
  /** What is shown is different. */
  changed: (h: Helper) => void;
}

const word = (v: unknown, most = 60): string => (typeof v === "string" || typeof v === "number" ? oneLine(String(v), most) : "");
export const idOf = (w: Who): string => (w === "main" ? w : w.id);

export class Letters {
  /** This pi has the tool, and it's ours. */
  on = false;
  private readonly pi: ExtensionAPI;
  private readonly o: LettersOptions;
  private all: Question[] = [];
  private count = 0;
  /** The main agent is at work; and how many steps it took that weren't messages. */
  private works = false;
  private did = 0;
  private readonly pairs = new Map<string, { n: number; at: number }>();
  private readonly sent = new Map<Helper, number>();

  constructor(pi: ExtensionAPI, o: LettersOptions) { this.pi = pi; this.o = o; }

  get asked(): number { return this.count; }
  countFrom(n: number): void { this.count = Math.max(this.count, n); }
  /** The numbers that a session has already. */
  countIn(e: Entry): void {
    const d = (e.message?.details ?? {}) as { question?: unknown }, news = e.type === "custom_message" && e.customType === NEWS && typeof e.content === "string" ? [...e.content.matchAll(/\bquestion q(\d+)\b/gi)].map((m) => Number(m[1])) : [];
    this.countFrom(Math.max(0, Number(/^q(\d+)$/.exec(String(d.question))?.[1] ?? 0), ...news));
  }
  private open(f: (q: Question) => boolean): Question[] { return this.all.filter((q) => !q.end && f(q)); }
  /** pi's ids of the calls of one that wait for a reply. */
  waits(w: Who): string[] { return this.open((q) => q.from === w).map((q) => q.call); }
  /** The questions of the main agent that one leaves open. */
  owed(h: Helper): string[] { return this.open((q) => q.from === "main" && q.to === h).map((q) => q.id); }
  /** One that the main agent hasn't read. */
  get unread(): Helper | undefined { return this.open((q) => q.to === "main" && !q.read)[0]?.from as Helper | undefined; }

  // ---- the tool ----

  private readonly drawn = {
    renderCall: (a: Asked, theme: Theme, context: unknown) => blockView(look.messageCall(a as Json, (context as { expanded?: boolean } | undefined)?.expanded === true), theme, 0, false),
    renderResult: (r: Result & { isError?: boolean }, options: { expanded: boolean }, theme: Theme) => {
      const text = r.content[0]?.text ?? "", said = (r.details as { said?: unknown } | undefined)?.said;
      return blockView([null, ...(typeof said === "string" ? look.messageResult(said, options.expanded, text) : look.problem(text))], theme, 0);
    },
  };
  drawnBefore(): void { drawnBefore(this.pi, NAME, this.drawn); }
  /** Not if another package has a tool of this name. */
  begin(): void {
    if (this.pi.getAllTools().some((t) => t.name === NAME && t.description !== tell.MESSAGE_TOOL.description)) return;
    this.on = true;
    this.pi.registerTool({ ...tell.MESSAGE_TOOL, exposure: "model-only", ...this.drawn, execute: (call: string, a: Asked, _s: unknown, _u: unknown, c: unknown) => this.run("main", call, a, c) } as never);
  }
  close(): void { this.on = false; this.all = []; }
  /** The same for a helper. Not for a run beside the conversation, which nobody writes to, nor if the main agent doesn't have it. */
  toolOf(h: Helper): Json[] {
    return this.on && !h.aside && this.pi.getActiveTools().includes(NAME) ? [{ ...tell.MESSAGE_TOOL, execute: (call: string, a: Asked) => this.run(h, call, a) }] : [];
  }

  private async run(me: Who, call: string, a: Asked, c?: unknown): Promise<Result> {
    if (!this.on) throw new Error("Messages are off.");
    const to = word(a.to).toLowerCase(), text = typeof a.text === "string" ? a.text.trim() : "", close = word(a.close).toLowerCase(), re = word(a.reply_to);
    if (close && close !== "answered" && close !== "not_needed") throw new Error(tell.NO_CLOSE);
    if (text.length > LONG) throw new Error(tell.tooLong(text.length, LONG));
    if (re) return this.reply(me, call, re, to, text, close as "" | "answered" | "not_needed", a.needs_reply === true);
    if (to === "list") return this.say(tell.whoIsThere(me, this.o.helpers.running().filter((h) => !h.aside), me === "main" ? this.o.helpers.list().filter((h) => isOver(h) && this.o.helpers.hears(h)) : [], this.open((q) => q.from === me || q.to === me)), "list");
    if (close) throw new Error(tell.CLOSE_WHAT);
    const there = this.find(to, me);
    if (!text) throw new Error(tell.NO_TEXT);
    if (there === "main" && a.interrupt === true) throw new Error(tell.MAIN_STAYS);
    if (there !== "main" && isOver(there)) {
      if (me !== "main") throw new Error(tell.isOverFor(there));
      const r = await this.o.again(there, text, call, c);
      return { ...r, content: [{ type: "text", text: `${tell.asNewTask(there)} ${r.content[0]?.text ?? ""}` }], details: { said: `to ${there.id}: ${text}` } };
    }
    const asks = a.needs_reply === true;
    this.limit(me, there, asks);
    const q: Question | undefined = asks ? { id: `q${++this.count}`, from: me, to: there, text, call } : undefined;
    if (q) { this.all.push(q); if (this.all.length > KEPT) this.all = this.all.filter((x, i) => !x.end || i > KEPT / 2); }
    this.counted(me, there);
    let cut = false;
    if (there === "main") {
      const h = me as Helper;
      // (In words only when it goes: by then the one who asked may have ended.)
      this.o.post(q ? { id: h.id, said: "", text: "", now: () => { if (q.end) return undefined; q.read = true; return { said: look.wrote(h, "asks pi", text), text: tell.asksMain(h, q) }; } } : { id: h.id, said: look.wrote(h, "wrote to pi", text), text: tell.toMain(h, text) });
      if (q) this.o.asked(h);
    } else {
      const no = this.o.helpers.tell(there, text, me === "main" ? "model" : "helper", { ...(me === "main" ? {} : { by: me.id }), ...(q ? { asks: q.id } : me === "main" ? {} : { late: "said" as const }) });
      if (no) { if (q) { this.all.splice(this.all.indexOf(q), 1); this.count--; } throw new Error(no === "many" ? tell.unreadBy(there) : tell.isOverFor(there)); }
      cut = a.interrupt === true && this.o.helpers.interrupt(there);
    }
    this.shown(me, there);
    // A model may answer without naming the question.
    const owes = this.open((x) => x.from === there && x.to === me)[0];
    return this.say(tell.sent(me, there, q?.id, cut, this.works, owes?.id), `${cut ? "interrupt" : asks ? "ask" : "to"} ${idOf(there)}: ${text}`, q?.id);
  }
  private say(text: string, said: string, question?: string): Result { return { content: [{ type: "text", text }], details: { said, ...(question ? { question } : {}) } }; }
  private find(to: string, me: Who): Who {
    if (!to) throw new Error(tell.NO_TO);
    const there = /^(?:the )?main(?:[ _-]?agent)?$/.test(to) ? "main" as const : this.o.helpers.get(to);
    if (there === me) throw new Error(tell.YOURSELF);
    if (to === "user" || to === "the user") throw new Error(tell.toUser(me));
    if (!there || (there !== "main" && there.aside)) throw new Error(tell.nobody(to, this.o.helpers.running().filter((h) => h !== me && !h.aside), me));
    if (there !== "main" && !this.o.helpers.hears(there)) throw new Error(tell.isOverFor(there));
    return there;
  }

  private worksOf(w: Who): number { return w === "main" ? this.did : (w.works ?? 0); }
  private pair(a: Who, b: Who): { n: number; at: number } {
    const key = [idOf(a), idOf(b)].sort().join(" "), at = this.worksOf(a) + this.worksOf(b);
    let p = this.pairs.get(key);
    if (!p || p.at !== at) this.pairs.set(key, (p = { n: 0, at }));
    return p;
  }
  private limit(me: Who, to: Who, asks: boolean): void {
    if (asks) { const open = this.open((q) => q.from === me); if (open.length >= OPEN) throw new Error(tell.tooManyOpen(open)); }
    if (this.pair(me, to).n >= PAIR) throw new Error(tell.tooOften(me, to, PAIR));
    if (me !== "main" && (this.sent.get(me) ?? 0) >= ALL) throw new Error(tell.tooMany(ALL));
  }
  /** Replies count too, but are never refused: somebody waits for them. */
  private counted(me: Who, to: Who): void { this.pair(me, to).n++; if (me !== "main") this.sent.set(me, (this.sent.get(me) ?? 0) + 1); }

  private reply(me: Who, call: string, id: string, to: string, text: string, close: "" | "answered" | "not_needed", asks: boolean): Result {
    const n = /(\d+)\D*$/.exec(id)?.[1], q = this.all.find((x) => x.id === `q${n}` && (x.from === me || x.to === me)), owes = this.open((x) => x.to === me);
    if (!q) throw new Error(tell.noQuestion(id, owes));
    if (q.from === me) {
      if (!close) throw new Error(tell.ownQuestion(q));
      if (!q.end) { this.finish(q, "withdrawn"); this.unneeded(q); }
      return this.say(tell.withdrawn(q), `close ${q.id}: not needed`);
    }
    if (q.end) throw new Error(tell.closedAlready(q));
    if (to && to !== "list" && to !== idOf(q.from) && !(q.from === "main" && to.includes("main"))) throw new Error(tell.wrongTo(q, to));
    if (!text && !close) throw new Error(tell.NO_REPLY_TEXT);
    this.finish(q, text ? "replied" : (close as End));
    this.counted(me, q.from);
    if (q.from === "main") { const h = me as Helper; this.o.post({ id: h.id, said: look.wrote(h, text ? "replied to pi" : close === "answered" ? "says that this is answered already" : "says that this needs no reply", text || q.text, true), text: text ? tell.repliedToMain(h, q, text) : tell.closedBy(q, me) }); }
    else if (text) this.o.helpers.tell(q.from, text, me === "main" ? "model" : "helper", { ...(me === "main" ? {} : { by: me.id }), re: { id: q.id, text: q.text }, late: "said" });
    else this.notice(q.from, tell.closedBy(q, me));
    return this.say(tell.replied(q, text ? "" : close, asks), text ? `reply ${idOf(q.from)}: ${text}` : `close ${q.id}: ${close === "answered" ? "already answered" : "not needed"}`);
  }

  // ---- how a question ends ----

  private finish(q: Question, end: End): void { q.end = end; this.shown(q.from, q.to); }
  private shown(...all: Who[]): void { for (const w of all) if (w !== "main") this.o.changed(w); }
  private notice(h: Helper, text: string): void { this.o.helpers.tell(h, text, "notice", { late: "said" }); }
  /** No reply comes any more. */
  private gone(q: Question, why: Why): void {
    this.finish(q, "none");
    if (q.from !== "main") this.notice(q.from, tell.noReply(q, why, false));
    else { const h = q.to as Helper; this.o.post({ id: h.id, said: look.wrote(h, "gave no reply to", q.text, false), text: tell.noReply(q, why, true) }); }
  }
  /** Whoever works on a reply that nobody needs any more may stop that. It isn't woken for it. */
  private unneeded(q: Question): void {
    if (q.to === "main") { if (q.read && this.works) this.o.post({ id: idOf(q.from), said: "", text: "", now: () => (this.works ? { said: look.wrote(q.from as Helper, "needs no reply any more to", q.text), text: tell.unneeded(q) } : undefined) }); }
    else if (q.to.state === "running" && !this.o.helpers.unread(q.to).some((t) => t.asks === q.id)) this.notice(q.to, tell.unneeded(q));
  }
  /** One has ended, in whichever way. */
  over(h: Helper): void {
    this.sent.delete(h);
    for (const q of this.open((x) => x.from === h)) { this.finish(q, "withdrawn"); this.unneeded(q); }
    for (const q of this.open((x) => x.to === h)) this.gone(q, h.by === "reload" || h.by === "closed" ? "reload" : h.state === "done" ? "ended" : h.state === "failed" ? "failed" : "stopped");
  }

  /** One has nothing more to do (helpers.ts). First it's reminded of what it owes, once for each; then it waits for what it asked. */
  ends(h: Helper, last: boolean): boolean {
    const mine = this.open((q) => q.from === h);
    if (!this.on || (!last && mine.length === 0)) return false;
    const owes = this.open((q) => q.to === h && !q.reminded);
    if (owes.length > 0) { for (const q of owes) q.reminded = true; this.notice(h, tell.owes(owes, mine, false)); return false; }
    if (last) return false;
    this.ring(h);
    if (this.o.helpers.unread(h).length > 0) return false;
    h.awaits = [...new Set(mine.map((q) => idOf(q.to)))];
    return true;
  }

  /** Whether one can only go on with a reply. */
  private stands(w: Who): boolean { return w !== "main" ? w.awaits !== undefined : !this.works && this.unread === undefined && this.open((q) => q.from === "main").length > 0; }
  /** Those who wait for each other are told so, and that wakes them. If they only go on waiting, their questions are closed. */
  private ring(from: Who): void {
    const seen = new Set<Who>([from]);
    const way = (w: Who, before: Question[]): Question[] | undefined => {
      for (const q of this.open((x) => x.from === w)) {
        if (q.to === from) return [...before, q];
        if (seen.has(q.to) || !this.stands(q.to)) continue;
        seen.add(q.to);
        const all = way(q.to, [...before, q]);
        if (all) return all;
      }
      return undefined;
    };
    const all = way(from, []);
    if (!all) return;
    if (all.every((q) => q.ring)) { for (const q of all) this.gone(q, "ring"); return; }
    for (const q of all) q.ring = true;
    all.forEach((q, i) => {
      const owes = all[(i + all.length - 1) % all.length]!, text = tell.ring(q, owes);
      if (q.from === "main") this.o.post({ id: idOf(q.to), said: look.wrote(q.to as Helper, "and pi wait for each other", q.text), text });
      else this.notice(q.from, text);
    });
  }

  // ---- the main agent's turns ----

  began(): void { this.works = true; }
  turned(tools: readonly { toolName?: unknown }[]): void { this.did += tools.filter((t) => t.toolName !== NAME).length; }
  /** Before it hands back to the user: reminded once for each question that it has read. */
  settles(e: Settling): { entries: unknown[]; continue: true } | undefined {
    const owes = this.on && e.outcome === "completed" ? this.open((q) => q.to === "main" && q.read === true && !q.reminded) : [];
    if (owes.length === 0) return undefined;
    for (const q of owes) q.reminded = true;
    return { entries: [...(e.entries ?? []), { type: "custom_message", customType: REMINDER, content: tell.owes(owes, this.open((q) => q.from === "main"), true), display: false }], continue: true };
  }
  /** Its turn is over. If it waits for a reply itself, it goes on with that, and still can answer. */
  settled(how: "done" | "failed" | "stopped"): void {
    this.works = false;
    if (!this.on) return;
    const waits = how === "done" && this.open((q) => q.from === "main").length > 0;
    if (waits) { if (!this.unread) this.ring("main"); return; }
    for (const q of this.open((x) => x.to === "main" && (x.read === true || how === "stopped"))) this.gone(q, how === "done" ? "ended" : how);
  }
}
