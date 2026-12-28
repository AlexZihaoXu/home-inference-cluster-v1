// Turns at the node (INF-7). Every model request to a node goes through its one NodeQueue: at most as many at a time as
// the node has slots, and a long reply is written in slices, so that it can't keep everyone else waiting. At the end of a
// slice the reply goes to the back of the queue when someone waits, else it goes on at once.
//
// Only so many people take turns at the same time (an admin's setting). Whoever comes after them waits in line until one of
// them has no reply left; so the turns of those who are being answered don't get rarer and rarer.
//
// It sits below pi, as the `fetch` pi uses: pi sends one request and reads one ordinary stream, whatever happens here.
// The node pauses and resumes the reply exactly (docs/node-api.md, Pausing and resuming); a node that can't do that
// ignores `pause_after` and writes the whole reply in one go.

import { Known, lengthOf, NOT_KNOWN, type Pictures, Talk, tokensIn, UNKNOWN } from "./nodes/threads.ts";
import { Pace } from "./pace.ts";
import { Work } from "./electricity/tokens.ts";
import { type End, Entry, type Going, type Open } from "./usage/entry.ts";
import type { Count, Use } from "./usage/ledger.ts";

/** Who is asking: one reply with all its model turns, or one piece of short work. */
export interface Caller {
  /** What the node is to know its conversation by, so that it can be told to forget it (forget/forgotten.ts). */
  keep?: string;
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
  /** When what it answers reached the server (performance.now()), if that was before its first request came here. */
  since?: number;
  /** true: it now waits for its turn; false: it's writing (again). Only called when it has to wait. `ahead`: it waits in line
   * to be let in at all, with so many people before it. */
  onWait?: (waiting: boolean, ahead: number | null) => void;
  /** How long a round of all who take turns is, and the part of it in which this reply writes; null: nobody waits. Said at
   * the start of each of its turns, and at the end of one when others wait. */
  onRound?: (round: Round | null) => void;
  /** Whether another node could take the request as well. Asked when this one is full. */
  elsewhere?: () => boolean;
  /** Aborts when the node is taken away at once: what it was writing is over. */
  gone?: AbortSignal;
  /** The messages have pictures by their id (nodes/threads.ts): this reads them, when they have to be sent. */
  pictures?: Pictures;
}

export interface Round { ms: number; share: number }
/** Before anything was measured: tokens a second of one reply. */
const SPEED_GUESS = 50;

/** Why a request came to nothing. Nothing was written, so another node can have it. */
export interface Failed {
  error: Json;
  /** The node's HTTP status, if it answered with one. */
  status?: number;
  /** There was no answer, or it broke off. */
  cause?: unknown;
  /** It was sent away while it waited: the node takes nothing new any more. */
  moved?: boolean;
}

interface Ticket {
  chat: string;
  /** Who it counts as in the queue. */
  person: string;
  /** The account; null: nobody said. */
  who: string | null;
  short: boolean;
  /** Its turn isn't used up: a reply that comes back from running a tool. */
  goesOn: boolean;
  /** Nothing of it was written yet: it can still go to another node. */
  fresh: boolean;
  /** Its person was let in with it: a reply keeps its place until it's over, also while a tool runs. */
  seated: boolean;
  /** For the electricity meter. */
  work?: Work;
  /** Tokens it will have at the end of its turn, about. */
  size: number;
  tell: (ahead: number | null) => void;
  start: () => void;
  leave: (why: Error) => void;
}

/** Someone who has a turn. `who`: the account, if it was said. */
type Holder = Pick<Ticket, "chat" | "person" | "who" | "work" | "size"> & {
  /** It began while this one was first in line and didn't fit. */
  passed?: Ticket | null;
  /** The node lets it wait, although it has a slot by our count. */
  stuck?: boolean;
};
/** The same for the electricity meter (electricity/meter.ts). `writing`: it was when this was said. */
export interface Held { who: string | null; work?: Work; writing?: boolean }

/** Sent away while waiting. */
class Moved extends Error {}

/** A number that goes up and down all the time: what it has been for a while. Someone is always just being called while someone
 * else begins to wait, and that must not be seen. */
export class Steady {
  /** For 1, 2, … : since when it has been so much, and when it last was. */
  private readonly levels: Array<{ since: number; last: number }> = [];
  private now = 0;
  /** ms: it counts after so long, short breaks don't matter, and it's still told for so long afterwards. */
  constructor(private readonly clock: () => number, private readonly after = 1000, private readonly breaks = 500, private readonly stays = 3000) {}

