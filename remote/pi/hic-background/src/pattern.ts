// What monitor and notify_on look for: a regular expression, as models write them. pi has one thread, and a bad expression can take
// years: so it runs with a time limit, and is given up.

import { Script } from "node:vm";

/** Of a long line only the beginning is searched, unless the pattern is simple. */
const SEARCHED = 4000;
/** For one search, which is of about 64 KB. Normal is less than 1. */
const LIMIT = 150;
/** And on the whole: so many ms for each KB, once it has had a second. */
const SLOW = 2;
const LONGEST = 1000;

/** It isn't one. What it says is for the model. */
export class Refused extends Error {}
export class TooSlow extends Error {}

export interface Finder {
  /** Which of these lines have it. */
  find(lines: readonly string[]): number[];
  /** What was taken in another way than it's written, for the model. */
  note?: string;
}

const BOX = Symbol.for("hic.pattern.search"), box = globalThis as unknown as Record<symbol, unknown>;
const search = new Script('globalThis[Symbol.for("hic.pattern.search")]()');
/** Node stops the expression itself. In Bun it goes on until the engine gives up, which is less than a second and may look like no match. */
function limited<T>(f: () => T): T {
  const from = performance.now();
  box[BOX] = f;
  try {
    const r = search.runInThisContext({ timeout: LIMIT }) as T;
    if (performance.now() - from > 1.5 * LIMIT) throw new TooSlow();
    return r;
  } catch (e) { throw (e as NodeJS.ErrnoException).code === "ERR_SCRIPT_EXECUTION_TIMEOUT" ? new TooSlow() : e; } finally { delete box[BOX]; }
}

const asText = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
/** As grep and others have them. */
const NAMED: Record<string, string> = { digit: "\\d", space: "\\s", word: "\\w", alpha: "a-zA-Z", alnum: "a-zA-Z0-9", upper: "A-Z", lower: "a-z", xdigit: "0-9a-fA-F" };

/** "[ERROR]", "[y/n]" and "[plugin:vite]" are meant as they're written: as a class of characters they'd be in nearly every line. */
const isWord = (s: string) => /^[\w@][\w @.:/|-]+$/.test(s) && !/^\d+$/.test(s) && !/^\w-\w|a-z|0-9/i.test(s) && !(s.length === 2 && s[0]!.toLowerCase() === s[1]!.toLowerCase());

