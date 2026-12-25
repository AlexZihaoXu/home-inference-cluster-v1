// Finds files of the session's folder by a part of their name, for HIC's page. The folder is walked once and what was found is kept
// for some seconds, as a person types one letter after the other. Only names are read, and what is told was looked at again just
// before: it's a file, and in the folder.

import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { inOrder, isName, isPath, KEEPER_FOLDERS, placeIn } from "./browse.ts";
import { isIgnored, rulesOf, type Rules } from "./ignore.ts";

/** A walk ends after so long, or with so many files, folders or characters in .gitignore files. Looking for the best ends after as long. */
const TIME = 4000, FILES = 100_000, FOLDERS = 20_000, RULES = 2_000_000;
/** What was found is used for so long, and a walk that nobody waits for goes on for so long: the next letter may come. */
const KEPT = 10_000, ALONE = 500;
/** So many are told, in at most so many characters, and so many people can ask at a time. */
const HITS = 100, SIZE = 60_000, ASKED = 3;
/** pi goes on after so many ms. */
const BREATH = 8;
const WORDS = 200, IGNORE = 64 * 1024;
/** Made by a program or kept by one: there is much in them, and nobody looks for it by its name. */
const SKIP = new Set([".git", ".hg", ".svn", "node_modules", "dist", "build", "target", ".gradle", "venv", ".venv", "__pycache__"]);

export interface Found { hits: string[]; /** There are more, or not all was looked at. */ more: boolean }
interface Folder { path: string; deep: number; rules: Rules | undefined }
interface Walk { files: string[]; rules: number; more: boolean; done: Promise<void> }

const fold = (s: string) => (/[^\0-\x7f]/.test(s) ? s.normalize("NFC") : s).toLowerCase();
/** How well a file fits: less is better, -1 is not at all. Each word has to be somewhere in its path. */
export function score(path: string, words: readonly string[]): number {
  const all = fold(path), at = all.lastIndexOf("/") + 1, name = all.slice(at), was = all.length === path.length ? path.slice(at) : name;
  let sum = 0;
  for (const w of words) {
    let best = !name.startsWith(w) ? 9 : name.length === w.length || name[w.length] === "." ? 0 : 1;
    // At the beginning of a word: "list" in "SessionList.tsx" and in "session-list.ts".
    for (let i = best === 9 ? name.indexOf(w) : -1; i >= 0 && best > 2; i = name.indexOf(w, i + 1)) best = /[^\p{L}\p{N}]/u.test(was[i - 1]!) || (/\p{Lu}/u.test(was[i]!) && !/\p{Lu}/u.test(was[i - 1]!)) ? 2 : 4;
    if (best === 9) { const i = all.indexOf(w); if (i < 0) return -1; best = i === 0 || all[i - 1] === "/" ? 6 : 8; }
    sum += best;
  }
  return sum;
}

async function readRules(path: string, deep: number, up: Rules | undefined): Promise<Rules | undefined> {
  try {
    // Not over a link, and without waiting for a pipe. (Windows has neither of the two.)
    const f = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (!(await f.stat()).isFile()) return up;
      const { buffer, bytesRead } = await f.read(Buffer.alloc(IGNORE), 0, IGNORE, 0);
      return rulesOf(buffer.toString("utf8", 0, bytesRead), deep, up);
    } finally { await f.close(); }
  } catch { return up; }
}

export class Finder {
  private readonly root: () => string;
  private readonly asked = new Set<string>();
  private walked: Walk | undefined;
  private drop: ReturnType<typeof setTimeout> | undefined;
  private since = 0;
  constructor(o: { /** The session's folder. */ root: () => string }) { this.root = o.root; }

  /** Undefined: it was called off. */
  async find(id: string, text: unknown): Promise<Found | undefined> {
    const words = typeof text === "string" ? [...new Set(fold(text.slice(0, WORDS)).split(/\s+/).filter((w) => w !== ""))] : [];
    if (words.length === 0) return { hits: [], more: false };
    // Whoever types on has asked again.
    for (const old of [...this.asked].slice(0, Math.max(0, this.asked.size - ASKED + 1))) this.asked.delete(old);
    this.asked.add(id);
    try {
      const walk = this.walked ??= this.walk(), here = () => this.asked.has(id);
      await walk.done;
      return here() ? await this.best(walk, words, here) : undefined;
    } finally { this.asked.delete(id); }
  }
  unlook(id: string): void { this.asked.delete(id); }
  close(): void { this.asked.clear(); clearTimeout(this.drop); this.walked = undefined; }