  set(n: number) {
    const t = this.clock();
    for (let i = Math.min(n, this.now); i < Math.max(n, this.now); i++) {
      const l = this.levels[i];
      if (n < this.now) l!.last = t;
      else if (!l) this.levels[i] = { since: t, last: t };
      else if (t - l.last > (this.told(l, l.last) ? this.stays : this.breaks)) l.since = t;
    }
    this.now = n;
  }
  private told = (l: { since: number }, last: number) => last - l.since >= this.after;

  get value(): number {
    const t = this.clock();
    return this.levels.filter((l, i) => (i < this.now ? this.told(l, t) : this.told(l, l.last) && t - l.last < this.stays)).length;
  }
}

/** Whose turn it is. */
export class Turns {
  private busy = 0;
  private writing: Holder[] = [];
  /** Those who have a turn, but wait inside the node for a slot that is large enough for them. */
  private apart: Holder[] = [];
  private waiting: Ticket[] = [];
  /** Tokens that all who write can have together, if the node's slots share their room. One alone may have more. */
  private room = Infinity;
  /** The first in line, for whom there wasn't enough room. Others may only begin if they don't make it wait longer. */
  private first: Ticket | null = null;
  /** The people who were let in, with how many of their replies aren't over. */
  private readonly inside = new Map<string, number>();
  /** Told at once when others hold the slots than before, or one of them begins to write (electricity/meter.ts). */
  onHeld: (() => void) | null = null;
  /** The same, and also when someone begins or ends to wait (nodes/pool.ts). */
  onChange: (() => void) | null = null;
  private readonly without: Steady;

  /** `people`: how many may be let in at the same time. `clock`: ms, never set back. */
  constructor(private slots = Infinity, private readonly people: () => number = () => Infinity, clock: () => number = () => performance.now()) {
    this.without = new Steady(clock);
  }

  setSlots(n: number) {
    this.slots = n;
    this.next();
  }

  setRoom(tokens: number) {
    if (tokens === this.room) return;
    this.room = tokens;
    this.next();
  }
  private get holding(): Holder[] {
    return [...this.writing, ...this.apart];
  }
  private readonly sum = (some: Array<{ size: number }>) => some.reduce((n, x) => n + x.size, 0);

  /** Whether there is room for it now, beside those who write. */
  private fits(t: Pick<Ticket, "size">): boolean {
    const all = this.holding;
    if (all.length === 0) return true;
    if (this.sum(all) + t.size > this.room) return false;
    const { first } = this;
    return !first || first === t || this.sum(all.filter((h) => h.passed === first)) + t.size + first.size <= this.room;
  }

  /** Those who want to write have more tokens together than there is room for, and so they take turns. */
  get tight(): boolean {
    return this.sum(this.holding) + this.sum(this.waiting.filter(this.may)) > this.room;
  }

  /** This one's size is known better now, or it has grown. False: they no longer fit together, and it should give its turn. */
  resize(chat: string, size: number): boolean {
    const h = this.holding.find((h) => h.chat === chat);
    if (h) h.size = size;
    return this.holding.length < 2 || this.sum(this.holding) <= this.room;
  }

  /** `people` says something else now. */
  changed() {
    this.next();
  }

  /** Whether this person's requests take turns now, or could as soon as they ask. Short work always does. */
  letsIn(person: string): boolean {
    return this.inside.has(person) || this.inside.size < this.people();
  }
  private readonly may = (t: Pick<Ticket, "person" | "short" | "seated">) => t.short || t.seated || this.letsIn(t.person);

  /** Someone whose turn could come now. */
  get someoneWaits(): boolean {
    return this.waiting.some(this.may);
  }

  /** A reply is over. */
  leave(person: string) {
    const n = (this.inside.get(person) ?? 0) - 1;
    if (n > 0) this.inside.set(person, n);
    else this.inside.delete(person);
    this.next();
  }

  /** Tells those in line how many people are before them. */
  private tell() {
    const line: string[] = [];
    for (const t of this.waiting) {
      if (this.may(t)) t.tell(null);
      else {
        if (!line.includes(t.person)) line.push(t.person);
        t.tell(line.indexOf(t.person));
      }
    }
  }

  /** The part of the time in which each of those who take turns can write: 1 when nobody waits. */
  get share(): number {
    const waiting = this.waiting.filter((t) => !t.short && this.may(t));
    const n = this.busy + waiting.length;
    const tokens = this.sum(this.holding) + this.sum(waiting);
    return Math.min(n > this.slots ? this.slots / n : 1, waiting.length > 0 && tokens > this.room ? Math.max(1 / n, this.room / tokens) : 1);
  }

  /** How many requests one person has here, running or waiting. */
  of(who: string): number {
    return [...this.writing, ...this.apart, ...this.waiting].filter((x) => x.who === who).length;
  }

  /** How many write now, and how many wait. */
  get count(): { writing: number; waiting: number } {
    return { writing: this.busy, waiting: this.waiting.length };
  }

