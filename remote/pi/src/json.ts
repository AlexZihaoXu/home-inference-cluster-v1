// Takes parts out of a JSON file and leaves all the rest as it's written, to the last space: the same as connect.sh and
// connect.ps1 do when they put them in.

export interface Node { type: "object" | "list" | "text" | "other"; from: number; to: number; members: { from: number; key: string; value: Node }[] }

/** Reads plain JSON; with `loose` also with comments and commas at the end. Throws at anything else. */
export function parse(t: string, loose = false): Node {
  let p = 0;
  const no = (): never => { throw new Error(`not JSON at ${p}`); };
  const skip = () => {
    for (;;) {
      const c = t[p];
      if (c === " " || c === "\t" || c === "\r" || c === "\n") p++;
      else if (loose && c === "/" && t[p + 1] === "/") { while (p < t.length && t[p] !== "\n") p++; }
      else if (loose && c === "/" && t[p + 1] === "*") { const e = t.indexOf("*/", p + 2); p = e < 0 ? t.length : e + 2; }
      else return;
    }
  };
  const string = (): string => {
    if (t[p] !== '"') no();
    const from = p++;
    while (t[p] !== '"') { if (p >= t.length || t[p]! < " ") no(); p += t[p] === "\\" ? 2 : 1; }
    p++;
    return JSON.parse(t.slice(from, p)) as string;
  };
  const value = (depth: number): Node => {
    if (depth > 200) no();
    skip();
    const n: Node = { type: "other", from: p, to: p, members: [] }, c = t[p];
    if (c === '"') { n.type = "text"; string(); }
    else if (c === "{" || c === "[") {
      n.type = c === "{" ? "object" : "list";
      const end = c === "{" ? "}" : "]";
      p++;
      skip();
      while (t[p] !== end) {
        skip();
        const from = p;
        let key = "";
        if (c === "{") { key = string(); skip(); if (t[p++] !== ":") no(); }
        n.members.push({ from, key, value: value(depth + 1) });
        skip();
        if (t[p] === ",") { p++; if (loose) skip(); else { skip(); if (t[p] === end) no(); } } else if (t[p] !== end) no();
      }
      p++;
    } else {
      const m = /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?)(?![-+.0-9A-Za-z])/.exec(t.slice(p, p + 400));
      if (!m) no();
      p += m![0].length;
    }
    n.to = p;
    return n;
  };
  if (t.charCodeAt(0) === 0xfeff) p = 1;
  const top = value(0);
  skip();
  if (p < t.length) no();
  return top;
}

export const member = (n: Node | undefined, ...path: string[]): Node | undefined => path.reduce<Node | undefined>((at, k) => (at?.type === "object" ? at.members.findLast((m) => m.key === k)?.value : undefined), n);
/** What a text or a number says. */
export const say = (t: string, n: Node | undefined): string => { if (n?.type !== "text") return ""; return JSON.parse(t.slice(n.from, n.to)) as string; };

/** Takes out the members (or entries of a list) of what is at `path` for which `which` says so. An object or a list that this
 * empties goes too, with `clean`. */
export function take(t: string, path: string[], which: (key: string, value: Node, t: string) => boolean, clean = false): string {
  for (let first = true; ; first = false) {
    const at = member(parse(t), ...path);
    if (!at || (at.type !== "object" && at.type !== "list")) return t;
    const all = at.members, i = all.findIndex((m) => which(m.key, m.value, t));
    if (i < 0) return clean && !first && all.length === 0 && path.length > 0 ? take(t, path.slice(0, -1), (k) => k === path.at(-1), true) : t;
    const [from, to] = all.length === 1 ? [at.from + 1, at.to - 1] : i + 1 < all.length ? [all[i]!.from, all[i + 1]!.from] : [all[i - 1]!.value.to, all[i]!.value.to];
    t = t.slice(0, from) + t.slice(to);
  }
}
