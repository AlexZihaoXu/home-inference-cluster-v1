// A workflow as it's kept: what it's about, its helpers, and what happened. workflow.ts runs it; tell.ts, look.ts and follow.ts say how
// far it is. Its tree is phase > parallel or pipeline > item > helper, as the script called them (sandbox.ts says where a call stands).

import { drafts, paceOf, tokensOf, workedFor, type Helper, type Mind } from "./helpers.ts";
import { oneLine, sizeOf, type FlowCount, type FlowNow, type TreeNode } from "../../hic-core/src/protocol.ts";
import type { Place } from "./sandbox.ts";

/** One helper of a workflow, also after helpers.ts has forgotten it. */
export interface Part { /** In the tree. */ node: string; step?: number; label: string; state: Helper["state"]; id?: string; helper?: Helper | undefined; steps: number; ms: number; tokens: number; mind?: Mind | undefined; speed?: number | undefined; error?: string }
/** A branch of the tree, with what is below it in the order of the script. `n`: how many parts it was given; `steps`: of a pipeline; `step`: which one of them an
 * item is at, or something below it belongs to; `index`: which item; `error`: why it gave null. */
export interface Branch { node: string; kind: "phase" | "parallel" | "pipeline" | "item"; title: string; n?: number; steps?: number; step?: number; index?: number; error?: string; below: (Branch | Part)[] }
/** What the conversation keeps of one, for when pi is opened again. */
export interface FlowCopy { id: string; title: string; call: string; state: Flow["state"]; at: number; ms: number; tokens: number; count: FlowCount; phase?: string; error?: string; tree: TreeNode[]; /** pi was closed while it ran. */ closed?: true }
export interface Flow {
  /** "w1" */
  id: string; title: string; call: string; started: number; ended?: number;
  state: "running" | "stopping" | "done" | "failed" | "stopped";
  by?: "user" | "model" | "reload" | "closed";
  phase?: string;
  parts: Part[];
  tree: (Branch | Part)[];
  /** It's from before pi was closed: this is all there is of its helpers. */
  copy?: Pick<FlowCopy, "count" | "tokens" | "tree">;
  /** What happened, in order: a phase, a word, a helper. */
  events: ({ at: number } & ({ phase: string } | { log: string } | { part: Part }))[];
  /** What of it gave null, and why. */
  failures: string[];
  /** The script's result as text; or what went wrong. */
  result?: string; error?: string;
}
export const isFlow = (x: object): x is Flow => "parts" in x;
export const flowOver = (f: Pick<Flow, "state">): boolean => f.state !== "running" && f.state !== "stopping";

/** One of its helpers right now. */
export const partNow = (p: Part): Part => (p.helper ? { ...p, state: p.helper.state, steps: p.helper.steps, ms: workedFor(p.helper), tokens: tokensOf(p.helper), mind: p.helper.mind ?? p.mind, speed: paceOf(p.helper) } : p);
const count = (parts: readonly Part[]): FlowCount => {
  const all = parts.map((p) => partNow(p).state), n = (...s: string[]) => all.filter((x) => s.includes(x)).length;
  return { total: all.length, done: n("done"), failed: n("failed", "stopped"), running: n("running", "stopping"), waiting: n("waiting") };
};
export const countOf = (f: Flow): FlowNow => f.copy?.count ?? count(f.parts);
export const flowTokens = (f: Flow): number => f.copy?.tokens ?? f.parts.reduce((n, p) => n + partNow(p).tokens, 0);

// ---- the tree ----

const NODES = 600, BYTES = 180_000;
const isPart = (x: Branch | Part): x is Part => "label" in x;

/** Puts things where they belong while the script runs. What it says of places is only used to draw: one that can't be true is as none. */
export class Tree {
  private readonly f: Flow;
  private readonly groups = new Map<number, Branch>();
  private phase: Branch | undefined;
  private n = 0;
  constructor(f: Flow) { this.f = f; }

  private place(at: unknown): Place | undefined {
    const p = (at !== null && typeof at === "object" ? at : {}) as Partial<Place>, whole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
    return whole(p.g) && whole(p.i) && this.groups.has(p.g) ? { g: p.g, i: p.i, ...(whole(p.step) && p.step > 0 ? { step: p.step } : {}), title: oneLine(p.title, 200) } : undefined;
  }
  private item(p: Place): Branch {
    const g = this.groups.get(p.g)!, i = g.below.findLastIndex((x) => !isPart(x) && x.index! <= p.i), there = g.below[i] as Branch | undefined;
    if (there?.index === p.i) return there;
    const item: Branch = { node: `${g.node}.${p.i + 1}`, kind: "item", title: p.title ?? "", index: p.i, below: [] };
    g.below.splice(i + 1, 0, item);
    return item;
  }
  private below(at: Place | undefined): (Branch | Part)[] {
    if (!at) return this.phase ? this.phase.below : this.f.tree;
    const item = this.item(at);
    if (at.step) item.step = Math.max(item.step ?? 0, at.step);
    return item.below;
  }