  /** Whose requests hold a slot now, each once for every slot; null: nobody said whose. */
  get holders(): Held[] {
    return this.writing.map(({ who, work }) => ({ who, work, writing: work?.writing }));
  }

  /** The first token of this request has come. */
  wrote(work: Work) {
    if (work.writing) return;
    work.writing = true;
    this.held();
  }

  /** How many have no slot because others have them, or because only some of the slots are large enough for them,
   * or because the node has no room for them: these take turns.
   * Not from one moment to the next, but as it has been for a while. */
  get slicing(): number {
    return this.without.value;
  }
  private counted() {
    this.without.set(this.waiting.length + this.apart.length + this.writing.filter((w) => w.stuck).length);
    this.onChange?.();
  }
  private held() {
    this.onHeld?.();
    this.onChange?.();
  }

  /** How many wait inside the node for a large slot. */
  get aside(): number {
    return this.apart.length;
  }

  /** Its turn has come, but the node has no room for it yet: it takes turns with the others there. */
  stuck(chat: string, on: boolean) {
    const w = this.writing.find((w) => w.chat === chat);
    if (!w || !!w.stuck === on) return;
    w.stuck = on;
    this.counted();
  }

  /** Whether only some of the slots are large enough, when so many are. */
  isSome(slots: number): boolean {
    return slots < this.slots;
  }

  /** Its turn has come, but it waits inside the node for one of the large slots: the others are for someone else meanwhile. */
  stepAside(chat: string) {
    this.busy--;
    this.apart.push(...this.writing.splice(this.writing.findIndex((w) => w.chat === chat), 1));
    this.counted();
    this.held();
    this.next();
  }

  /** It has its slot now. For a moment there can be one more than slots: the node lets that one wait. */
  stepBack(chat: string) {
    this.busy++;
    this.writing.push(...this.apart.splice(this.apart.findIndex((w) => w.chat === chat), 1));
    this.counted();
    this.held();
  }

  /** Sends away those who wait and haven't begun. */
  sendAway() {
    for (const t of this.waiting.filter((t) => t.fresh)) t.leave(new Moved("sent to another node"));
    this.next();
  }

  /** Resolves when it may write; `give` ends the turn. Rejects when the signal aborts first. */
  take(asked: Pick<Ticket, "chat" | "short" | "goesOn" | "work"> & { person?: string; fresh?: boolean; seated?: boolean; size?: number }, signal: AbortSignal, onWait: (ahead: number | null) => void): Promise<void> {
    if (signal.aborted) return Promise.reject(aborted());
    const t = { ...asked, person: asked.person ?? asked.chat, who: asked.person ?? null, fresh: asked.fresh === true, seated: asked.seated === true, size: asked.size ?? 0 };
    if (this.busy < this.slots && this.may(t) && this.fits(t)) {
      this.begin(t);
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const leave = (why: Error) => {
        signal.removeEventListener("abort", onAbort);
        this.waiting.splice(this.waiting.indexOf(ticket), 1);
        this.counted();
        if (this.first === ticket) this.first = null;
        this.tell();
        reject(why);
      };
      const onAbort = () => {
        leave(aborted());
        this.next(); // someone may have waited behind it for room
      };
      const ticket: Ticket = {
        ...t,
        tell: onWait,
        start: () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        leave,
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(ticket);
      this.counted();
      this.next(); // begins nothing, but says who is first in line
    });
  }

  give(chat: string) {
    this.busy--;
    const [{ person, stuck }] = this.writing.splice(this.writing.findIndex((w) => w.chat === chat), 1) as [Holder];
    if (stuck) this.counted();
    this.held();
    // What else this person asked for goes to the back, this chat's last: they just had a turn.
    const place = (t: Ticket) => (t.chat === chat ? 2 : t.person === person ? 1 : 0);
    this.waiting.sort((a, b) => place(a) - place(b));
    this.next();
  }

  private begin({ chat, person, who, work, size, short, seated }: Holder & Pick<Ticket, "short" | "seated">) {
    this.busy++;
    if (!short && !seated) this.inside.set(person, (this.inside.get(person) ?? 0) + 1);
    this.writing.push({ chat, person, who, work, size, passed: this.first });
    this.held();
  }

