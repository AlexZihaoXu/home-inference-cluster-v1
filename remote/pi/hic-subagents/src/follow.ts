// The helpers and workflows as HIC's pages see them: which there are and how far each is, and what one does while somebody has it open.
// Steps are sent whole each time: there are few of them, and they change in the middle.

import { seal } from "../../hic-core/src/feed.ts";
import type { HelpersPage } from "../../hic-core/src/hub.ts";
import { countOf, flowOver, flowTokens, isFlow, partNow, treeOf, type Flow } from "./flows.ts";
import { drafts, isOver, paceOf, tokensOf, workedFor, type Helper, type Helpers } from "./helpers.ts";
import { oneLine, PART_BYTES, sizeOf, type Helper as Listed, type Item, type Said } from "../../hic-core/src/protocol.ts";
import { hideSecrets } from "../../hic-core/src/secrets.ts";

/** Pages are told so often at most; that one began or is over, at once. */
const EVERY = 1000;
/** What changes together, like the helpers of a workflow that all begin, is said together. */
const TOGETHER = 150;
/** Of a tree and the steps beside it in one message, which may have 256 KB; and how large a tree goes out less often. */
const BOTH = 238_000, LARGE = 60_000, SLOWER = 3000, RESULT = 16_000;
/** `FLOWS`: of the list, the newest workflows. */
const LIST = 50, ITEMS = 100, FLOWS = 5;

export interface FollowOptions {
  helpers: Helpers;
  say: (m: Said) => void;
  /** Whether a page has the session open. */
  open: () => boolean;
  secrets: () => readonly string[];
  /** The item of a step in the conversation, by pi's id of the call. */
  itemOf: (call: string) => string | undefined;
  stop: (h: Helper) => Promise<boolean>;
  /** Tells one something more, for the user; or why not. `interrupt`: its step is ended for it, and without a text for what waits. */
  write?: (h: Helper, text: string | undefined, interrupt?: boolean) => string | undefined;
  flows?: () => Flow[];
  /** The steps of the main agent that wait for a reply, by pi's id of the call. */
  asks?: () => readonly string[];
  stopFlow?: (f: Flow) => Promise<boolean>;
  /** What a helper of a workflow did, when it's no longer in the list. */
  kept?: (id: unknown) => Past | undefined;
}
interface Past { id: string; items: Item[] }
type One = Helper | Flow | Past;
const isPast = (x: One): x is Past => "items" in x;

export class Follow implements HelpersPage {
  private readonly o: FollowOptions;
  /** Who looks at which, and what it was told last. */
  private readonly looks = new Map<string, { h: One; told: string; /** Not before: a large tree goes out less often. */ next?: number }>();
  /** Steps that are over don't change, and hiding secrets in them costs the most. */
  private readonly sealed = new WeakMap<One, Map<string, Item>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private list = false;
  private told = 0;
  private soon: ReturnType<typeof setTimeout> | undefined;
  private readonly dirty = new Set<One>();
  constructor(o: FollowOptions) { this.o = o; }

