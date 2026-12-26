// What a .gitignore says, as git reads it (gitignore(5)). Its patterns come from whoever wrote the project, so they're never made
// into a regular expression that could take for ever: a pattern costs at most its length times that of the name, and there's an end to
// the length of all of them together.

const LONGEST = 1000, ALL = 32_000;

type Test = (s: string) => boolean;
interface Rule { /** With "!": it isn't left out after all. */ not: boolean; dir: boolean; /** Of the last name only. */ name?: Test; /** Of the whole path, step by step; null is "**". */ path?: (Test | null)[] }
/** The rules of one file, and of those in the folders above. `deep`: how many steps down its folder is. `size`: the length of all these patterns. */
export interface Rules { list: Rule[]; deep: number; up: Rules | undefined; size: number }

/** Whether all of `s` fits `p`, where a null of `p` stands for any number of them. */
function fits<S, P>(s: ArrayLike<S>, p: readonly (P | null)[], one: (s: S, p: P) => boolean): boolean {
  let i = 0, j = 0, star = -1, from = 0;
  while (i < s.length) {
    const x = p[j];
    if (j < p.length && x !== null && one(s[i]!, x as P)) { i++; j++; }
    else if (j < p.length && x === null) { star = j++; from = i; }
    else if (star >= 0) { j = star + 1; i = ++from; }
    else return false;
  }
  while (j < p.length && p[j] === null) j++;
  return j === p.length;
}

const NAMED: Record<string, string> = { digit: "\\d", space: "\\s", alpha: "a-zA-Z", alnum: "a-zA-Z0-9", upper: "A-Z", lower: "a-z", xdigit: "0-9a-fA-F", punct: "!-\\/:-@\\[-`{-~", blank: " \\t" };
/** One name of a pattern. Undefined: it can't fit anything. */
function nameTest(p: string): Test | undefined {
  const all: (string | Test | null)[] = [];
  let plain = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === "*") { if (all.at(-1) !== null) all.push(null); continue; }
    if (c === "?") { all.push(() => true); continue; }
    if (c === "[") {
      // Of one character, so this one may be a regular expression.
      const m = /^\[([!^]?)(\]?(?:\[:[a-z]+:\]|\\.|[^\]\\])*)\]/s.exec(p.slice(i));
      if (!m) return undefined;
      const body = m[2]!.replace(/\[:([a-z]+):\]|\\(.)|([\\\]^[])/gs, (_, name?: string, lit?: string, bare?: string) => (name ? NAMED[name] ?? "" : `\\${(lit ?? bare)!}`.replace(/^\\(?=[a-zA-Z0-9])/, "")));
      let r: RegExp;
      try { r = new RegExp(`^[${m[1] ? "^" : ""}${body}]$`, "s"); } catch { return undefined; }
      all.push((s) => r.test(s));
      i += m[0].length - 1;
      continue;
    }
    const lit = c === "\\" ? p[++i] : c;
    if (lit === undefined) return undefined;
    plain += lit;
    all.push(lit);
  }
  // Nearly all are like these.
  if (plain.length === all.length) return (s) => s === plain;
  if (all[0] === null && plain.length === all.length - 1) return (s) => s.endsWith(plain);
  return (s) => fits(s, all, (c, t: string | Test) => (typeof t === "string" ? c === t : t(c)));
}

/** The rules of a file, on top of those above it. */
export function rulesOf(text: string, deep: number, up: Rules | undefined): Rules {
  const list: Rule[] = [];
  let size = up?.size ?? 0;
  for (const line of text.replace(/^\ufeff/, "").split(/\r?(?:\n|$)/)) {
    if (line === "" || line.startsWith("#") || line.length > LONGEST) continue;
    // Spaces at the end don't count, but for one after "\".
    let p = line.replace(/(\\.)|( +)$/gs, (_, kept?: string) => kept ?? "");
    const not = p.startsWith("!");
    if (not) p = p.slice(1);
    const dir = p.endsWith("/");
    if (dir) p = p.slice(0, -1);
    if (p === "") continue;
    if (size + p.length > ALL) break;
    size += p.length;
    if (!p.includes("/")) {
      const name = nameTest(p);
      if (name) list.push({ not, dir, name });
      continue;
    }
    const steps = p.replace(/^\//, "").split("/"), path = steps.map((s) => (s === "**" ? null : nameTest(s)));
    if (path.includes(undefined)) continue;
    // What is in a folder isn't the folder itself.
    if (steps.at(-1) === "**") path.push(() => true);
    list.push({ not, dir, path: path as (Test | null)[] });
  }
  return { list, deep, up, size };
}

/** Whether git leaves this out. Of what is in a folder that is left out nobody asks. */
export function isIgnored(path: string, dir: boolean, rules: Rules | undefined): boolean {
  if (!rules) return false;
  const steps = path.split("/"), name = steps.at(-1)!;
  // The nearest file counts most, and in it the last line.
  for (let r: Rules | undefined = rules; r; r = r.up) {
    let below: string[] | undefined;
    for (let i = r.list.length - 1; i >= 0; i--) {
      const x = r.list[i]!;
      if (x.dir && !dir) continue;
      if (x.name ? x.name(name) : fits(below ??= steps.slice(r.deep), x.path!, (s, t: Test) => t(s))) return !x.not;
    }
  }
  return false;
}