  /**
   * Short work first, then a reply whose turn isn't used up, then the others in the order they came. A person with several
   * requests counts once: a second one at the same time goes behind the first one of everyone else. So does a chat, among
   * the same person's. Whoever is first and doesn't fit beside those who write gets the room as they end their turns.
   */
  private next() {
    while (this.busy < this.slots) {
      const able = this.waiting.filter(this.may);
      if (able.length === 0) break;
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
      const list = able.map((t) => ({ t, chat: ofChat(t) })).sort((a, b) => a.chat - b.chat);
      const ranked = list.map(({ t }) => {
        const before = ofPerson(t);
        return { t, rank: t.short ? -2 : t.goesOn ? -1 : before };
      });
      ranked.sort((a, b) => a.rank - b.rank);
      if (this.first && !able.includes(this.first)) this.first = null;
      if (!this.first && !this.fits(ranked[0]!.t)) this.first = ranked[0]!.t;
      const t = (this.first && this.fits(this.first) ? this.first : ranked.find((x) => this.fits(x.t))?.t) ?? null;
      if (!t) break;
      if (t === this.first) this.first = null;
      this.waiting.splice(this.waiting.indexOf(t), 1);
      this.counted();
      this.begin(t);
      t.start();
    }
    this.tell();
  }
}

const aborted = () => new DOMException("The operation was aborted.", "AbortError");

/** What a reply that can't go on ends with. The UI shows it as it is. */
export const CUT_OFF = "Cut off: the node lost the rest of this reply (it may have restarted).";
/** The same when an admin didn't want to wait for it. */
export const CUT_OFF_BY_ADMIN = "Cut off: the node writing this was stopped by an admin. Use Retry to have it written again.";

type Json = Record<string, any>;
type Fetch = (input: string, init: RequestInit) => Promise<Response>;

const KEEP_ALIVE_MS = 5000;
/** A node that is full with others' requests is asked again for this long. */
const BUSY_FOR_MS = 10 * 60_000;
/** A resumed reply that is silent for this long is waiting at the node (others use it too). */
const SILENT_MS = 1500;
/** A node that sends nothing at all for this long is gone: it sends a sign of life every 5 s, from the very start. */
const DEAD_MS = 60_000;
/** How often what a running reply has used is saved, in case the server is killed. */
const COUNT_MS = 1000;
/** The request's conversation was forgotten (forget/forgotten.ts), before it or while it ran. */
export const DELETED = "conversation_deleted";
/** A body from this size on is worth packing: the tools of an agent alone are 20 to 60 KB, and a fifth of that packed. */
const PACK_FROM = 1024;
/** The speed is an average over about this many tokens, the newest. */
const SPEED_OVER = 5000;

export class NodeQueue {
  readonly turns: Turns;
  /** The paused replies at the node, by resume id, with what frees them. */
  private readonly paused = new Map<string, () => Promise<unknown>>();
  /** Tokens a reply may write in one turn. Asked at the start of each. */
  private readonly slice: () => number;
  /** Saves the use of each request, and how it ended if it did. */
  private readonly counting = new Set<(end?: End) => void>();
  /** Requests the node hasn't answered at all yet. */
  private readonly unanswered = new Set<AbortController>();
  private stopped = false;
  private readonly written = { tokens: 0, ms: 0 };
  /** How fast it goes now, for people; `tokensPerS` is the steady figure to reckon with. */
  readonly pace = new Pace();
  /** The conversations the node has. */
  readonly known = new Known();

  /** `can`: what this node can do, besides what all of them can. */
  constructor(
    slice: number | (() => number),
    private readonly opt: { can?: () => { threads: boolean; gzip: boolean }; fetch?: Fetch; retryMs?: number; silentMs?: number; deadMs?: number; count?: Open; people?: () => number } = {},
  ) {
    this.turns = new Turns(Infinity, opt.people);
    this.slice = typeof slice === "number" ? () => slice : slice;
  }

  /** How fast one reply is written, from the last ones; null when nothing was written yet. */
  get tokensPerS(): number | null {
    return this.written.tokens >= 100 && this.written.ms > 0 ? (this.written.tokens / this.written.ms) * 1000 : null;
  }

  /** `large`: the part of the time this reply has one of the large slots, when it shares those with others. */
  private round(large: number | null): Round | null {
    const share = Math.min(this.turns.share, large ?? 1);
    return share < 1 ? { ms: Math.round((this.sliceFor(large) / (this.tokensPerS ?? SPEED_GUESS)) * 1000 / share), share } : null;
  }

  /** Those who take turns in a large slot, or because they don't fit together, are put away and fetched again each time, up to a
   * second or two for a long conversation. */
  private sliceFor(large: number | null): number {
    return this.slice() * (large === null && !this.turns.tight ? 1 : 2);
  }

  /** How many tokens a prompt has for each that was guessed: code has more than prose. */
  private perGuess = 1;
  private guessed(guess: number, tokens: number) {
    if (guess >= 2000 && tokens > 0) this.perGuess += (Math.min(2, Math.max(0.5, tokens / guess)) - this.perGuess) * 0.3;
  }

  private measured(tokens: number, ms: number) {
    const w = this.written;
    const keep = Math.min(1, SPEED_OVER / (w.tokens || 1));
    [w.tokens, w.ms] = [w.tokens * keep + tokens, w.ms * keep + ms];
  }