  private line(s: string): string { return oneLine(hideSecrets(s.slice(0, 4000), this.o.secrets()), 200); }
  private listed(h: Helper): Listed {
    const call = this.o.itemOf(h.call), writes = drafts(h);
    return {
      id: h.id, ...(h.name ? { name: this.line(h.name) } : {}), task: this.line(h.label ?? h.prompt), state: h.state, ms: Math.max(0, workedFor(h)), steps: h.steps, tokens: tokensOf(h), ...(h.mind ? { model: h.mind.model, ...(h.mind.level ? { level: h.mind.level } : {}) } : {}), ...(paceOf(h) ? { speed: paceOf(h)! } : {}),
      ...(h.now ? { now: { tool: h.now.tool, what: this.line(h.now.what || h.now.name) } } : writes ? { writes: writes === true ? writes : { tool: writes.tool, what: writes.tool === "run" ? "" : this.line(writes.what || writes.name) } } : {}), ...(h.background || h.workflow ? { background: true } : {}), ...(h.ready ? { ready: true } : {}), ...(h.awaits ? { awaits: h.awaits } : {}), ...(this.o.helpers.hears(h) ? { tells: true } : {}), ...(call ? { call } : {}), ...(h.workflow ? { workflow: h.workflow } : {}),
    };
  }
  private listedFlow(f: Flow): Listed {
    const call = this.o.itemOf(f.call), n = countOf(f);
    return { id: f.id, task: this.line(f.title), state: f.state, ms: Math.max(0, (f.ended ?? Date.now()) - f.started), steps: n.done + n.failed, tokens: flowTokens(f), background: true, ...(call ? { call } : {}), flow: { ...(f.phase ? { phase: this.line(f.phase) } : {}), ...n } };
  }
  /** Which there are, to every page. */
  tell(): void {
    this.list = false;
    clearTimeout(this.soon);
    this.soon = undefined;
    if (!this.o.open()) return;
    this.told = Date.now();
    const flows = this.flows.slice(-FLOWS), most = LIST - flows.length;
    const all = this.o.helpers.list(), asks = (this.o.asks?.() ?? []).flatMap((c) => this.o.itemOf(c) ?? []), works = all.filter((h) => !isOver(h) || h.ready), over = all.filter((h) => !works.includes(h)).slice(-Math.max(0, most - works.length) || all.length);
    this.o.say({ t: "agents", list: [...flows.map((f) => this.listedFlow(f)), ...all.filter((h) => works.includes(h) || over.includes(h)).slice(-most).map((h) => this.listed(h))], ...(asks.length > 0 ? { asks } : {}) });
  }
  changed(h: One, state: boolean): void {
    if (!state) this.list = true;
    else if (Date.now() - this.told >= TOGETHER) this.tell();
    else { this.soon ??= setTimeout(() => { this.soon = undefined; try { this.tell(); } catch { /* with the next change */ } }, TOGETHER); this.soon.unref?.(); }
    if ([...this.looks.values()].some((l) => l.h === h)) this.dirty.add(h);
    if (this.o.open() || this.dirty.size > 0) this.later();
  }

  private get flows(): Flow[] { return this.o.flows?.() ?? []; }
  /** A workflow is one of them, and its helpers aren't counted beside it. */
  get running(): number { return this.o.helpers.running().filter((h) => !h.workflow).length + this.flows.filter((f) => !flowOver(f)).length; }
  /** Only one of ours, by the whole name that it has here. */
  private find(id: unknown): One | undefined { return this.o.helpers.list().find((h) => h.id === id) ?? this.flows.find((f) => f.id === id) ?? this.o.kept?.(id); }
  is(id: unknown): boolean { return typeof id === "string" && /^[aw]\d+$/.test(id); }
  async end(id: unknown): Promise<string | undefined> {
    const h = this.find(id);
    return !h ? "unknown" : isPast(h) ? undefined : (await (isFlow(h) ? this.o.stopFlow?.(h) : this.o.stop(h))) ? undefined : "stays";
  }
  write(id: unknown, text: string | undefined, interrupt = false): string | undefined {
    const h = this.find(id);
    if (!h || isFlow(h)) return "unknown";
    const why = isPast(h) ? "over" : this.o.write ? this.o.write(h, text, interrupt) : "unknown";
    // Whoever wrote it sees it at once.
    if (why === undefined) for (const [to, l] of this.looks) if (l.h === h) this.steps(to);
    return why;
  }

  // ---- what one does ----

  look(to: string, id: unknown): void {
    const h = this.find(id);
    if (!h || (!this.looks.has(to) && this.looks.size >= 8)) { this.o.say({ t: "agent", to, gone: true }); return; }
    this.looks.set(to, { h, told: "" });
    this.steps(to);
  }
  unlook(to: string): void { this.looks.delete(to); }
  /** What was sent got lost on the way. */
  again(): void { for (const [to, l] of this.looks) { l.told = ""; this.steps(to); } }
  close(): void { this.looks.clear(); this.dirty.clear(); clearTimeout(this.timer); clearTimeout(this.soon); this.timer = this.soon = undefined; }

