// A workflow of pi: a script that has helpers work in steps. Its tree, worked out from the list that pi sends: what belongs together, which
// rows there are, where a key goes, and the words. No React here, so it can be tested with bun test.

import { runs } from "./running";
import type { FlowCount, FlowNode, Helper, Item, PlacedHelper, PlacedNode } from "./types";
import { lasting } from "./words";

/** One in the list that is a workflow itself. */
export type PlacedFlow = PlacedHelper & { flow: FlowCount };
export const isFlow = (h: object): h is PlacedFlow => "flow" in h && !!h.flow;
/** What stands in the lists: a workflow is one entry, and its helpers aren't listed beside it. */
export function topLevel(list: readonly PlacedHelper[]): PlacedHelper[] {
  const flows = new Set(list.filter(isFlow).map((f) => f.id));
  return list.filter((h) => !h.workflow || !flows.has(h.workflow));
}

// ---- the tree ----

/** How many helpers are how far. */
export interface Count { total: number; done: number; failed: number; stopped: number; running: number; waiting: number }
export interface Twig {
  /** Stays the same when what hangs on it grows. */
  id: string;
  /** What is shown: also the only helper of an item, in place of that. */
  n: PlacedNode;
  kids: Twig[];
  count: Count;
  /** In a pipeline: which step this belongs to, or, of an item, is at, and of how many. */
  step?: number;
  of?: number;
}

const NONE: Count = { total: 0, done: 0, failed: 0, stopped: 0, running: 0, waiting: 0 };
const isHelper = (t: Twig) => t.n.kind === "helper";
const one = (state: Helper["state"]): Count => ({ ...NONE, total: 1, [state === "stopping" ? "running" : state]: 1 });
const sum = (all: readonly Count[]): Count => all.reduce((a, b) => ({ total: a.total + b.total, done: a.done + b.done, failed: a.failed + b.failed, stopped: a.stopped + b.stopped, running: a.running + b.running, waiting: a.waiting + b.waiting }), NONE);

/** Of a branch. pi counts also what it left out as there was too much, but it doesn't tell those that were stopped from those that failed. */
function countOf({ count }: PlacedNode, kids: readonly Twig[]): Count {
  const here = sum(kids.map((k) => k.count));
  return count && count.total > here.total ? { ...count, stopped: 0 } : here;
}

/** The branches, in the order of the script. (Parents come before their children, says the server.) */
export function treeOf(nodes: readonly PlacedNode[]): Twig[] {
  const below = new Map<string | undefined, PlacedNode[]>();
  for (const n of nodes) {
    const list = below.get(n.parent);
    if (list) list.push(n); else below.set(n.parent, [n]);
  }
  const make = (n: PlacedNode, above?: PlacedNode): Twig => {
    const kids = (below.get(n.id) ?? []).map((k) => make(k, n));
    // A branch for each of several that do one thing each would say everything twice. (Not if it went wrong after its helper was done.)
    const only = kids.length === 1 && n.kind === "item" && isHelper(kids[0]!) && !(n.state === "failed" && kids[0]!.n.state === "done") && (above?.kind !== "pipeline" || above.steps === 1) ? kids[0]! : null;
    if (only) return { ...only, id: n.id, step: undefined };
    return { id: n.id, n, kids, count: n.kind === "helper" ? one(n.state) : countOf(n, kids), step: n.step, of: n.kind === "item" && above?.kind === "pipeline" ? above.steps : undefined };
  };
  return (below.get(undefined) ?? []).map((n) => make(n));
}

const each = (all: readonly Twig[], f: (t: Twig, above: readonly Twig[]) => void, above: readonly Twig[] = []): void => {
  for (const t of all) {
    f(t, above);
    each(t.kids, f, [...above, t]);
  }
};
/** The helper with this id, and what it hangs on. */
export function findIn(tree: readonly Twig[], helper: string): { twig: Twig; above: readonly Twig[] } | null {
  let found: { twig: Twig; above: readonly Twig[] } | null = null;
  each(tree, (twig, above) => (found ??= twig.n.helper === helper && isHelper(twig) ? { twig, above } : null));
  return found;
}

