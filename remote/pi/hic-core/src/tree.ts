// The open folders of a page's tree, many at once: what is in them, and then only what changes. Nothing here writes, and nothing
// outside of the session's folder is shown (browse.ts).
//
// The folders of all pages are looked at together, one after the other: each is asked for once a second, with one question to the
// disk, and read only if it changed. What a page has is remembered, so that it gets the difference.

import { stat } from "node:fs/promises";
import { join } from "node:path";
import { type Entry, isPath, listIn, marks, placeIn, why, type Why } from "./browse.ts";
import { type Said, sizeOf } from "./protocol.ts";

const EVERY = 1000;
/** Looking never takes more than about a tenth of the time, also on a slow disk. */
const REST = 9;
/** What is read at the same time goes out together, and then so much at once. */
const GATHER = 15, PACE = 120, PART = 64 * 1024;
/** Pages, the open folders of each, and entries in all of them together. */
const TREES = 4, OPEN = 200, ALL = 20_000;
/** Reading a folder costs EACH and its entries: so much at once, then so much a second. Whoever opens others all the time waits. */
const EACH = 50, AT_ONCE = 50_000, A_SECOND = 20_000;
/** A folder that was changed just before it was read is read once more: the time of a second change may be the same. */
const EARLY = 2500;

type Known = { why: Why } | { why?: undefined; id: string; stamp: string; early: boolean; list: Entry[]; more: boolean };
/** What a page has of a folder. `short`: there was no room for all of it. */
interface Has { why?: Why; entries: Map<string, Entry>; more: boolean; short: boolean }
/** `stale`: folders of which it may not have everything. `count`: the entries that it has. */
interface Tree { open: Set<string>; has: Map<string, Has>; stale: Set<string>; count: number }
interface Told { path: string; fresh?: true; list?: Entry[]; gone?: string[]; more?: true; none?: Why }

export interface TreeOptions {
  /** The session's folder. */
  root: () => string;
  say: (m: Said) => void;
  every?: number; pace?: number;
}

export class Trees {
  private readonly o: TreeOptions;
  private readonly trees = new Map<string, Tree>();
  /** How the folders were when they were looked at last, for all pages. */
  private readonly known = new Map<string, Known>();
  /** Nobody has looked at these yet. */
  private readonly anew = new Set<string>();
  private running = false;
  /** What reading cost lately, as of `readAt`. */
  private lately = 0;
  private readAt = 0;
  private wake: (() => void) | undefined;
  private telling: ReturnType<typeof setTimeout> | undefined;
  constructor(o: TreeOptions) { this.o = o; }

  /** A page has these folders open now, besides the session's own ("") which always is. */
  look(to: string, open: unknown): void {
    let t = this.trees.get(to);
    if (!t) {
      if (this.trees.size >= TREES) { this.o.say({ t: "tree", to, gone: true }); return; }
      this.trees.set(to, t = { open: new Set(), has: new Map(), stale: new Set(), count: 0 });
    }
    const now = new Set(["", ...(Array.isArray(open) ? open.slice(0, OPEN).filter(isPath) : [])]);
    for (const p of t.open) if (!now.has(p)) { this.drop(t, p); t.stale.delete(p); }
    for (const p of now) if (!t.open.has(p)) { t.stale.add(p); if (!this.known.has(p)) this.anew.add(p); }
    for (const [p, h] of t.has) if (h.short) t.stale.add(p);
    t.open = now;
    this.tidy();
    this.tell(GATHER);
    this.wake?.();
    void this.run();
  }
  unlook(to: string): void { if (this.trees.delete(to)) this.tidy(); }
  /** What was sent got lost on the way. */
  again(): void {
    for (const t of this.trees.values()) { t.has.clear(); t.count = 0; t.stale = new Set(t.open); }
    this.tell(GATHER);
  }
  close(): void { this.trees.clear(); this.tidy(); }

  private isOpen(path: string): boolean { return [...this.trees.values()].some((t) => t.open.has(path)); }
  private tidy(): void {
    for (const p of [...this.known.keys(), ...this.anew]) if (!this.isOpen(p)) { this.known.delete(p); this.anew.delete(p); }
    if (this.trees.size === 0) { clearTimeout(this.telling); this.telling = undefined; this.wake?.(); }
  }
  private drop(t: Tree, path: string): void { t.count -= t.has.get(path)?.entries.size ?? 0; t.has.delete(path); }