  /** The server stops: save what was used, and free what nobody will resume any more. */
  async shutdown() {
    this.counting.forEach((save) => save({ outcome: "failed", error: "server_stopped" }));
    this.stopped = true;
    await Promise.all([...this.paused.values()].map((free) => free()));
  }

  /** The node turned out to be gone: what it hasn't answered yet, it won't. */
  giveUp() {
    for (const r of [...this.unanswered]) r.abort(new Error("the node can't be reached any more"));
  }

  /** The `fetch` for one caller's requests to /v1/chat/completions. */
  caller(c: Caller): typeof fetch {
    const turn: Turn = { left: 0 };
    let since = c.since;
    return ((input: string | URL | Request, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const talk = new Talk(JSON.parse(init.body as string) as Json, c.short ? {} : { person: c.person, pictures: c.pictures });
        const { model } = talk.fields;
        const out = new Out(resolve, c.onWait, new Entry(this.opt.count, { person: c.person, category: c.category ?? "chat", key: c.key, model: String(model), since }));
        since = undefined;
        this.write(c, turn, String(input), init, talk, out).then((failed) => failed && out.refuse(failed, reject), reject).finally(() => {
          out.wait(false);
          leave(turn);
        });
      })) as typeof fetch;
  }

  /**
   * Writes one reply, slice by slice, into `out`. When it comes to nothing before anything was written, it says why and
   * leaves `out` as it is, for another try. Rejects when it was stopped.
   */
  async write(c: Caller, turn: Turn, url: string, init: RequestInit, talk: Talk, out: Out): Promise<Failed | null> {
    const post: Fetch = this.opt.fetch ?? fetch;
    const body = talk.fields;
    const can = this.opt.can?.() ?? { threads: false, gzip: false };
    const known = can.threads ? this.known : null;
    const signal = AbortSignal.any([out.closed, ...(init.signal ? [init.signal] : []), ...(c.gone ? [c.gone] : [])]);
    const stopped = () => out.closed.aborted || init.signal?.aborted === true;
    const all = new Joined(out, (n, ms) => this.measured(n, ms), this.pace);

    // What it uses and how it goes.
    const entry = out.entry;
    const work = new Work(String(body.model));
    let asked = false; // its first turn has come
    let accepted = false; // the node has taken it
    let begun = false; // something was written
    const save = (end?: End) => {
      if (!entry.kept || this.stopped) return;
      const counts = begun || (accepted && stopped());
      const { waited, ...times } = all.times();
      entry.save(all.count(() => (counts ? talk.tokens : 0)), { counts, ...times, waited: asked ? waited : end ? performance.now() - out.since : null }, end);
    };
    let end: End | undefined; // stays open when another node can still have it
    this.counting.add(save);

    let writing = false; // this reply holds one of the node's slots
    let apart = false; // or waits there for a large one
    let large: number | null = null; // its part of the time in those, when it had to wait for one the last time
    const stepBack = () => {
      this.turns.stuck(c.chat, false);
      if (apart) this.turns.stepBack(c.chat);
      apart = false;
    };
    const give = () => {
      stepBack();
      if (writing) this.turns.give(c.chat);
      writing = false;
    };
    const wait = (on: boolean) => out.wait(on);
    /** Its tokens at the end of its turn, as far as they're known. */
    const size = () => {
      const n = all.count(() => talk.tokens * this.perGuess * 1.05);
      return Math.ceil(n.input + n.output + 2 * this.slice());
    };

    let resumeId: string | null = null; // null: the first slice
    let last: string | null = null; // the newest resume id
    const free = (id: string) => {
      this.paused.delete(id);
      return post(`${url}/${id}`, { method: "DELETE", redirect: "manual", headers: init.headers, signal: AbortSignal.timeout(5000) }).catch(() => {});
    };

    /** One request to the node. `messages`: as JSON, for the first slice. */
    const send = async (fields: Json, messages?: string): Promise<Response> => {
      const json = JSON.stringify({ ...fields, stream: true, stream_options: { include_usage: true }, pause_after: turn.left });
      let data: string | Uint8Array<ArrayBuffer> = messages === undefined ? json : `${json.slice(0, -1)},"messages":[${messages}]}`;
      const headers = new Headers(init.headers);
      if (can.gzip && data.length >= PACK_FROM) {
        data = Bun.gzipSync(data, { level: 1, library: "libdeflate" });
        headers.set("Content-Encoding", "gzip");
      }
      const dead = new AbortController();
      const life = setTimeout(() => dead.abort(new Error("the node went silent")), this.opt.deadMs ?? DEAD_MS);
      silence = dead;
      this.unanswered.add(dead);
      return post(url, { ...init, headers, redirect: "manual", signal: AbortSignal.any([signal, dead.signal]), body: data }).finally(() => {
        clearTimeout(life);
        this.unanswered.delete(dead);
      });
    };
    let silence = new AbortController(); // ends the request of now

    /** The first slice: the messages the node doesn't have, or all of them when it turns out to have none. */
    const begin = async (whole = false): Promise<Response | { error: Json; status: number }> => {
      const load = await talk.load(known, whole, signal);
      if (!load) return { error: NOT_KNOWN, status: 409 };
      const { from, name } = load;
      const thread = known && talk.nodeScope ? { thread: { scope: talk.nodeScope, ...(from ? { base: from.toString("hex") } : {}) } } : {};
      // To every node: one that can't forget ignores it, and one that has just started may not say yet that it can. (What is
      // resumed is known by its first request.)
      const keep = c.keep ? { keep: { id: c.keep } } : {};
      const res = await send({ ...body, ...thread, ...keep }, load.json).finally(load.done);
      talk.kept = res.headers.get("x-thread") === name.toString("hex");
      if (known && talk.kept) load.keep(known);
      if (res.status !== 409 || !known || !from) return res;
      const error = await errorOf(res);
      if (error.code !== UNKNOWN) return { error, status: 409 };
      talk.lost(known, from);
      return talk.needs ? { error: NOT_KNOWN, status: 409 } : begin(true); // once: now there is no `from`
    };

    /** One slice. `error`: the node's error; `clean`: nothing was written before it. */
    const part = async (): Promise<{ error?: Json; status?: number; clean?: boolean; next?: string; ended?: boolean }> => {
      const res = resumeId ? await send({ model: body.model, resume_id: resumeId, ...(known ? { thread: talk.thread } : {}) }) : await begin();
      if (!(res instanceof Response)) return { ...res, clean: true };
      const dead = silence;
      const deadMs = this.opt.deadMs ?? DEAD_MS;
      let life: ReturnType<typeof setTimeout> | undefined;
      const alive = () => {
        clearTimeout(life);
        life = setTimeout(() => dead.abort(new Error("the node went silent")), deadMs);
      };
      if (!res.ok) return { error: await errorOf(res), status: res.status, clean: true };
      accepted = true;
      if (!resumeId) save();
      out.open();
      let clean = true;
      let next: string | undefined;
      let ended = false;
      let heard = false; // of a wait for a large slot
      const silent = resumeId ? setTimeout(() => wait(true), this.opt.silentMs ?? SILENT_MS) : undefined;
      try {
        alive();
        for await (const e of readEvents(res, alive)) {
          if (e.error) return { error: e.error, clean };
          if (typeof e.queued === "boolean") {
            // The node's slots are busy with requests that don't come from here, or it needs one of the large ones.
            clearTimeout(silent);
            wait(e.queued);
            const { slots, waiting } = (e.queue ?? {}) as { slots?: unknown; waiting?: unknown };
            if (!e.queued) stepBack();
            else if (typeof slots === "number" && typeof waiting === "number" && slots > 0 && this.turns.isSome(slots)) {
              if (!apart) this.turns.stepAside(c.chat);
              apart = heard = true;
              const now = slots / (slots + Math.max(1, waiting));
              if (now !== large) c.onRound?.(this.round((large = now)));
            } else {
              work.missed = true; // it holds a slot here, but nothing is drawn for it
              this.turns.stuck(c.chat, true);
            }
            continue;
          }
          const choice = e.choices?.[0];
          if (clean && (choice?.finish_reason || (choice && choice.delta?.role === undefined))) {
            clean = false;
            begun = true;
            this.turns.wrote(work);
            talk.free();
            clearTimeout(silent);
            wait(false);
            stepBack();
            if (large !== null && !heard) c.onRound?.(this.round((large = null))); // it has the slot for itself again
            all.goesOn();
            if (resumeId) this.paused.delete(resumeId);
          }
          if (choice?.finish_reason === "paused") {
            const id = (last = next = String(choice.resume_id));
            this.paused.set(id, () => free(id));
            continue;
          }
          ended ||= !!choice?.finish_reason;
          const isFirst = lengthOf(choice?.delta) > 0 && entry.token();
          const chunk = all.add(e);
          if (e.prompt && !resumeId) {
            this.guessed(talk.tokens, Number(e.prompt.tokens));
            this.turns.resize(c.chat, size());
          }
          if (chunk) out.send(chunk);
          if (isFirst || e.prompt || performance.now() - entry.savedAt >= COUNT_MS) save();
        }
      } finally {
        clearTimeout(silent);
        clearTimeout(life);
        if (known) talk.touch(known); // the time counts from here
      }
      return { next, ended };
    };

    try {
      let busySince: number | null = null;
      for (;;) {
        if (!writing) {
          await this.turns.take({ chat: c.chat, person: c.person, short: c.short === true, goesOn: turn.left > 0, fresh: !begun && !!c.elsewhere, seated: !!turn.leave, work, size: size() }, signal, (ahead) => out.wait(true, ahead));
          writing = true;
          if (!c.short) turn.leave ??= () => this.turns.leave(c.person ?? c.chat);
          if (!resumeId) wait(false);
        }
        c.onRound?.(this.round(large));
        if (turn.left <= 0) turn.left = this.sliceFor(large);
        if (!resumeId) all.queuedMs = performance.now() - out.since;
        asked = true;
        const r = await part();
        const busy = r.error && r.clean && (r.error.code === "queue_full" || r.error.code === "queue_timeout");
        if (busy && !(!begun && c.elsewhere?.()) && Date.now() - (busySince ??= Date.now()) < BUSY_FOR_MS) {
          // The node is full with others' requests and has not looked at this one: ask again.
          accepted = asked = begun;
          work.missed = true;
          save();
          wait(true);
          await sleep(this.opt.retryMs ?? KEEP_ALIVE_MS, signal);
          continue;
        }
        if (r.error?.code === DELETED) {
          // Someone deleted the chat meanwhile: nothing is wrong with the node or the request.
          end = { outcome: "stopped" };
          if (!begun && r.clean) return { error: r.error, status: r.status ?? 410 };
          out.error(r.error);
          return null;
        }
        if (r.error) {
          if (resumeId) throw new Error(CUT_OFF);
          if (r.clean) return { error: r.error, status: r.status };
          end = { outcome: "failed", error: String(r.error.code ?? "") };
          out.error(r.error);
          return null;
        }
        busySince = null;
        turn.left -= all.partTokens;
        if (!r.next) {
          if (!r.ended && resumeId) throw new Error(CUT_OFF);
          end = r.ended ? { outcome: "done" } : { outcome: "failed", error: "cut_off" };
          const n = all.count(() => 0);
          if (r.ended && !n.estimated) work.tokens = { fresh: n.input - n.cached, cached: n.cached, output: n.output };
          if (turn.left < this.slice() / 8) turn.left = 0; // too little left for another request: that one is a new turn
          give();
          if (all.usage && body.stream_options?.include_usage) out.send(all.usage);
          if (r.ended) out.write("data: [DONE]\n\n");
          out.end();
          return null;
        }
        save();
        all.pausedAt = performance.now();
        resumeId = r.next;
        turn.left = 0;
        signal.throwIfAborted();
        if (!this.turns.resize(c.chat, size()) || this.turns.someoneWaits) {
          c.onRound?.(this.round(large));
          give();
        }
      }
    } catch (err) {
      if (stopped()) {
        save({ outcome: "stopped" });
        out.fail(err);
        throw err;
      }
      if (!begun) return { error: { code: "no_answer", type: "server_error", message: "the node didn't answer" }, cause: err, moved: err instanceof Moved || c.gone?.aborted };
      // What was written stays; it is never written again.
      end = { outcome: "failed", error: c.gone?.aborted ? "stopped_by_admin" : "cut_off" };
      if (all.usage) out.send(all.usage);
      out.error({ code: "cut_off", type: "server_error", message: c.gone?.aborted ? CUT_OFF_BY_ADMIN : CUT_OFF });
      return null;
    } finally {
      save(end);
      this.counting.delete(save);
      work.over = true;
      give();
      if (last && this.paused.has(last)) void free(last); // stopped or cut off: it won't be resumed
    }
  }
}

