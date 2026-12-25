// The helpers as HIC's pages see them: which there are and how far each is, and what one does while somebody has it open. Steps are
// sent whole each time: there are few of them, and they change in the middle.

import { seal } from "./feed.ts";
import { isOver, tokensOf, workedFor, type Helper, type Helpers } from "./helpers.ts";
import { oneLine, PART_BYTES, sizeOf, type Helper as Listed, type Item, type Said } from "./protocol.ts";
import { hideSecrets } from "./secrets.ts";

/** Pages are told so often at most; that one began or is over, at once. */
const EVERY = 1000;
const LIST = 50, ITEMS = 100;

export interface FollowOptions {
  helpers: Helpers;
  say: (m: Said) => void;
  /** Whether a page has the session open. */
  open: () => boolean;
  secrets: () => readonly string[];
  /** The item of a step in the conversation, by pi's id of the call. */
  itemOf: (call: string) => string | undefined;
  stop: (h: Helper) => Promise<boolean>;
}

export class Follow {
  private readonly o: FollowOptions;
  /** Who looks at which, and what it was told last. */
  private readonly looks = new Map<string, { h: Helper; told: string }>();
  /** Steps that are over don't change, and hiding secrets in them costs the most. */
  private readonly sealed = new WeakMap<Helper, Map<string, Item>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private list = false;
  private readonly dirty = new Set<Helper>();
  constructor(o: FollowOptions) { this.o = o; }

  private line(s: string): string { return oneLine(hideSecrets(s.slice(0, 4000), this.o.secrets()), 200); }
  private listed(h: Helper): Listed {
    const call = this.o.itemOf(h.call);
    return {
      id: h.id, ...(h.name ? { name: this.line(h.name) } : {}), task: this.line(h.label ?? h.prompt), state: h.state, ms: Math.max(0, workedFor(h)), steps: h.steps, tokens: tokensOf(h),
      ...(h.now ? { now: { tool: h.now.tool, what: this.line(h.now.what || h.now.name) } } : {}), ...(h.background ? { background: true } : {}), ...(call ? { call } : {}),
    };
  }
  /** Which there are, to every page. */
  tell(): void {
    this.list = false;
    if (!this.o.open()) return;
    const all = this.o.helpers.list(), works = all.filter((h) => !isOver(h)), over = all.filter(isOver).slice(-Math.max(0, LIST - works.length) || all.length);
    this.o.say({ t: "agents", list: all.filter((h) => works.includes(h) || over.includes(h)).slice(-LIST).map((h) => this.listed(h)) });
  }
  changed(h: Helper, state: boolean): void {
    if (state) this.tell(); else this.list = true;
    if ([...this.looks.values()].some((l) => l.h === h)) this.dirty.add(h);
    if (this.o.open() || this.dirty.size > 0) this.later();
  }

  get running(): number { return this.o.helpers.running().length; }
  /** Only one of ours, by the whole name that it has here. */
  private find(id: unknown): Helper | undefined { return this.o.helpers.list().find((h) => h.id === id); }
  static is(id: unknown): boolean { return typeof id === "string" && /^a\d+$/.test(id); }
  async end(id: unknown): Promise<string | undefined> {
    const h = this.find(id);
    return !h ? "unknown" : (await this.o.stop(h)) ? undefined : "stays";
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
  close(): void { this.looks.clear(); this.dirty.clear(); clearTimeout(this.timer); this.timer = undefined; }

  /** As many of the newest as go in. */
  private items(h: Helper): { items: Item[]; cut: boolean } {
    const all = this.o.helpers.items(h), kept = this.sealed.get(h) ?? new Map<string, Item>(), out: Item[] = [];
    this.sealed.set(h, kept);
    let bytes = 0;
    for (let i = all.length - 1; i >= 0 && out.length < ITEMS; i--) {
      const item = all[i]!, settled = item.kind === "tool" ? item.state !== "running" : i < all.length - 3, key = `${item.id}${item.kind === "tool" ? item.state : ""}`;
      let s = settled ? kept.get(key) : undefined;
      if (!s) { s = seal(item, this.o.secrets()); if (settled) kept.set(key, s); }
      bytes += sizeOf(s) + 1;
      if (bytes > PART_BYTES && out.length > 0) break;
      out.push(s);
    }
    return { items: out.reverse(), cut: out.length < all.length };
  }
  private steps(to: string): void {
    const l = this.looks.get(to);
    if (!l) return;
    const { items, cut } = this.items(l.h), now = JSON.stringify(items);
    if (now === l.told) return;
    l.told = now;
    this.o.say({ t: "agent", to, id: l.h.id, items, ...(cut ? { cut } : {}) });
  }
  private later(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      try {
        const all = new Set(this.dirty);
        this.dirty.clear();
        for (const [to, l] of this.looks) if (all.has(l.h)) this.steps(to);
        if (this.list) this.tell();
      } catch { this.close(); }
    }, EVERY);
    this.timer.unref?.();
  }
}