/** A helper of the tree, as one of the list, which has only the newest. */
export const helperOf = (n: PlacedNode): PlacedHelper => ({ id: n.helper ?? n.id, task: n.title, state: n.state, ms: n.ms, began: n.began, steps: n.steps ?? 0, tokens: n.tokens ?? 0, model: n.model, level: n.level, speed: n.speed, now: n.now });

// ---- its rows ----

export interface FlowRow { id: string; twig: Twig; depth: number; name: string; /** Null: nothing hangs on it. */ open: boolean | null; /** The row that it hangs on. */ above: string | null; /** Its place among those beside it, from 1, and how many they are. */ at: number; of: number }
export function rowsOf(tree: readonly Twig[], isOpen: (t: Twig) => boolean): FlowRow[] {
  const out: FlowRow[] = [];
  const into = (all: readonly Twig[], depth: number, above: string | null) => all.forEach((twig, i) => {
    const open = twig.kids.length ? isOpen(twig) : null;
    out.push({ id: twig.id, twig, depth, name: nameOf(twig, i + 1), open, above, at: i + 1, of: all.length });
    if (open) into(twig.kids, depth + 1, twig.id);
  });
  into(tree, 0, null);
  return out;
}
/** With more than this in a tree, what is over is folded when it's opened. */
export const MUCH = 40;

/** What a key does when the row `id` has the focus: go to another one, or open or close a branch. */
export function moveIn(rows: readonly FlowRow[], id: string, key: string): { to: string } | { toggle: string } | null {
  const i = rows.findIndex((r) => r.id === id), row = rows[i];
  const to = (r: FlowRow | undefined) => (r && r.id !== id ? { to: r.id } : null);
  switch (key) {
    case "ArrowDown": return to(rows[i + 1]);
    case "ArrowUp": return to(rows[i - 1]);
    case "Home": return to(rows[0]);
    case "End": return to(rows.at(-1));
    case "ArrowRight": return row?.open === false ? { toggle: id } : row?.open ? to(rows[i + 1]) : null;
    case "ArrowLeft": return row?.open ? { toggle: id } : row?.above ? { to: row.above } : null;
    default: return null;
  }
}

/** Of rows that begin at `tops` (and end at the last of them): from which to which one they lie between two places. */
export function between(tops: readonly number[], from: number, to: number): [number, number] {
  const at = (y: number) => {
    let [a, b] = [0, tops.length - 1];
    while (a < b) {
      const m = (a + b) >> 1;
      if (tops[m + 1]! <= y) a = m + 1; else b = m;
    }
    return a;
  };
  const n = tops.length - 1;
  return [Math.min(at(from), n), Math.min(at(Math.max(from, to)) + 1, n)];
}

/** Of many beside each other the conversation shows those at work; the others are counted. Of an item on its way through the steps of a
 * pipeline (`stepped`) it only shows the step it's at. `stays`: it ended just now. */
export interface Few { shown: Twig[]; over: Count; more: number; waiting: number }
export const FEW = 6;
export function fewOf(kids: readonly Twig[], stepped = false, stays: (t: Twig) => boolean = () => false): Few {
  if (kids.length <= FEW) return { shown: kids.filter((k) => !stepped || runs(k.n) || stays(k)), over: NONE, more: 0, waiting: 0 };
  const works = kids.filter((k) => k.n.state !== "waiting" && (runs(k.n) || stays(k)));
  const shown = works.slice(0, FEW), over = stepped ? [] : kids.filter((k) => !runs(k.n) && !shown.includes(k));
  return { shown, over: sum(over.map((k) => one(k.count.failed && k.n.state === "done" ? "failed" : k.n.state))), more: works.slice(FEW).filter((k) => runs(k.n)).length, waiting: kids.filter((k) => k.n.state === "waiting").length };
}

// ---- words ----