  /** To wait for now and then, so that pi goes on; undefined: not yet. */
  private breath(): Promise<void> | undefined {
    if (performance.now() - this.since < BREATH) return undefined;
    return new Promise((done) => { setImmediate(() => { this.since = performance.now(); done(); }); });
  }

  private async best(walk: Walk, words: string[], here: () => boolean): Promise<Found | undefined> {
    let all: { path: string; n: number }[] = [], count = 0, more = walk.more;
    const end = performance.now() + TIME;
    const trim = (most: number) => { all = all.sort((a, b) => a.n - b.n || a.path.length - b.path.length || inOrder(a.path, b.path)).slice(0, most); };
    for (const path of walk.files) {
      const breath = this.breath();
      if (breath) {
        await breath;
        if (!here()) return undefined;
        if (performance.now() > end) { more = true; break; }
      }
      const n = score(path, words);
      if (n < 0) continue;
      count++;
      if (all.push({ path, n }) >= 10 * HITS) trim(2 * HITS);
    }
    trim(2 * HITS);
    const hits: string[] = [], root = this.root();
    let size = 0, i = 0;
    for (; i < all.length && hits.length < HITS && size < SIZE && performance.now() < end; i += 10) {
      // Of what is gone, or leads out by now, nothing is said.
      const ten = all.slice(i, i + 10), at = await Promise.all(ten.map((f) => placeIn(root, f.path)));
      if (!here()) return undefined;
      for (const [k, f] of ten.entries()) { const a = at[k]!; if (typeof a === "string" || a.dir) count--; else { hits.push(f.path); size += f.path.length; } }
    }
    return { hits, more: more || count > hits.length };
  }

  private walk(): Walk {
    const w: Walk = { files: [], rules: 0, more: false, done: Promise.resolve() };
    w.done = this.go(w).catch(() => { w.more = true; }).then(() => {
      if (this.walked !== w) return;
      clearTimeout(this.drop);
      this.drop = setTimeout(() => { if (this.walked === w) this.walked = undefined; }, KEPT);
      this.drop.unref?.();
    });
    return w;
  }
  private async go(w: Walk): Promise<void> {
    const top = await realpath(this.root()), end = performance.now() + TIME;
    let folders = 0, alone: number | undefined;
    // What is near the top first, as there may be no time for all.
    for (let level: Folder[] = [{ path: "", deep: 0, rules: undefined }]; level.length > 0; ) {
      const next: Folder[] = [];
      let at = 0;
      const on = (): boolean => {
        const now = performance.now();
        if (this.asked.size > 0) alone = undefined; else alone ??= now;
        if (alone !== undefined && now - alone > ALONE && this.walked === w) this.walked = undefined;
        if (this.walked !== w || now > end || folders >= FOLDERS || w.files.length >= FILES || w.rules > RULES) w.more = true;
        return !w.more;
      };
      const work = async () => { while (at < level.length && on()) { folders++; await this.folder(w, top, level[at++]!, next, on); } };
      // Two at a time: pi asks the disk too.
      await Promise.all([work(), work()]);
      if (w.more) return;
      level = next;
    }
  }
  private async folder(w: Walk, top: string, f: Folder, next: Folder[], on: () => boolean): Promise<void> {
    const here = join(top, f.path), all = await readdir(here, { withFileTypes: true }).catch(() => []);
    const rules = all.some((d) => d.name === ".gitignore" && d.isFile()) ? await readRules(join(here, ".gitignore"), f.deep, f.rules) : f.rules;
    if (rules !== f.rules) w.rules += rules!.size - (f.rules?.size ?? 0);
    for (const d of all) {
      const breath = this.breath();
      if (breath) { await breath; if (!on()) return; }
      const path = f.path ? `${f.path}/${d.name}` : d.name, dir = d.isDirectory();
      if (!isName(d.name) || !isPath(path) || (dir && (SKIP.has(d.name) || KEEPER_FOLDERS.has(d.name.toLowerCase()))) || !(dir || d.isFile() || d.isSymbolicLink()) || isIgnored(path, dir, rules)) continue;
      // Links aren't followed: one could lead out, or round in a circle.
      if (dir) next.push({ path, deep: f.deep + 1, rules }); else w.files.push(path);
    }
  }
}
