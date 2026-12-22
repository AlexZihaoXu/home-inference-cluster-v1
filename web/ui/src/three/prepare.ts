// Makes the ways a page usually asks for Three.js work with the copy we give it (lib.js), which is simply `THREE`:
// <script src="…/three.min.js">, import maps, `import … from "three"` and its addons, from any address. Nothing can be
// loaded inside the frame, so imports become plain declarations taken from `THREE`.
//
// It only reads text: a small reader for script elements, and one for JavaScript that knows just enough (strings,
// comments, templates, regular expressions) to tell code from text that mentions it.

import { ADDONS } from "./addons";

export interface Prepared {
  html: string;
  /** It needs `THREE` before its first script. */
  three: boolean;
  /** What it wants that we don't have, by name. */
  missing: string[];
}

type Found = { kind: "three" } | { kind: "addon"; name: string } | { kind: "missing"; name: string };
/** From an import map: what a name in an import stands for. */
type Names = Record<string, string>;

const LIB = "globalThis.THREE";

// ---- what an address or a name in an import means ----

/** A readable name for something we don't have: the package, the addon or the file. */
function nameOf(spec: string): string {
  const [, host, path] = /^(?:(?:https?:)?\/\/([^/]*))?(.*)$/.exec(spec.replace(/[?#].*$/, ""))!;
  const file = path!.split("/").pop()!.replace(/(?:\.(?:module|min|umd|esm|global|production))*\.m?js$/, "");
  let name = file;
  if (host && /jsdelivr|unpkg|esm\.|skypack|jspm|cdnjs/.test(host)) name = /^\/(?:npm\/|ajax\/libs\/|pin\/)?((?:@[^/@]+\/)?[^/@]+)/.exec(path!)?.[1] ?? file;
  else if (!host && !/^(?:[./]|three\/)/.test(spec)) name = /^(?:@[^/]+\/)?[^/]+/.exec(spec)?.[0] ?? file;
  return (name || host || "a script").slice(0, 60);
}

export function resolve(spec: string, names: Names = {}): Found {
  const path = spec.trim().replace(/[?#].*$/, "");
  const file = path.split("/").pop()!.replace(/(?:\.(?:module|min))*\.js$/, "");
  const addon = /(?:^|\/)(?:addons|examples\/jsm|examples\/js|jsm)(?:\/(.*))?$/.exec(path);
  const isUrl = /^(?:https?:)?\/\/|^\.{0,2}\//.test(path);
  if (addon && (/three/i.test(path) || !isUrl)) {
    if (!addon[1] || addon[1] === "Addons.js") return { kind: "three" };
    return Object.hasOwn(ADDONS, file) ? { kind: "addon", name: file } : { kind: "missing", name: file };
  }
  // The builds for WebGPU: another library in the same package.
  if (/^three\/(?:webgpu|tsl)$|(?:^|\/)three\.(?:webgpu|tsl)[.\w]*\.js$/.test(path)) return { kind: "missing", name: "three/webgpu" };
  // "three", ".../three.module.min.js", "https://esm.sh/three@0.160.0", ".../three@0.160.0/+esm"
  if (/(?:^|\/)three(?:\.(?:module|core|min|cjs))*\.c?js$|(?:^|\/)three(?:\.js)?(?:@[^/]*)?(?:\/\+esm|\/build)?\/?$/.test(path)) return { kind: "three" };
  const key = Object.hasOwn(names, spec) ? spec : Object.keys(names).filter((k) => k.endsWith("/") && spec.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  if (key !== undefined) return resolve(names[key]! + spec.slice(key.length));
  // Copies of one addon: "./OrbitControls.js", or a package that holds only it.
  if (isUrl && Object.hasOwn(ADDONS, file)) return { kind: "addon", name: file };
  return { kind: "missing", name: nameOf(spec) };
}

// ---- JavaScript ----

// Comments, strings, names, numbers, and else one character at a time.
const TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\n]|\\[\s\S])*"?|'(?:[^'\\\n]|\\[\s\S])*'?|[\p{ID_Start}$_#][\p{ID_Continue}$]*|\.?\d[\w.]*|\+\+|--|\.{3}|[\s\S]/uy;
const REGEX = /\/(?:[^\\/[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/\w*/y;
const TEMPLATE = /(?:[^`\\$]|\\[\s\S]|\$(?!\{))*(`|\$\{|$)/y;
/** Words that a value follows, so a "/" after them starts a regular expression. */
const BEFORE_VALUE = new Set(["return", "typeof", "case", "in", "of", "do", "else", "void", "delete", "throw", "new", "instanceof", "await", "yield"]);

const CLAUSE = String.raw`(?:[\w$\s{},*\u0080-\uffff]|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*?`;
const STATIC_IMPORT = new RegExp(String.raw`import(?:(?=[\s{*/])(${CLAUSE})\bfrom)?\s*(["'])([^"'\n]+)\2(?:\s*with\s*\{[^}]*\})?[ \t]*;?`, "y");
const DYNAMIC_IMPORT = /import\s*\(\s*(["'`])([^"'`\n$]+)\1\s*\)/y;

interface Import { at: number; end: number; spec: string; clause: string | null; dynamic: boolean }

/** The imports in a script, and whether it uses a `THREE` that it doesn't declare itself. */
export function readScript(code: string): { imports: Import[]; uses: boolean } {
  const imports: Import[] = [];
  let uses = false;
  let declared = false;
  if (!/\bimport\b|\bTHREE\b/.test(code)) return { imports, uses };
  /** The last two tokens that aren't space or comments. */
  let prev = "";
  let before = "";
  /** Open braces; true for one that is the "${" of a template. */
  const open: boolean[] = [];
  let i = 0;
  const match = (re: RegExp) => {
    re.lastIndex = i;
    return re.exec(code);
  };
  const template = () => {
    const m = match(TEMPLATE)!;
    i += m[0].length;
    if (m[1] === "${") open.push(true);
    prev = m[1] === "${" ? "(" : "`";
  };
  while (i < code.length) {
    const c = code[i]!;
    if (c === "/" && code[i + 1] !== "/" && code[i + 1] !== "*" && (prev === "" || BEFORE_VALUE.has(prev) || /^[^\w$)\]}"'`#\u0080-\uffff]/.test(prev)) && prev !== "++" && prev !== "--") {
      const m = match(REGEX);
      if (m) {
        i += m[0].length;
        [before, prev] = [prev, ")"];
        continue;
      }
    }
    if (c === "`") {
      i++;
      template();
      continue;
    }
    const t = match(TOKEN)![0];
    if (/^\s/.test(t) || t.startsWith("//") || t.startsWith("/*")) {
      i += t.length;
      continue;
    }
    if (t === "{") open.push(false);
    else if (t === "}" && open.pop()) {
      i++;
      template();
      continue;
    } else if (t === "import" && prev !== ".") {
      const st = match(STATIC_IMPORT);
      const dy = st ? null : match(DYNAMIC_IMPORT);
      const m = st ?? dy;
      if (m) {
        imports.push({ at: i, end: i + m[0].length, spec: st ? st[3]! : dy![2]!, clause: st?.[1] ?? null, dynamic: !st });
        i += m[0].length;
        [before, prev] = ["", st ? ";" : ")"];
        continue;
      }
    } else if (t === "THREE") {
      const next = /^\s*(\.(?!\.)|\[|=(?!=)|\?\.)?/.exec(code.slice(i + 5, i + 60))![1];
      if (prev === ".") uses ||= /^(?:window|globalThis|self)$/.test(before);
      else if (/^(?:const|let|var|class|function)$/.test(prev)) declared = true;
      else if (next === "=") declared ||= prev === ",";
      else if (next || prev === "=" || prev === "typeof") uses = true;
    }
    [before, prev] = [prev, t];
    i += t.length;
  }
  return { imports, uses: uses && !(declared && !/\b(?:window|globalThis|self)\s*\.\s*THREE\b/.test(code)) };
}

/** `import A, { b as c } from …` as declarations; `name` is the addon it's from. */
function declare(clause: string, name: string | null): string[] {
  const text = clause.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, " ");
  const out: string[] = [];
  const list = /\{([^}]*)\}/.exec(text);
  const main = name ? `${LIB}.${name}` : LIB;
  for (const part of text.replace(/\{[^}]*\}/, "").split(",")) {
    const all = /^\s*\*\s*as\s+(\S+)\s*$/.exec(part);
    // An addon's namespace: everything is on THREE. Its default doesn't exist, but what is meant is clear.
    if (all) out.push(`${all[1]}=${name === "BufferGeometryUtils" ? main : LIB}`);
    else if (part.trim()) out.push(`${part.trim()}=${main}`);
  }
  for (const item of list ? list[1]!.split(",") : []) {
    const [from, to = from] = item.trim().split(/\s+as\s+/);
    if (from) out.push(`${to}=${from === "default" ? main : `${LIB}.${from}`}`);
  }
  return out;
}

// ---- the page ----

// What can hold a "<script" that isn't one, and scripts: their attributes and their text.
const ELEMENT = /<!--[\s\S]*?(?:-->|$)|<(style|textarea|title)\b[\s\S]*?(?:<\/\1\s*>|$)|<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)(?:<\/script[^>]*>|$)/gi;
const attribute = (attrs: string, name: string) => {
  const m = new RegExp(String.raw`(?:^|[\s"'])${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))`, "i").exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
};

interface Script { at: number; end: number; bodyAt: number; body: string; src: string | null; type: string }

function scriptsOf(html: string): Script[] {
  const out: Script[] = [];
  for (const m of html.matchAll(ELEMENT)) {
    if (m[3] === undefined) continue;
    out.push({ at: m.index, end: m.index + m[0].length, bodyAt: m.index + 8 + m[2]!.length, body: m[3], src: attribute(m[2]!, "src"), type: (attribute(m[2]!, "type") ?? "").trim().toLowerCase() });
  }
  return out;
}

function namesOf(scripts: Script[]): Names {
  const names = Object.create(null) as Names;
  for (const s of scripts) {
    if (s.type !== "importmap") continue;
    try {
      const { imports } = JSON.parse(s.body) as { imports?: Record<string, unknown> };
      for (const [k, v] of Object.entries(imports ?? {})) if (typeof v === "string") names[k] = v;
    } catch {
      // The browser wouldn't take it either.
    }
  }
  return names;
}

/** `keep`: for use outside the app, where what we don't have may still load. */
function work(html: string, keep: boolean): Prepared & { first: number } {
  const same = { html, three: false, missing: [], first: 0 };
  // Most pages end here.
  if (!/<script\b[^>]*\ssrc\b|\bimport\b|\bTHREE\b/i.test(html)) return same;
  const scripts = scriptsOf(html);
  const names = namesOf(scripts);
  const missing = new Set<string>();
  let three = false;
  let out = "";
  let done = 0;
  let first = -1;
  for (const s of scripts) {
    if (s.type && !/javascript|module/.test(s.type)) continue;
    out += html.slice(done, s.at);
    done = s.at;
    if (first < 0) first = out.length;
    if (s.src !== null) {
      const found = resolve(s.src);
      if (found.kind === "missing") missing.add(found.name);
      else {
        three = true;
        done = s.end; // left out
      }
      continue;
    }
    const { imports, uses } = readScript(s.body);
    three ||= uses;
    if (!imports.length) continue;
    const declarations: string[] = [];
    const lost: string[] = [];
    let body = "";
    let from = 0;
    for (const im of imports) {
      const found = resolve(im.spec, names);
      if (found.kind === "missing") {
        missing.add(found.name);
        if (!im.dynamic) lost.push(found.name);
        continue;
      }
      three = true;
      body += s.body.slice(from, im.at);
      if (im.dynamic) body += `Promise.resolve(${LIB})`;
      else {
        if (im.clause) declarations.push(...declare(im.clause, found.kind === "addon" ? found.name : null));
        body += s.body.slice(im.at, im.end).replace(/[^\n]+/g, ""); // errors keep their line numbers
      }
      from = im.end;
    }
    body += s.body.slice(from);
    // Imports count from the start of a script, wherever they stand. One that fails stops the whole script.
    const head = declarations.length ? `const ${declarations.join(",")};` : "";
    out += html.slice(s.at, s.bodyAt) + (lost.length && !keep ? `throw new Error(${JSON.stringify(needs(lost)).replace(/</g, "\\u003c")});` : head + body) + html.slice(s.bodyAt + s.body.length, s.end);
    done = s.end;
  }
  return { html: out + html.slice(done), three, missing: [...missing], first: Math.max(0, first) };
}

/** What the reader sees when a page wants something we don't have. */
export function needs(missing: string[]): string {
  const list = missing.length > 1 ? `${missing.slice(0, -1).slice(0, 4).join(", ")} and ${missing.at(-1)}` : missing[0];
  return `This needs ${list}, which can't be loaded here.`;
}

/** The page as it goes into the frame. */
export function prepare(html: string): Prepared {
  const { first: _, ...page } = work(html, false);
  return page;
}

/** The page as a file that also works outside the app, without a network: with the library inside. */
export async function standalone(html: string, lib: () => Promise<string>): Promise<string> {
  const page = work(html, true);
  if (!page.three) return html;
  return `${page.html.slice(0, page.first)}<script>${await lib()}</script>\n${page.html.slice(page.first)}`;
}