/** What is left of a caller's turn, in tokens: its next request goes on with it. */
export interface Turn {
  left: number;
  /** Its person was let in with it (Turns): says that the reply is over. */
  leave?: () => void;
}
/** The reply is over, or goes to another node. */
export function leave(turn: Turn) {
  turn.leave?.();
  turn.leave = undefined;
}

/** The response of a joined reply: opened when there is something to say, kept alive while there isn't. */
export class Out {
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private readonly body: ReadableStream<Uint8Array>;
  private readonly enc = new TextEncoder();
  private timer: ReturnType<typeof setInterval> | undefined;
  private last = 0;
  private done = false;
  private waiting = false;
  private ahead: number | null = null;
  private readonly left = new AbortController();
  readonly since = performance.now();
  /** The id of the whole, from its first chunk, whichever node sent that. */
  head: { id: unknown; created: unknown } | null = null;

  /** `entry`: the request's row in the ledger. */
  constructor(private readonly answer: (r: Response) => void, private readonly onWait?: Caller["onWait"], readonly entry = new Entry()) {
    this.body = new ReadableStream({
      start: (c) => void (this.controller = c),
      cancel: () => {
        this.close();
        this.left.abort();
      },
    });
  }

  /** Aborts when nobody reads it any more. */
  get closed(): AbortSignal {
    return this.left.signal;
  }