/** What a branch is called. `at`: which one it is of those beside it. */
export function nameOf({ n }: Twig, at: number): string {
  if (n.title) return n.title;
  switch (n.kind) {
    case "parallel": return "Together";
    case "pipeline": return "Step by step";
    case "phase": return `Phase ${at}`;
    case "item": return `Part ${at}`;
    default: return "A subagent";
  }
}
const some = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** It stands for one helper, also if that was left out. */
const single = (t: Twig) => isHelper(t) || (t.n.kind === "item" && !t.kids.length && t.count.total <= 1);
const byParts = (t: Twig) => (t.n.kind === "parallel" || t.n.kind === "pipeline") && !t.kids.every(single);
/** How far a branch is: "2 of 6 subagents", and once it's over "6 subagents". Of a group its parts are counted. */
export function branchWords(t: Twig): string {
  if (single(t)) return "";
  const parts = byParts(t);
  const all = Math.max(t.n.n ?? 0, t.kids.length);
  const [total, over, word] = parts ? [all, all - t.kids.filter((k) => runs(k.n)).length, "part"] : [t.count.total, t.count.total - t.count.running - t.count.waiting, "subagent"];
  if (!total) return "";
  return runs(t.n) ? `${over} of ${some(total, word)}` : some(total, word);
}
/** And how many of those failed. */
export const badOf = (t: Twig): number => (byParts(t) ? t.kids.filter((k) => k.n.state === "failed").length : t.count.failed);
/** Why a part of a group went wrong, unless one of its helpers says it already. */
export const wrongOf = ({ n, kids, count }: Twig): string => (n.kind === "item" && n.state === "failed" && n.error && !(kids.length && count.failed + count.stopped) ? n.error : "");
/** "4 done, 3 working, 2 waiting"; how many failed is apart, as that is red. */
export const countWords = (n: FlowCount): string => [n.done && `${n.done} done`, n.running && `${n.running} working`, n.waiting && `${n.waiting} waiting`].filter(Boolean).join(", ");
/** How a workflow is, or how it went. `whole`: with what it read and wrote. */
export function flowWords(f: PlacedFlow, now: number, size?: (tokens: number) => string): string {
  const { total, done, failed } = f.flow, tokens = size && f.tokens ? `, ${size(f.tokens)} tokens` : "";
  const bad = failed ? `, ${failed} failed` : "";
  switch (f.state) {
    case "stopping": return "Stopping…";
    case "done": return `Finished after ${lasting(f.ms)}, ${some(total, "subagent")}${bad}${tokens}`;
    case "failed": return `Failed after ${lasting(f.ms)}, ${some(total, "subagent")}${tokens}`;
    case "stopped": return `Stopped after ${lasting(f.ms)}, ${done} of ${some(total, "subagent")} done${tokens}`;
    default: return `${[countWords(f.flow), failed && `${failed} failed`].filter(Boolean).join(", ") || "Beginning"}, ${lasting(now - f.began)}${tokens}`;
  }
}
/** In front of what it's about. */
export function flowVerb(state: Helper["state"]): string {
  switch (state) {
    case "done": return "Ran a workflow";
    case "failed": return "A workflow failed";
    case "stopped": return "Stopped a workflow";
    default: return "Running a workflow";
  }
}

// ---- what else there is to say ----

/** What the script said, what went wrong, and what came out. (The helpers and phases of its steps are in the tree.) */
export function saidOf(items: readonly Item[], nodes: readonly FlowNode[]): { log: string[]; error: string | null; result: string | null } {
  const phases = new Set(nodes.filter((n) => n.kind === "phase").map((n) => n.title));
  const notes = items.flatMap((i) => (i.kind === "note" ? [i] : []));
  const result = items.findLast((i) => i.kind === "text");
  return {
    log: notes.filter((i) => i.sort !== "error" && !phases.has(i.text)).map((i) => i.text),
    error: notes.findLast((i) => i.sort === "error")?.text ?? null,
    result: result?.kind === "text" && result.text.trim() ? result.text : null,
  };
}