/** The expression, in JavaScript's way. */
function understand(what: string): { source: string; notes: string[] } {
  const notes: string[] = [];
  let s = what.trim().replace(/^\(\?[a-z]+\)/, "");
  const slashes = /^\/(.+)\/([a-z]*)$/.exec(s);
  if (slashes && (slashes[2] || /[\\|()[*+?^$]/.test(slashes[1]!))) s = slashes[1]!;
  s = s.replace(/\(\?[a-z]+:/g, "(?:").replace(/\(\?P</g, "(?<").replace(/\[:([a-z]+):\]/g, (all, n: string) => NAMED[n] ?? all).replace(/\\[<>]/g, "\\b").replace(/\\A/g, "^").replace(/\\[zZ]/g, "$");
  // grep without -E
  if (!/(?<!\\)\|/.test(s) && /[\w)]\\\|[\w(\\]/.test(s)) { s = s.replace(/\\([|()])/g, "$1"); notes.push('"\\|" is taken as "|"'); }
  s = s.replace(/^\|+|(?<!\\)\|+$/g, "").replace(/(?<!\\)\|{2,}/g, "|");
  const plain = s;
  s = s.replace(/(?<!\\|(?:^|[^\\])\w)\[([^\]\\]+)\](?![\w+*?{])/g, (all, inside: string) => {
    if (!isWord(inside)) return all;
    const either = inside.includes("|"), as = either ? `(${inside})` : all;
    notes.push(either ? `"${all}" is taken as "${as}"` : `"${all}" is taken as text, with its brackets`);
    return either ? `(?:${inside.split("|").filter(Boolean).map(asText).join("|")})` : asText(all);
  });
  try { new RegExp(s, "i"); } catch (e) {
    const why = (e as Error).message.replace(/^Invalid regular expression: /, "").replace(/^\/.*\/[a-z]*: /s, "").replace(/\.$/, "");
    // Like "C++" or "main(": there is nothing in it that only an expression has.
    if (/[|\\^$]|\.[*+]|^[*+?]|\[.*\]|\{\d/.test(plain)) {
      const word = /^\*+([^*]+)\**$/.exec(plain)?.[1];
      throw new Refused(`"${what}" is not a valid regular expression: ${why}. ${word ? `"${asText(word)}" finds it anywhere in a line.` : `Put \\ before each sign that is meant as text, for example "${asText(plain).replace(/\\\|/g, "|")}"`}`);
    }
    return { source: asText(plain), notes: [`"${plain}" is taken as text, as it is not a valid regular expression (${why})`] };
  }
  // "listening (ready)" and "What now?" find also what is written like that.
  const also = /[()[\]{}+*?^$]/.test(plain) && !plain.includes("\\") ? `|${asText(plain)}` : "";
  // ".*" at the beginning changes nothing, and takes long.
  return { source: `(?:${s.replace(/^\^?(?:\.\*\??)+(?=[^|+*?{])/, "")})${also}`, notes };
}

function make(what: string): Finder {
  if (what.length > LONGEST) throw new Refused(`The pattern is too long: ${LONGEST} characters at most.`);
  const { source, notes } = understand(what), re = new RegExp(source, /\\p\{/i.test(source) ? "iu" : "i");
  const simple = !/[*+?{]|\\[1-9k]/.test(source.replace(/\\[^1-9k]|\(\?:/g, "")), starts = /(?:^|[(|:])\^/.test(source);
  // A line that is set in counts as beginning with its first word.
  const has = (l: string) => re.test(l) || (starts && /^\s/.test(l) && re.test(l.trimStart()));
  const all = (lines: readonly string[]) => { const hits: number[] = []; for (let i = 0; i < lines.length; i++) if (has(simple || lines[i]!.length <= SEARCHED ? lines[i]! : lines[i]!.slice(0, SEARCHED))) hits.push(i); return hits; };
  let ms = 0, kb = 0, slow = false;
  const find = (lines: readonly string[]): number[] => {
    if (simple) return all(lines);
    // In Bun one that has failed is never right again.
    for (let last = !!process.versions.bun; !slow; last = true) {
      const from = performance.now();
      try {
        const hits = limited(() => all(lines));
        ms += performance.now() - from;
        kb += Math.max(4, lines.reduce((n, l) => n + Math.min(l.length, SEARCHED), 0) / 1024);
        slow = ms > 1000 && ms / kb > SLOW;
        if (kb > 10_000) { ms /= 2; kb /= 2; }
        if (!slow) return hits;
      } catch (e) {
        if (!(e instanceof TooSlow)) throw e;
        slow = last; // once may be the computer's fault
      }
    }
    throw new TooSlow();
  };
  let every = false;
  try { every = limited(() => re.test("")); } catch (e) { throw new Refused(`"${what}" can't be used: ${e instanceof TooSlow ? "it takes too long" : (e as Error).message}. Use a simpler pattern.`); }
  if (every) notes.push("It matches every line");
  return { find, ...(notes.length > 0 ? { note: `Note: ${notes.join(". ")}.` } : {}) };
}

const made = new Map<string, Finder>();
/** Throws Refused, and find() TooSlow. */
export function finder(what: string): Finder {
  let f = made.get(what);
  if (!f) {
    f = make(what);
    if (made.size >= 50) made.delete(made.keys().next().value!);
    made.set(what, f);
  }
  return f;
}
/** One that was taken before, maybe by an older version of this package, for which it was only text. */
export function known(what: string): Finder {
  try { return finder(what); } catch { return finder(asText(what).replace(/\\\|/g, "|").slice(0, LONGEST)); }
}