  /** It waits for a turn, or no longer does. */
  wait(on: boolean, ahead: number | null = null) {
    if (on) this.open(); // keep-alives
    if (this.waiting === on && this.ahead === ahead) return;
    [this.waiting, this.ahead] = [on, ahead];
    this.onWait?.(on, ahead);
  }

  /** Nobody wrote anything: ends it with the reason, as fetch and the node would. */
  refuse(f: Failed, reject: (err: unknown) => void) {
    this.entry.end(f.error.code === DELETED ? { outcome: "stopped" } : { outcome: "failed", error: String(f.error.code ?? "") });
    if (f.cause === undefined) return this.error(f.error, f.status);
    this.fail(f.cause);
    reject(f.cause);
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

  /** `stopped`: whoever asked ended it, whatever they gave as the reason. */
  fail(err: unknown, stopped = (err as Error | undefined)?.name === "AbortError") {
    this.entry.end(stopped ? { outcome: "stopped" } : { outcome: "failed", error: "server_error" });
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
  /** Something other than thinking was written. */
  private said = false;
  /** What this part has written, until the node says how many tokens that was. */
  private pieces = 0;
  private chars = 0;
  /** When this part's last piece came. */
  private lastAt: number | null = null;
  /** The prompt's size, which the node says once it has read it. */
  private prompt: Json | null = null;

  constructor(private readonly out: Pick<Out, "head">, private readonly measured: (tokens: number, ms: number) => void, private readonly pace: Pace) {}

  /** What the reply has used so far. Input that a later part read again isn't the person's: the first part's counts. */
  count(guessInput: () => number): Count {
    const u = this.usage?.usage as Json | undefined;
    // A chunk is a token or a few.
    const open = Math.max(this.pieces, tokensIn(this.chars));
    const thinking = u?.completion_tokens_details?.reasoning_tokens;
    return {
      input: u ? Number(u.prompt_tokens) || 0 : (Number(this.prompt?.tokens) || guessInput()),
      cached: Number(u ? u.prompt_tokens_details?.cached_tokens : this.prompt?.cached_tokens) || 0,
      disk: ((n: unknown) => (typeof n === "number" ? n : null))(u ? u.prompt_tokens_details?.disk_tokens : this.prompt?.disk_tokens),
      added: ((n: unknown) => (typeof n === "number" ? n : null))(u ? u.prompt_tokens_details?.new_tokens : this.prompt?.new_tokens),
      output: (Number(u?.completion_tokens) || 0) + open,
      thinking: typeof thinking === "number" ? thinking : null,
      estimated: !u || open > 0,
    };
  }

  /** Its times so far. The node says its own only with the last chunk of each part. */
  times(): Omit<Going, "counts"> {
    const t = this.usage?.timings as Json | undefined;
    return {
      waited: Math.max(this.queuedMs, Number(t?.queue_ms) || 0),
      paused: this.pausedMs + (this.pausedAt === null ? 0 : performance.now() - this.pausedAt),
      wrote: t?.predicted_ms > 0 && this.pieces === 0 ? t!.predicted_ms : null, // of all it has written, or not at all
    };
  }

  /** The next part writes its first token. */
  goesOn() {
    if (this.pausedAt !== null) this.pausedMs += performance.now() - this.pausedAt;
    this.pausedAt = this.lastAt = null;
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
    if (!this.out.head) this.out.head = { id: e.id, created: e.created };
    else if (choice?.delta?.role !== undefined) return null;
    if (choice?.delta?.content || choice?.delta?.tool_calls) this.said = true;
    const n = lengthOf(choice?.delta);
    if (n > 0) {
      this.pieces++;
      const now = performance.now();
      // The first one only begins the time.
      if (this.lastAt !== null) this.pace.wrote(n, now - this.lastAt);
      this.lastAt = now;
    }
    this.chars += n;
    // The node saw the last part only.
    if (choice?.truncated_in_thinking && this.said) delete choice.truncated_in_thinking;
    return { ...e, ...this.out.head };
  }

  private addUsage(e: Json) {
    this.partTokens = Number(e.usage.completion_tokens) || 0;
    this.pace.learn(this.partTokens, this.chars);
    this.pieces = this.chars = 0;
    if (e.timings?.predicted_n > 0 && e.timings.predicted_ms > 0) this.measured(e.timings.predicted_n, e.timings.predicted_ms);
    if (!this.usage) {
      this.usage = { ...e, ...this.out.head };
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
async function* readEvents(res: Response, alive: () => void): AsyncGenerator<Json> {
  const dec = new TextDecoder();
  let rest = "";
  for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
    alive();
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