  begins(title: string, at: unknown): void {
    // Inside of a part it's only a word on how far that is.
    if (this.place(at) || this.phase?.title === title) return;
    this.phase = { node: `p${++this.n}`, kind: "phase", title, below: [] };
    this.f.tree.push(this.phase);
  }
  group(id: unknown, kind: unknown, n: unknown, steps: unknown, at: unknown): void {
    if (!Number.isSafeInteger(id) || this.groups.has(id as number) || (kind !== "parallel" && kind !== "pipeline")) return;
    const p = this.place(at), g: Branch = { node: `g${String(id)}`, kind, title: "", ...(Number.isSafeInteger(n) ? { n: n as number } : {}), ...(kind === "pipeline" && Number.isSafeInteger(steps) ? { steps: steps as number } : {}), ...(p?.step ? { step: p.step } : {}), below: [] };
    this.below(p).push(g);
    this.groups.set(id as number, g);
  }
  helper(part: Part, at: unknown): void {
    const p = this.place(at);
    if (p?.step) part.step = p.step;
    this.below(p).push(part);
  }
  failed(at: unknown, error: string): void {
    const p = this.place(at), item = p && this.groups.get(p.g)!.below.find((x): x is Branch => !isPart(x) && x.index === p.i);
    if (item) item.error = error;
  }
}

const helpersOf = (b: Branch): Part[] => b.below.flatMap((x) => (isPart(x) ? [x] : helpersOf(x)));
/** All of it, parents first. Too much for a page: the items that are over lose what is below them, the oldest first, and then go themselves. `line` makes one line of a text and hides
 * what is secret. */
export function treeOf(f: Flow, line: (s: string) => string = (s) => oneLine(s), most = NODES, bytes = BYTES): { tree: TreeNode[]; cut: boolean } {
  if (f.copy) return { tree: f.copy.tree, cut: false };
  const over = flowOver(f), folded = new Set<Branch>(), gone = new Set<Branch>(), items = new Set<Branch>();
  const make = () => {
    const out: TreeNode[] = [];
    const walk = (all: readonly (Branch | Part)[], parent?: string) => {
      for (const x of all) {
        const up = parent === undefined ? {} : { parent }, step = x.step ? { step: x.step } : {};
        if (isPart(x)) {
          const p = partNow(x), now = p.helper?.now, writes = p.helper && drafts(p.helper);
          out.push({ id: p.node, ...up, kind: "helper", title: line(p.label), state: p.state, ...(p.id ? { helper: p.id } : {}), ...step, ...(p.state === "waiting" ? {} : { ms: Math.max(0, p.ms), steps: p.steps, tokens: p.tokens, ...(p.speed ? { speed: p.speed } : {}) }), ...(p.mind ? { model: p.mind.model, ...(p.mind.level ? { level: p.mind.level } : {}) } : {}), ...(now ? { now: { tool: now.tool, what: line(now.what || now.name) } } : writes ? { writes: writes === true ? writes : { tool: writes.tool, what: writes.tool === "run" ? "" : line(writes.what || writes.name) } } : {}), ...(p.helper?.awaits ? { awaits: p.helper.awaits } : {}), ...(p.error ? { error: line(p.error) } : {}) });
          continue;
        }
        if (gone.has(x)) continue;
        const those = helpersOf(x), n = count(those);
        // A `parallel` of nothing, or one whose parts needed no helper.
        if (n.total === 0 && x.kind !== "phase") continue;
        const state = n.running > 0 ? "running" : n.waiting > 0 ? "waiting" : x.error || (n.total > 0 && n.failed === n.total) ? (those.length > 0 && those.every((p) => partNow(p).state === "stopped") ? "stopped" : "failed") : x === f.tree.at(-1) && !over ? "running" : "done";
        if (x.kind === "item" && state !== "running" && state !== "waiting") items.add(x);
        const only = x.kind === "item" && x.below.length === 1 && isPart(x.below[0]!) ? x.below[0]!.label : "";
        out.push({ id: x.node, ...up, kind: x.kind, title: line(x.title || only), state, count: n, ...(x.n === undefined ? {} : { n: x.n }), ...(x.steps === undefined ? {} : { steps: x.steps }), ...step, ...(x.error ? { error: line(x.error) } : {}) });
        if (!folded.has(x)) walk(x.below, x.node);
      }
    };
    walk(f.tree);
    return out;
  };
  let tree = make();
  const large = () => tree.length > most || sizeOf(tree) > bytes;
  if (!large()) return { tree, cut: false };
  // (In tenths: each time all of it is made again.)
  const ended = [...items], by = Math.max(1, Math.ceil(ended.length / 10));
  for (const less of [folded, gone]) for (let i = 0; i < ended.length && large(); i += by) { for (const x of ended.slice(i, i + by)) less.add(x); tree = make(); }
  while (large()) tree = tree.slice(0, Math.floor(tree.length * 0.9));
  return { tree, cut: true };
}
export const copyOf = (f: Flow, line: (s: string) => string): FlowCopy => ({
  id: f.id, title: line(f.title), call: f.call, state: f.state, at: f.started, ms: Math.max(0, (f.ended ?? Date.now()) - f.started), tokens: flowTokens(f), count: { ...countOf(f) }, ...(f.phase ? { phase: line(f.phase) } : {}), ...(f.error ? { error: line(f.error) } : {}), tree: treeOf(f, line, 250, 50_000).tree,
});
export function flowFrom(c: FlowCopy): Flow {
  // What still worked then doesn't any more. (What its helpers did is gone, and their ids begin again: none of them can be opened.)
  const ended = <T extends { state: Flow["state"] | "waiting" }>(x: T): T => (x.state === "running" || x.state === "waiting" || x.state === "stopping" ? { ...x, state: "stopped", now: undefined } : x), n = c.count;
  return { id: c.id, title: c.title, call: c.call, state: ended(c).state, started: c.at, ended: c.at + c.ms, ...(c.phase ? { phase: c.phase } : {}), ...(c.error ? { error: c.error } : {}), parts: [], tree: [], events: [], failures: [], copy: { tokens: c.tokens, tree: c.tree.map((n) => { const { helper: _, ...rest } = ended(n); return rest; }), count: { ...n, failed: n.failed + n.running + n.waiting, running: 0, waiting: 0 } } };
}
