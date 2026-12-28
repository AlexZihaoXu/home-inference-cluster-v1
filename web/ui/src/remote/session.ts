// A followed session: what its stream says, put together. No React here, so it can be tested with bun test.

import { place, placeJobs } from "./running";
import type { Command, Context, Ended, Gone, Item, NoteItem, Placed, PlacedHelper, PlacedJob, ServerLoad, SessionEvent, SessionState, Todo, UserItem, Waiting } from "./types";

export interface Live {
  /** Null until the first snapshot is complete. */
  items: Item[] | null;
  /** Earlier items were left out. */
  more: boolean;
  state: SessionState;
  since: number | null;
  ended: Ended | null;
  /** pi summarizes the conversation to make room. */
  room: boolean;
  model: string | null;
  level: string | null;
  context: Context | null;
  /** How the server with its model is doing; null: not known, or it's a model from elsewhere. */
  server: ServerLoad | null;
  /** pi takes messages from here; null: not known yet. */
  replies: boolean | null;
  /** It takes files, too. */
  files: boolean;
  /** The files of its folder and the pictures of the conversation can be seen; null: not known yet. */
  browse: boolean | null;
  /** Any file of its folder can be saved, and videos and sounds played. */
  parts: boolean;
  /** Whether it can be interrupted for a message that waits. */
  interrupt: boolean;
  /** The commands in the background; null: not known. */
  programs: Placed[] | null;
  /** Its helpers; null: not known, or pi's package has none. */
  helpers: PlacedHelper[] | null;
  /** The steps that wait for a reply of one. */
  asks: ReadonlySet<string>;
  /** Its scheduled jobs; null: not known, or pi's package has none. */
  jobs: PlacedJob[] | null;
  /** pi's package has helpers. */
  agents: boolean;
  /** Those at work can be written to; and `ready`: those that are done too, and one can be interrupted for a message. */
  steer: boolean;
  ready: boolean;
  /** The slash commands; null: pi's package doesn't take any. */
  commands: Command[] | null;
  /** The messages from HIC that pi hasn't read yet, by its own word. */
  waits: readonly Waiting[];
  /** The to-do list that pi keeps; empty: none. */
  todos: readonly Todo[];
  gone: Gone | null;
  /** Snapshots so far. */
  snaps: number;
  /** A snapshot on its way, and what came meanwhile. */
  coming: { items: Item[]; more: boolean; later: SessionEvent[] } | null;
}

export const EMPTY: Live = {
  items: null, more: false, state: "idle", since: null, ended: null, room: false, model: null, level: null, context: null, server: null, replies: null, files: false, browse: null, parts: false, interrupt: false, programs: null, helpers: null, asks: new Set(), jobs: null, agents: false, steer: false, ready: false, commands: null, waits: [], todos: [], gone: null, snaps: 0, coming: null,
};

/** The same one while the same are in it, so that no step is drawn again. */
const sameSet = (was: ReadonlySet<string>, now: readonly string[]): ReadonlySet<string> => (was.size === now.length && now.every((x) => was.has(x)) ? was : new Set(now));

/** The newest are asked for most. */
function placeOf(items: readonly Item[], id: string): number {
  for (let i = items.length - 1; i >= 0; i--) if (items[i]!.id === id) return i;
  return -1;
}

/** More than this of a command's output isn't kept; pi sends 8 KB of it at the end. */
const OUT_MOST = 24_000;
const OUT_KEPT = 12_000;
/** The end of a long output, from the start of a line. */
export function endOf(out: string): { out: string; cut: boolean } {
  if (out.length <= OUT_MOST) return { out, cut: false };
  const from = out.length - OUT_KEPT;
  const line = out.indexOf("\n", from) + 1;
  return { out: out.slice(line > 0 && line < from + 2000 ? line : from), cut: true };
}

function longer(item: Item, text: string): Item {
  if (item.kind === "tool") {
    const { out, cut } = endOf((item.out ?? "") + text);
    return { ...item, out, cut: cut || item.cut };
  }
  return item.kind === "text" || item.kind === "thinking" || item.kind === "user" ? { ...item, text: item.text + text } : item;
}

const same = (a: Item, b: Item) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * What a new snapshot makes of the items: those that didn't change stay the same objects, so nothing is drawn again. If
 * earlier ones were left out but are known here, they stay, so that nothing disappears above what one reads.
 */