  /** As many of the newest as go in. */
  private items(h: One, most = PART_BYTES): { items: Item[]; cut: boolean } {
    const all = isPast(h) ? h.items : isFlow(h) ? flowItems(h) : this.o.helpers.items(h), kept = this.sealed.get(h) ?? new Map<string, Item>(), out: Item[] = [];
    this.sealed.set(h, kept);
    let bytes = 0;
    for (let i = all.length - 1; i >= 0 && out.length < ITEMS; i--) {
      const item = all[i]!, settled = item.kind === "tool" ? item.state !== "running" : i < all.length - 3, key = `${item.id}${item.kind === "tool" ? `${item.state}${item.waits ? " waits" : ""}` : ""}`;
      let s = settled ? kept.get(key) : undefined;
      if (!s) { s = seal(item, this.o.secrets()); if (settled) kept.set(key, s); }
      bytes += sizeOf(s) + 1;
      if (bytes > most && (out.length > 0 || most < PART_BYTES)) break;
      out.push(s);
    }
    return { items: out.reverse(), cut: out.length < all.length };
  }
  private steps(to: string): void {
    const l = this.looks.get(to);
    if (!l) return;
    const flow = isFlow(l.h) ? treeOf(l.h, (s) => this.line(s)) : undefined, size = flow ? sizeOf(flow.tree) : 0;
    const { items, cut } = this.items(l.h, Math.min(PART_BYTES, BOTH - size)), now = JSON.stringify([items, flow]);
    if (now === l.told) return;
    l.told = now;
    l.next = size > LARGE ? Date.now() + SLOWER : 0;
    this.o.say({ t: "agent", to, id: l.h.id, items, ...(cut ? { cut } : {}), ...(flow ? { tree: flow.tree, ...(flow.cut ? { treeCut: true } : {}) } : {}) });
  }
  private later(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      try {
        const all = new Set(this.dirty);
        this.dirty.clear();
        for (const [to, l] of this.looks) if (all.has(l.h)) { if (Date.now() < (l.next ?? 0) && !(isFlow(l.h) && flowOver(l.h))) { this.dirty.add(l.h); this.later(); } else this.steps(to); }
        if (this.list) this.tell();
      } catch { this.close(); }
    }, EVERY);
    this.timer.unref?.();
  }
}

/** What happened in a workflow, as steps: its phases and lines, a step for each helper that has begun, and its result. */
export function flowItems(f: Flow): Item[] {
  const out: Item[] = [{ kind: "user", id: `${f.id}.task`, at: f.started, text: f.title, images: 0, from: "pi" }];
  f.events.forEach((e, i) => {
    const id = `${f.id}.${i}`;
    if (!("part" in e)) { out.push({ kind: "note", id, at: e.at, sort: "other", text: "phase" in e ? e.phase : e.log }); return; }
    const p = partNow(e.part);
    if (p.state === "waiting") return;
    out.push({ kind: "tool", id, at: e.at, tool: "other", name: "agent", what: p.label, state: p.state === "done" ? "ok" : p.state === "running" || p.state === "stopping" ? "running" : "error", ms: p.ms, ...(p.error ? { out: p.error } : {}) });
  });
  f.failures.forEach((text, i) => out.push({ kind: "note", id: `${f.id}.f${i}`, at: f.ended ?? f.started, sort: "error", text }));
  if (f.error) out.push({ kind: "note", id: `${f.id}.error`, at: f.ended ?? f.started, sort: "error", text: f.error });
  if (f.result) out.push({ kind: "text", id: `${f.id}.result`, at: f.ended ?? f.started, text: f.result.length > RESULT ? `${f.result.slice(0, RESULT)}\n…` : f.result });
  return out;
}