  // ---- the disk ----

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    let round: string[] = [], began: number | undefined, next = 0;
    while (this.trees.size > 0) {
      const now = performance.now();
      this.lately = Math.max(0, this.lately - (now - this.readAt) / 1000 * A_SECOND);
      this.readAt = now;
      if (this.lately > AT_ONCE) { await this.sleep((this.lately - AT_ONCE) / A_SECOND * 1000); continue; }
      // One that was just opened goes first.
      const [first] = this.anew, path = first ?? round.pop();
      if (path !== undefined) { this.anew.delete(path); await this.check(path); continue; }
      const every = this.o.every ?? EVERY;
      if (began !== undefined) { next = Math.max(began + every, now + (now - began) * REST); began = undefined; }
      if (now < next) { await this.sleep(next - now); continue; }
      began = now;
      round = [...new Set([...this.trees.values()].flatMap((t) => [...t.open]))];
    }
    this.running = false;
  }
  private sleep(ms: number): Promise<void> {
    return new Promise((done) => {
      const t = setTimeout(() => this.wake?.(), ms);
      t.unref?.();
      this.wake = () => { clearTimeout(t); this.wake = undefined; done(); };
    });
  }

  private async check(path: string): Promise<void> {
    if (!this.isOpen(path)) return;
    const was = this.known.get(path), now = await this.read(path, was).catch((e): Known => ({ why: why(e) }));
    if (now === was || !this.isOpen(path)) return;
    this.known.set(path, now);
    for (const t of this.trees.values()) if (t.open.has(path)) t.stale.add(path);
    this.tell(GATHER);
  }
  private async read(path: string, was: Known | undefined): Promise<Known> {
    const root = this.o.root();
    if (was && was.why === undefined && !was.early) {
      // The same folder as it was: there's nothing to read, so it doesn't matter where it is now.
      const s = await stat(join(root, path)).then(marks, () => undefined);
      if (s && s.id === was.id && s.stamp === was.stamp) return was;
    }
    for (let i = 0; i < 3; i++) {
      const at = await placeIn(root, path);
      if (typeof at === "string") return { why: at };
      if (!at.dir) return { why: "other" };
      const got = await listIn(root, path, at);
      this.lately += EACH + (got?.folder.list.length ?? 0);
      if (got) return { id: at.id, stamp: at.stamp, early: got.now.stamp !== at.stamp || Math.abs(Date.now() - at.at) < EARLY, list: got.folder.list, more: got.folder.more ?? false };
    }
    return { why: "failed" };
  }

  // ---- the pages ----

  private tell(ms: number): void {
    if (this.telling) return;
    this.telling = setTimeout(() => {
      this.telling = undefined;
      let room = PART;
      for (const [to, t] of [...this.trees]) {
        if (room <= 0) break;
        room -= this.part(to, t, room);
        // The others first the next time.
        this.trees.delete(to);
        this.trees.set(to, t);
      }
      if ([...this.trees.values()].some((t) => [...t.stale].some((p) => this.known.has(p)))) this.tell(this.o.pace ?? PACE);
    }, ms);
    this.telling.unref?.();
  }

  /** The next piece of what a page doesn't have yet. The result is its size. */
  private part(to: string, t: Tree, room: number): number {
    const folders: Told[] = [];
    let bytes = 0;
    for (const path of [...t.stale]) {
      const known = this.known.get(path);
      if (!known) continue;
      if (bytes >= room) break;
      const { told, whole } = this.change(t, path, known, room - bytes);
      if (whole) t.stale.delete(path);
      if (told) { folders.push(told); bytes += sizeOf(told); }
    }
    if (folders.length > 0) this.o.say({ t: "tree", to, folders });
    return bytes;
  }
  /** What is different in a folder between the page and the disk, up to about so many bytes. */
  private change(t: Tree, path: string, known: Known, room: number): { told?: Told; whole: boolean } {
    let has = t.has.get(path);
    if (known.why !== undefined) {
      if (has?.why === known.why) return { whole: true };
      this.drop(t, path);
      t.has.set(path, { why: known.why, entries: new Map(), more: false, short: false });
      return { told: { path, none: known.why }, whole: true };
    }
    const fresh = !has || has.why !== undefined;
    if (!has || fresh) t.has.set(path, has = { entries: new Map(), more: false, short: false });
    const want = known.list.slice(0, Math.max(0, ALL - t.count + has.entries.size)), names = new Set(want.map((e) => e.name));
    const gone: string[] = [], list: Entry[] = [];
    let bytes = 0;
    for (const n of [...has.entries.keys()]) if (!names.has(n) && bytes < room) { gone.push(n); bytes += sizeOf(n) + 1; has.entries.delete(n); t.count--; }
    for (const e of want) {
      const old = has.entries.get(e.name);
      if (old && old.dir === e.dir && old.size === e.size) continue;
      if (bytes >= room) break;
      list.push(e);
      bytes += sizeOf(e) + 1;
      has.entries.set(e.name, e);
      if (!old) t.count++;
    }
    const more = known.more || want.length < known.list.length, other = has.more !== more;
    Object.assign(has, { more, short: want.length < known.list.length });
    const told: Told = { path, ...(fresh ? { fresh } : {}), ...(list.length > 0 ? { list } : {}), ...(gone.length > 0 ? { gone } : {}), ...(more ? { more } : {}) };
    return { ...(fresh || list.length > 0 || gone.length > 0 || other ? { told } : {}), whole: bytes < room };
  }
}