export function merge(old: readonly Item[] | null, now: Item[], more: boolean): { items: Item[]; more: boolean; kept: boolean } {
  if (!old?.length) return { items: now, more, kept: false };
  const by = new Map(old.map((i) => [i.id, i]));
  const items = now.map((i) => {
    const was = by.get(i.id);
    return was && same(was, i) ? was : i;
  });
  const first = more && now[0] ? placeOf(old, now[0].id) : -1;
  return first > 0 ? { items: [...old.slice(0, first), ...items], more, kept: true } : { items, more, kept: false };
}

const isOf = (w: Waiting, text: string) => (w.cut ? text.trim().startsWith(w.text.trim()) : w.text.trim() === text.trim());
const read = (waits: readonly Waiting[], item: Item): readonly Waiting[] => {
  const i = item.kind === "user" && item.from === "hic" ? waits.findIndex((w) => isOf(w, item.typed ?? item.text)) : -1;
  return i < 0 ? waits : waits.filter((_, n) => n !== i);
};

/** All of `events`, in order. */
export function follow(live: Live, events: readonly SessionEvent[]): Live {
  let s = live;
  /** `s.items`, once it's a copy that can be changed. */
  let own: Item[] | null = null;
  const change = () => {
    if (!own) s = { ...s, items: (own = [...(s.items ?? [])]) };
    return own;
  };
  const one = (e: SessionEvent) => {
    switch (e.t) {
      case "snap": {
        const coming = e.n === 0 || !s.coming ? { items: [], more: false, later: [] } : s.coming;
        const next = { items: [...coming.items, ...(e.items ?? [])], more: coming.more || !!e.more, later: coming.later };
        if (!e.last) {
          s = { ...s, coming: next, gone: null };
          return;
        }
        const m = merge(s.items, next.items, next.more);
        own = null;
        s = { ...s, items: m.items, more: m.kept ? live.more : m.more, snaps: s.snaps + 1, coming: null, gone: null };
        next.later.forEach(one);
        return;
      }
      case "item": {
        if (s.coming) return void (s = { ...s, coming: { ...s.coming, later: [...s.coming.later, e] } });
        if (!e.item?.id) return;
        const items = change();
        const at = placeOf(items, e.item.id);
        if (at < 0) items.push(e.item);
        // Now it's in the conversation; that it waits no more is said a moment later.
        if (at < 0 && s.waits.length) s = { ...s, waits: read(s.waits, e.item) };
        else items[at] = e.item;
        return;
      }
      case "add": {
        if (s.coming) return void (s = { ...s, coming: { ...s.coming, later: [...s.coming.later, e] } });
        const items = change();
        const at = placeOf(items, e.id);
        if (at >= 0) items[at] = longer(items[at]!, e.text);
        return;
      }
      case "state":
        s = { ...s, state: e.state, since: e.since ?? null, ended: e.ended ?? null, room: e.room === true, programs: e.running === undefined ? null : s.programs };
        return;
      case "programs":
        s = { ...s, programs: place(e.list ?? [], s.programs) };
        return;
      case "agents":
        s = { ...s, helpers: place(e.list ?? [], s.helpers), asks: sameSet(s.asks, e.asks ?? []) };
        return;
      case "jobs":
        s = { ...s, jobs: placeJobs(e.list ?? [], s.jobs) };
        return;
      case "commands":
        s = { ...s, commands: e.list ?? [] };
        return;
      case "waits":
        s = { ...s, waits: e.list ?? [] };
        return;
      case "todos":
        s = { ...s, todos: e.list ?? [] };
        return;
      case "facts":
        s = { ...s, model: e.model === undefined ? s.model : e.model, level: e.level === undefined ? s.level : e.level, context: e.context === undefined ? s.context : e.context, server: e.own === false ? null : s.server };
        return;
      case "server": {
        const { t: _, ...server } = e;
        s = { ...s, server };
        return;
      }
      case "replies":
        s = { ...s, replies: e.allowed, files: e.files === true, browse: e.browse === true, parts: e.parts === true, interrupt: e.interrupt === true, agents: e.agents === true, steer: e.steer === true, ready: e.ready === true, helpers: e.agents === true ? s.helpers : null, jobs: e.jobs === true ? s.jobs : null };
        return;
      case "gone":
        s = { ...s, gone: e.why ?? "lost", coming: null, waits: [], server: null };
    }
  };
  events.forEach(one);
  return s;
}

/** A message with all that pi did until the next one. */
export interface Turn {
  key: string;
  user: Extract<Item, { kind: "user" }> | null;
  rest: Item[];
}

