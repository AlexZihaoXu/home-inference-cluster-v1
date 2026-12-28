// When admins should know that a node's model can't be used, and that it's back. Worked out once a second from what the pool knows
// (nodes/pool.ts), in memory only.

import type { ComputeNode } from "../nodes/node.ts";

export const NODES = {
  /** A node that is back sooner needs no notification, */
  awayMs: 60_000,
  /** nor one that is loading its model, which takes a minute or two: also after a start that nobody here asked for. */
  startMs: 5 * 60_000,
  /** Nodes that went away together aren't noticed in the same moment: those that have been away for so long are told with the first. */
  togetherMs: 30_000,
  /** So long the first one that is back waits for the others: a node that is down is asked every 30 s. */
  backMs: 45_000,
  /** An engine that is off for so long was stopped by somebody. For a moment it's also off when the whole node ends. */
  stoppedMs: 20_000,
};

/** `asked`: an admin wants it so. `busy`: it answers, and an admin has it stop or restart. `stopped`: the engine was told to stop. */
export type NodeIs = "here" | "starting" | "busy" | "stopped" | "asked" | "away" | "unknown";
export interface NodeView { id: string; name: string; is: NodeIs; /** Why it's away, for people. */ why: string }

/** Null: it isn't there for answers. */
export function viewOf(n: ComputeNode): NodeView | null {
  if (!n.row.keys.inference || n.engine === "none") return null;
  return { id: n.id, name: n.name, is: isNow(n), why: whyOf(n) };
}

function isNow(n: ComputeNode): NodeIs {
  if (n.row.paused || n.row.removing || (n.after && n.after.what !== "restart") || n.stopped) return "asked";
  if (n.after) return "busy";
  if (n.unknown) return "unknown";
  if (n.problem) return "away";
  return ({ ready: "here", starting: "starting", draining: "busy", stopping: "busy", stopped: "stopped", failed: "away", tripped: "away", none: "asked" } as const)[n.engine];
}

function whyOf(n: ComputeNode): string {
  if (n.problem) return n.problem.problem === "unreachable" ? "It can't be reached." : "It refuses access.";
  if (n.engine === "starting") return "It has been starting for a while.";
  if (n.engine === "failed" && !n.trip?.restarts) return "It stopped with an error.";
  if (n.trip?.restarts) return "Low memory: it starts again by itself.";
  return n.trip?.lowMemory ? "Low memory: it stays off until somebody starts it." : "It stopped to protect the machine, and stays off until somebody starts it.";
}

/** `down`: all that are away now, the ones told before too. `back`: those that are here again, `away`: for how long the longest was, in ms,
 * and `still`: the ones that aren't. */
export type NodeNews = { down: NodeView[] } | { back: NodeView[]; away: number; still: NodeView[] };

interface Track {
  view: NodeView;
  /** Since when it can't be used. */
  since: number | null;
  told: boolean;
  /** When it was here again after it was told. */
  back: number | null;
  stopped: number | null;
  /** Somebody stopped it: what happens to the machine then is theirs, too. */
  quiet: boolean;
}

export class Away {
  private readonly nodes = new Map<string, Track>();

  constructor(private readonly says: (news: NodeNews) => void, private readonly now: () => number = Date.now) {}

  /** Once a second, with all nodes. */
  tick(views: NodeView[]) {
    const now = this.now();
    const there = new Set(views.map((v) => v.id));
    for (const id of this.nodes.keys()) if (!there.has(id)) this.nodes.delete(id);
    for (const v of views) this.see(v, now);

    const all = [...this.nodes.values()];
    const gone = (t: Track) => (t.since === null || t.told || t.quiet ? -1 : now - t.since);
    const due = (t: Track) => (t.view.is === "away" && gone(t) >= NODES.awayMs) || (t.view.is === "starting" && gone(t) >= NODES.startMs);
    if (all.some(due)) {
      for (const t of all) if (due(t) || (t.view.is === "away" && gone(t) >= NODES.togetherMs)) t.told = true;
      this.says({ down: all.filter((t) => t.told && t.back === null).map((t) => t.view) });
    }
    const back = all.filter((t) => t.told && t.back !== null);
    const still = all.filter((t) => t.told && t.back === null);
    if (back.length && (!still.length || now - Math.min(...back.map((t) => t.back!)) >= NODES.backMs)) {
      const away = Math.max(...back.map((t) => t.back! - t.since!));
      for (const t of back) [t.since, t.told, t.back] = [null, false, null];
      this.says({ back: back.map((t) => t.view), away, still: still.map((t) => t.view) });
    }
  }

  private see(view: NodeView, now: number) {
    let t = this.nodes.get(view.id);
    if (!t) this.nodes.set(view.id, (t = { view, since: null, told: false, back: null, stopped: null, quiet: false }));
    t.view = view;
    const forget = () => void ([t.since, t.told, t.back] = [null, false, null]);
    if (view.is === "stopped") {
      t.stopped ??= now;
      if (now - t.stopped < NODES.stoppedMs) return;
      t.quiet = true;
      return forget();
    }
    t.stopped = null;
    if (view.is === "unknown") return;
    if (view.is === "asked") {
      t.quiet = false;
      return forget();
    }
    if (view.is === "away") {
      if (!t.quiet) t.since ??= now;
      t.back = null;
      return;
    }
    t.quiet = false;
    if (view.is === "starting") t.since ??= now;
    else if (!t.told) t.since = null;
    t.back = view.is === "here" && t.told ? (t.back ?? now) : null;
  }
}

/** Who is meant, in a notification: by name if it may say that and they are few. */
const who = (list: NodeView[], names: boolean) => (names && list.length <= 3 ? words(list.map((n) => n.name)) : list.length === 1 ? "A node" : `${list.length} nodes`);
const words = (list: string[]) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);
const are = (list: NodeView[]) => (list.length === 1 ? "is" : "are");

/** What a notification says about it. `names`: whether it may name the nodes. */
export function textOf(news: NodeNews, names: boolean): { title: string; body: string } {
  if ("down" in news) return { title: `${who(news.down, names)} ${are(news.down)} offline`, body: news.down.length === 1 ? `Its model can't answer. ${news.down[0]!.why}` : "Their models can't answer." };
  const { back, away, still } = news;
  const rest = !still.length ? "" : names && still.length <= 3 ? ` ${who(still, true)} ${are(still)} still offline.` : ` ${still.length} ${still.length === 1 ? "other is" : "others are"} still offline.`;
  return { title: `${who(back, names)} ${are(back)} back`, body: `${back.length === 1 ? "It was away for" : "They were away for up to"} ${lasted(away)}.${rest}` };
}

function lasted(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const days = Math.floor(h / 24);
  return `${days} ${days === 1 ? "day" : "days"}${h % 24 ? ` ${h % 24} h` : ""}`;
}