/** The items by message. Turns that didn't change stay the same objects. */
export function turnsOf(items: readonly Item[], before: readonly Turn[]): Turn[] {
  const out: Turn[] = [];
  let from = 0;
  const close = (to: number) => {
    if (to === from) return;
    const first = items[from]!;
    const user = first.kind === "user" ? first : null;
    const old = before[out.length];
    const start = from + (user ? 1 : 0);
    const kept = old && old.user === user && old.rest.length === to - start && old.rest.every((x, i) => x === items[start + i]);
    out.push(kept ? old : { key: first.id, user, rest: items.slice(start, to) });
    from = to;
  };
  items.forEach((x, i) => x.kind === "user" && close(i));
  close(items.length);
  return out;
}

/** What was set or run in between, which says nothing about the answer before it. */
const ASIDE = new Set(["model", "thinking", "command", "compacted"]);
/** What pi did, and apart from it such lines at the end. Of a level that was changed a few times in a row only the last counts. */
export function apart(rest: readonly Item[]): { rest: Item[]; after: NoteItem[] } {
  const all = rest.filter((x, i) => { const next = rest[i + 1]; return !(x.kind === "note" && x.sort === "thinking" && next?.kind === "note" && next.sort === "thinking"); });
  const after: NoteItem[] = [];
  for (let x = all.at(-1); x?.kind === "note" && ASIDE.has(x.sort ?? ""); x = all.at(-1)) after.unshift(all.pop() as NoteItem);
  return { rest: all, after };
}

/** What pi does between two texts belongs together: a list of short lines. */
export type Block = { key: string; steps: Array<Extract<Item, { kind: "tool" | "thinking" }>> } | { key: string; item: Exclude<Item, { kind: "tool" | "thinking" }> };
export function blocksOf(rest: readonly Item[]): Block[] {
  const out: Block[] = [];
  for (const item of rest) {
    if (item.kind !== "tool" && item.kind !== "thinking") {
      out.push({ key: item.id, item });
      continue;
    }
    const last = out[out.length - 1];
    if (last && "steps" in last) last.steps.push(item);
    else out.push({ key: `s-${item.id}`, steps: [item] });
  }
  return out;
}

// ---- messages from here ----

export interface Sent {
  key: string;
  text: string;
  files?: readonly Attached[];
  /** Only its beginning is known here. */
  cut?: boolean;
  /** How much of the files has left this computer, 0 to 1. */
  part?: number;
  /** `there`: pi has it, and reads it when it can. */
  state: "sending" | "there" | "failed";
  why?: string;
  /** To a helper, by the main agent. */
  by?: "agent"; who?: string; asks?: boolean;
  /** The items known when it was sent end here. */
  after: string | null;
}

/** A file for a message, or a picture with the address to show it. `file`: null while it's being prepared. */
export interface Attached { key: string; name: string; size: number; file: File | null; picture?: string }

/** With those that wait in pi and that this page doesn't know: it was loaded anew, or they were sent from another one. They were there first. */
export function withWaits(sent: readonly Sent[], waits: readonly Waiting[]): readonly Sent[] {
  if (!waits.length) return sent;
  const mine = sent.filter((m) => m.state !== "failed");
  const known = (test: (m: Sent) => boolean) => { const i = mine.findIndex(test); return i >= 0 && mine.splice(i, 1).length > 0; };
  // What looks like a password is hidden in what pi says, so that one is told by its place.
  const others = waits.filter((w) => !known((m) => isOf(w, m.text))).filter((w) => !(w.text.includes("[hidden]") && known(() => true)));
  if (!others.length) return sent;
  return [
    ...others.map((w, i): Sent => ({ key: `waits-${i}-${w.text.slice(0, 40)}`, text: w.text, cut: w.cut, state: "there", after: null, ...(w.files ? { files: w.files.map((name) => ({ key: name, name, size: 0, file: null })) } : {}) })),
    ...sent,
  ];
}

/** Takes away what has arrived in the conversation: for each one, the first message with its text that came after it was sent. One
 * that failed can still have arrived: only the answer was lost. */
export function settle(sent: readonly Sent[], items: readonly Item[], arrived?: (m: Sent, item: UserItem) => void): readonly Sent[] {
  if (!sent.length) return sent;
  const used = new Set<string>();
  const left = sent.filter((m) => {
    const from = m.after === null ? 0 : placeOf(items, m.after) + 1;
    for (let i = from; i < items.length; i++) {
      const it = items[i]!;
      if (it.kind !== "user" || it.from !== "hic" || used.has(it.id) || !isOf({ text: it.typed ?? it.text, cut: it.typed === undefined && it.cut }, m.text)) continue;
      used.add(it.id);
      arrived?.(m, it);
      return false;
    }
    return true;
  });
  return left.length === sent.length ? sent : left;
}
