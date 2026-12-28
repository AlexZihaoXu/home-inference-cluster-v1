// What pi says, looked at field by field (docs/remote-sessions.md). It comes from someone's computer, which can be broken or
// lying: only fields that are known go on, each with its type and length, and only http(s) addresses. All texts stay texts: the
// page never takes one for HTML.

import { isMedia } from "../files/kind.ts";
import { FILES, HELPERS, JOBS, MAX_HITS, TREE } from "./limits.ts";
import type { Device, Session } from "./rows.ts";

type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

const MAX_TEXT = 256 * 1024;
const MAX_OUT = 8 * 1024;
const MAX_RESULTS = 50;
const MAX_OPTIONS = 100;

/** Not through the middle of a character. */
const cut = (s: string, max: number) => (s.length <= max ? s : s.slice(0, /[\ud800-\udbff]/.test(s[max - 1]!) ? max - 1 : max));
const text = (v: unknown, max = MAX_TEXT) => (typeof v === "string" ? cut(v, max) : undefined);
/** One line, without control and direction characters, which could make a name look like another one. */
export const line = (v: unknown, max: number) => (typeof v === "string" ? cut(v.slice(0, max * 4).replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim(), max) : undefined);
export const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? Math.round(v) : undefined);
const oneOf = <T extends string>(v: unknown, all: readonly T[]) => (all.includes(v as T) ? (v as T) : undefined);
/** Characters that nobody sees, or that change the order of others: control, direction, width 0, tags, halves. (Not the joiners
 * U+200C and U+200D, which some languages and emoji need.) */
const UNSEEN = /[^\P{Cc}\n\t]|[\u00ad\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\u{e0000}-\u{e0fff}]|\p{Cs}/gu;
/** A text someone decides by, without those. `whole`: it's still all that pi sent. */
function shown(v: unknown, max: number): { text: string; whole: boolean } {
  if (typeof v !== "string") return { text: "", whole: v === undefined };
  const all = v.replaceAll("\r\n", "\n");
  const text = cut(all, max).replace(UNSEEN, "");
  return { text, whole: text.length === all.length };
}
/** An id pi made: of an item, a session, a computer. It's only ever compared and handed back. */
export const id = (v: unknown, max = 200) => (typeof v === "string" && v.length >= 1 && v.length <= max && !/\p{C}/u.test(v) ? v : undefined);

export function address(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 2048) return undefined;
  const u = URL.parse(v);
  // (Nobody writes a name into an address any more, but to make "https://bank.example@other.example" look like the first.)
  return u && (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : undefined;
}

const TOOLS = ["run", "read", "edit", "write", "list", "find", "search", "page", "other"] as const;

const names = (v: unknown) => (Array.isArray(v) && v.length ? v.slice(0, FILES.count).flatMap((n) => line(n, 200) || []) : undefined);

/** An item with its known fields; null when it isn't one. */
export function item(v: unknown): Json | null {
  if (!isObject(v)) return null;
  const common = { id: id(v.id), kind: v.kind, at: number(v.at), cut: v.cut === true || undefined };
  if (common.id === undefined || common.at === undefined) return null;
  switch (v.kind) {
    case "user":
      return { ...common, text: text(v.text) ?? "", images: number(v.images) ?? 0, from: oneOf(v.from, ["pi", "hic"]) ?? "pi", typed: text(v.typed, 8 * 1024), files: names(v.files) };
    case "text":
      return { ...common, text: text(v.text) ?? "", open: v.open === true };
    case "thinking":
      return { ...common, text: text(v.text) ?? "", open: v.open === true, ms: number(v.ms) };
    case "tool": {
      const out = typeof v.out === "string" ? v.out : undefined;
      return {
        ...common, tool: oneOf(v.tool, TOOLS) ?? "other", name: line(v.name, 100) ?? "", what: text(v.what, 8 * 1024) ?? "", state: oneOf(v.state, ["running", "ok", "error"]) ?? "running", writing: v.writing === true || undefined,
        ms: number(v.ms), add: number(v.add), del: number(v.del), lines: number(v.lines),
        out: out && out.length > MAX_OUT ? out.slice(-MAX_OUT) : out, cut: common.cut || (out !== undefined && out.length > MAX_OUT) || undefined,
        images: number(v.images),
        results: v.tool === "search" && Array.isArray(v.results) ? v.results.slice(0, MAX_RESULTS).flatMap(result) : undefined,
        page: v.tool === "page" && isObject(v.page) ? result(v.page).map(({ url, title }) => ({ url, title }))[0] : undefined,
      };
    }
    case "question": {
      // Nobody should say yes to something they can't see all of: if a part is missing, by pi's word or by our limits, it's
      // only answered on the computer.
      const [title, more] = [shown(v.title, 1000), shown(v.text, 16 * 1024)];
      const given = v.options === undefined ? [] : v.options;
      const options = Array.isArray(given) && given.length <= MAX_OPTIONS ? given.map((o) => shown(o ?? null, 1000)) : null;
      const there = v.there === true || v.cut === true || !options || ![title, more, ...options].every((x) => x.whole);
      return {
        ...common, title: title.text, text: v.text === undefined ? undefined : more.text, options: there ? [] : options.map((o) => o.text), input: !there && v.input === true, there: there || undefined,
        answer: typeof v.answer === "string" ? shown(v.answer, 16 * 1024).text : undefined, by: oneOf(v.by, ["pi", "hic"]),
      };
    }
    case "note":
      return { ...common, text: text(v.text, 16 * 1024) ?? "", sort: oneOf(v.sort, ["error", "compacted", "model", "thinking", "command", "other"]) ?? "other" };
    default:
      return null;
  }
}

function result(v: unknown): Array<{ url: string; title: string; text?: string; date?: string }> {
  const url = isObject(v) ? address(v.url) : undefined;
  return url === undefined ? [] : [{ url, title: line((v as Json).title, 300) ?? "", text: text((v as Json).text, 2000), date: line((v as Json).date, 40) }];
}

const PROGRAM = ["running", "stopping", "done", "failed", "stopped", "time"] as const;
/** The commands in the background, at most as many as the page can show. */
export const programs = (v: unknown): Json[] =>
  (Array.isArray(v) ? v.slice(0, 50) : []).flatMap((p) => {
    const [name, state] = isObject(p) ? [id(p.id, 40), oneOf(p.state, PROGRAM)] : [];
    return name === undefined || !state ? [] : [{ id: name, command: shown((p as Json).command, 4000).text, state, ms: number((p as Json).ms) ?? 0, code: number((p as Json).code), left: (p as Json).left === true || undefined, watched: (p as Json).watched === true || undefined, monitor: (p as Json).monitor === true || undefined }];
  });
/** Whose reply one waits for: "main" or a helper's id. Undefined: it waits for none. */
const awaits = (v: unknown) => (Array.isArray(v) ? v.slice(0, 5).flatMap((x) => id(x, 40) ?? []) : undefined);
/** The steps of the conversation that wait for a reply of a helper. */
export const asks = (v: unknown): string[] | undefined => { const all = Array.isArray(v) ? v.slice(0, 20).flatMap((x) => id(x) ?? []) : []; return all.length > 0 ? all : undefined; };
const HELPER = ["waiting", "running", "stopping", "done", "failed", "stopped"] as const;
/** The helpers: agents that pi gave a task of its own. The newest are at the end, so those are kept. */
export const agents = (v: unknown): Json[] => {
  const seen = new Set<string>();
  return (Array.isArray(v) ? v.slice(-HELPERS.list) : []).flatMap((h) => {
    const [name, state] = isObject(h) ? [id(h.id, 40), oneOf(h.state, HELPER)] : [];
    if (name === undefined || !state || seen.has(name)) return [];
    seen.add(name);
    const { name: kind, task, ms, steps, tokens, background, call, workflow, flow } = h as Json;
    return [{
      id: name, name: line(kind, 60) || undefined, task: line(task, 200) ?? "", state, ms: number(ms) ?? 0, steps: number(steps) ?? 0, tokens: number(tokens) ?? 0, ...mind(h as Json),
      now: step((h as Json).now), writes: writes((h as Json).writes), background: background === true || undefined, call: id(call), workflow: id(workflow, 40), flow: isObject(flow) ? flowOf(flow) : undefined,
      // Done, and it stays there for messages; and whether it takes any now.
      ready: (state === "done" && (h as Json).ready === true) || undefined, tells: (h as Json).tells === true || undefined,
      awaits: state === "waiting" ? awaits((h as Json).awaits) : undefined,
    }];
  });
};
/** What thinks in one, how much, and how many tokens a second it writes. */
const mind = (h: Json) => ({ model: line(h.model, 60) || undefined, level: line(h.level, 20) || undefined, speed: number(h.speed) || undefined });
/** What one does right now. */
const step = (v: unknown) => {
  const tool = isObject(v) ? oneOf(v.tool, TOOLS) : undefined;
  return tool && { tool, what: line((v as Json).what, 200) ?? "" };
};
/** What its model still writes: a call, or true for text. */
const writes = (v: unknown) => (v === true ? v : step(v));
/** How many helpers are how far. */
const counts = (f: Json) => Object.fromEntries(["total", "done", "failed", "running", "waiting"].map((k) => [k, Math.min(number(f[k]) ?? 0, 9999)]));
/** One that is a workflow: a script that has helpers work in steps. Its phase, and how many of its helpers are how far. */
const flowOf = (f: Json) => ({ phase: line(f.phase, 200) || undefined, ...counts(f) });

const NODE = ["phase", "parallel", "pipeline", "item", "helper"] as const;
/** A workflow as a tree, as a list where parents come before their children: so nothing can go round in circles. One without its parent is
 * left out, and with it all below it. Undefined: that's none. */
export function tree(v: unknown): { tree: Json[]; treeCut?: true } | undefined {
  if (!Array.isArray(v)) return undefined;
  const levels = new Map<string, number>();
  const nodes: Json[] = [];
  let [bytes, more] = [0, v.length > TREE.nodes];
  for (const n of v.slice(0, TREE.nodes)) {
    if (!isObject(n)) continue;
    const [name, kind, state] = [id(n.id, 80), oneOf(n.kind, NODE), oneOf(n.state, HELPER)];
    const above = n.parent === undefined ? 0 : typeof n.parent === "string" ? levels.get(n.parent) : undefined;
    if (name === undefined || !kind || !state || levels.has(name) || above === undefined || above >= TREE.levels) continue;
    const node = {
      id: name, parent: n.parent, kind, title: line(n.title, 200) ?? "", state, helper: kind === "helper" ? id(n.helper, 40) : undefined, step: number(n.step) || undefined,
      ms: number(n.ms), steps: number(n.steps), tokens: number(n.tokens), ...(kind === "helper" ? mind(n) : {}), now: step(n.now), writes: writes(n.writes), awaits: kind === "helper" && state === "waiting" ? awaits(n.awaits) : undefined, error: line(n.error, 200) || undefined,
      count: kind !== "helper" && isObject(n.count) ? counts(n.count) : undefined, n: kind === "parallel" || kind === "pipeline" ? number(n.n) : undefined,
    };
    bytes += Buffer.byteLength(JSON.stringify(node)) + 1;
    if (bytes > TREE.bytes) {
      more = true;
      break;
    }
    // (Nothing hangs on a helper.)
    levels.set(name, kind === "helper" ? TREE.levels : above + 1);
    nodes.push(node);
  }
  return { tree: nodes, treeCut: more || undefined };
}
/** What one of them did, all of it each time, and of a workflow its tree. Nobody answers for a helper from here, so questions are left out. Null: that's no list. */
export function agent(m: Json): Json | null {
  if (!Array.isArray(m.items)) return null;
  const seen = new Set<unknown>();
  const items = m.items.slice(-HELPERS.items).flatMap((v) => {
    const i = isObject(v) && v.kind !== "question" ? item(v) : null;
    if (!i || seen.has(i.id)) return [];
    seen.add(i.id);
    // (Who wrote it, whether it needs a reply, and whether it has read it yet; or of a step, that it waits for one. Those of the conversation itself are told apart from its items.)
    const { by, who, asks, waits } = v as Json, late = waits === true || undefined;
    return [i.kind === "user" ? { ...i, by: by === "agent" ? "agent" : undefined, who: by === "agent" ? id(who, 40) : undefined, asks: asks === true || undefined, waits: late } : i.kind === "tool" ? { ...i, waits: late } : i];
  });
  const branches = tree(m.tree);
  return { items, cut: m.cut === true || m.items.length > HELPERS.items || undefined, ...branches, ...(branches && m.treeCut === true ? { treeCut: true } : {}) };
}
const JOB = ["waiting", "running", "over"] as const;
const ENDS = ["nothing", "report", "merge", "failed"] as const;
/** The scheduled jobs: what pi looks at now and then. `helper`: the one that is at work on it. */
export const jobs = (v: unknown): Json[] => {
  const seen = new Set<string>();
  return (Array.isArray(v) ? v.slice(-JOBS) : []).flatMap((j) => {
    const [name, state] = isObject(j) ? [id(j.id, 40), oneOf(j.state, JOB)] : [];
    if (name === undefined || !state || seen.has(name)) return [];
    seen.add(name);
    const { name: title, when, where, next, runs, most, helper, last } = j as Json;
    const end = isObject(last) ? oneOf(last.end, ENDS) : undefined;
    return [{
      id: name, name: line(title, 100) || name, when: line(when, 200) ?? "", where: oneOf(where, ["branch", "fresh"]) ?? "branch", state, next: state === "waiting" ? number(next) : undefined,
      runs: number(runs) ?? 0, most: number(most) || undefined, helper: id(helper, 40), last: end && { ago: number((last as Json).ago) ?? 0, end, line: line((last as Json).line, 300) ?? "" },
    }];
  });
};
/** Messages from here that pi hasn't read yet. */
export const waits = (v: unknown): Json[] =>
  (Array.isArray(v) ? v.slice(0, 50) : []).flatMap((m) => (isObject(m) && typeof m.text === "string" ? [{ text: text(m.text, 16 * 1024), cut: m.cut === true || undefined, files: names(m.files) }] : []));
const TODO = ["open", "now", "blocked", "done"] as const;
/** The to-do list that pi's model keeps. `now`: an item in other words, for while pi is at it. `why`: what a blocked one waits for. */
export const todos = (v: unknown): Json[] =>
  (Array.isArray(v) ? v.slice(0, 50) : []).flatMap((t) => {
    const [text, state] = isObject(t) ? [line(t.text, 300), oneOf(t.state, TODO)] : [];
    return !text || !state ? [] : [{ text, now: line((t as Json).now, 300) || undefined, state, why: (state === "blocked" && line((t as Json).why, 300)) || undefined }];
  });
const COMMAND = ["pi", "extension", "prompt", "skill"] as const;
/** The slash commands that pi takes from here. Names and values are handed back as they are, so one that isn't plain is left out. */
export const commands = (v: unknown): Json[] => {
  const plain = (x: unknown, max: number) => (typeof x === "string" && x !== "" && x.length <= max && line(x, max) === x ? x : undefined);
  return (Array.isArray(v) ? v.slice(0, 200) : []).flatMap((c) => {
    if (!isObject(c)) return [];
    const [name, kind] = [plain(c.name, 100), oneOf(c.kind, COMMAND)];
    if (name === undefined || /\s/.test(name) || !kind) return [];
    const options = Array.isArray(c.options) ? c.options.slice(0, 1000).flatMap((o) => {
      const value = isObject(o) ? plain(o.value, 300) : undefined;
      return value === undefined ? [] : [{ value, label: line((o as Json).label, 100) || undefined }];
    }) : undefined;
    return [{ name, kind, about: line(c.about, 200) ?? "", takes: line(c.takes, 40) || undefined, needs: c.needs === true || undefined, now: line(c.now, 300) || undefined, options }];
  });
};
/** A piece of what one writes. */
export const output = (v: unknown) => text(v) ?? "";

/** A path in a session's folder as the page makes them, step by step down; "" is that folder. (Where a link leads only pi knows.) */
export const isPath = (v: unknown): v is string => typeof v === "string" && v.length <= 2000 && (v === "" || v.split("/").every((n) => isName(n) && n !== "." && n !== ".."));
const isName = (v: unknown): v is string => typeof v === "string" && v !== "" && v.length <= 255 && !/[\p{C}/]/u.test(v);
/** What is in a folder. A name goes back to pi as it is, so one that isn't plain is left out. */
const entries = (v: readonly unknown[]) => v.slice(0, 1000).flatMap((e) => (isObject(e) && isName(e.name) ? [{ name: e.name, dir: e.dir === true || undefined, size: number(e.size) }] : []));

const NONE = ["missing", "outside", "secret", "denied", "large", "other", "failed"] as const;
/** What pi says of a file or a folder that a page looks at: a list, a change of a text, a picture, a video or a sound that can be fetched, or why
 * there is nothing. Null: none of these. */
export function file(m: Json): Json | null {
  if (isObject(m.folder) && Array.isArray(m.folder.list)) {
    const list = entries(m.folder.list);
    return { folder: { list, more: m.folder.more === true || list.length < m.folder.list.length || undefined } };
  }
  if (isObject(m.text)) {
    const { from, del, add, size, fresh, whole, cut } = m.text;
    return { text: { from: number(from) ?? 0, del: number(del) ?? 0, add: text(add) ?? "", size: number(size) ?? 0, fresh: fresh === true || undefined, whole: whole === true || undefined, cut: cut === true || undefined } };
  }
  if (isObject(m.picture)) return { picture: { size: number(m.picture.size) ?? 0, v: line(m.picture.v, 80) ?? "" } };
  if (isObject(m.media) && media(m.media.type)) return { media: { size: number(m.media.size) ?? 0, v: line(m.media.v, 80) ?? "", type: media(m.media.type) } };
  return isObject(m.none) ? { none: { why: oneOf(m.none.why, NONE) ?? "failed", size: number(m.none.size) } } : null;
}

/** What a browser may be able to play, as pi names it (remote/pi/hic-core/src/browse.ts); what plays never opens as a page. */
const media = (v: unknown) => (typeof v === "string" && isMedia(v) ? v : undefined);
/** A piece of a file: how long it is, and of what. Without `size` the file is as long as it turns out to be. */
export interface Part { n: number; v: string; last: boolean; size?: number; media?: string }
export function part(v: unknown): Part | undefined {
  if (!isObject(v)) return undefined;
  const whole = (x: unknown) => (Number.isSafeInteger(x) && (x as number) >= 0 ? (x as number) : undefined);
  const n = whole(v.n);
  return n === undefined ? undefined : { n, v: line(v.v, 80) ?? "", last: v.last === true, size: whole(v.size), media: media(v.type) };
}

/** What is in the open folders of a tree, or what changed there; only of those that `open` knows. Null: nothing. */
export function folders(v: unknown, open: (path: string) => boolean): Json[] | null {
  const all = (Array.isArray(v) ? v.slice(0, 1000) : []).flatMap((f): Json[] => {
    if (!isObject(f) || !isPath(f.path) || !open(f.path)) return [];
    if (f.none !== undefined) return [{ path: f.path, none: oneOf(f.none, NONE) ?? "failed" }];
    return [{ path: f.path, fresh: f.fresh === true || undefined, list: Array.isArray(f.list) ? entries(f.list) : undefined, gone: Array.isArray(f.gone) ? f.gone.slice(0, 1000).filter(isName) : undefined, more: f.more === true || undefined }];
  });
  return all.length ? all : null;
}

export interface Found { hits: string[]; more: boolean }
/** The files that were found. */
export const found = (m: Json): Found | undefined => (Array.isArray(m.hits) ? { hits: m.hits.slice(0, MAX_HITS).filter((p) => p !== "" && isPath(p)), more: m.more === true } : undefined);

/** `running`: commands in the background; undefined: this package doesn't tell. */
export interface State { state: "working" | "question" | "idle"; since: number; ended?: "done" | "stopped" | "error"; /** pi summarizes the conversation. */ room?: true; running?: number }
export interface Facts { model: string | null; level: string | null; context: { used: number; size: number } | null; /** The model is one of ours. (An older package doesn't say it.) */ own: boolean }

/** Null: that's no state. */
export function state(v: unknown): State | null {
  const s = isObject(v) ? oneOf(v.state, ["working", "question", "idle"]) : undefined;
  if (!isObject(v) || !s) return null;
  return { state: s, since: number(v.since) ?? Date.now(), ended: s === "idle" ? oneOf(v.ended, ["done", "stopped", "error"]) : undefined, room: (s === "working" && v.room === true) || undefined, running: v.running === undefined ? undefined : Math.min(number(v.running) ?? 0, 99) };
}

/** With what was known before: a message has only what changed. */
export function facts(v: unknown, before: Facts = { model: null, level: null, context: null, own: false }): Facts {
  if (!isObject(v)) return before;
  const c = isObject(v.context) ? { used: number(v.context.used), size: number(v.context.size) } : null;
  return {
    model: line(v.model, 100) ?? before.model, level: line(v.level, 20) ?? before.level,
    context: c && c.used !== undefined && c.size !== undefined ? { used: c.used, size: c.size } : before.context,
    own: v.own === undefined ? before.own : v.own === true,
  };
}

/** The name of a row; "" is no name yet. */
export const sessionName = (v: unknown) => line(v, 120);

export interface Hello { key: string; device: Device; session: Session; state: State; facts: Facts; allowed: boolean; /** The session that it was begun from here, by pi's id. */ after?: string; /** What this package can do besides what all of them can. */ can: string[] }

/** The first message, or why it's none. */
export function hello(v: Json): Hello | "version" | null {
  if (v.t !== "hello") return null;
  if (v.v !== 1) return "version";
  if (typeof v.key !== "string" || v.key.length > 512 || !isObject(v.device) || !isObject(v.session)) return null;
  const [device, session] = [id(v.device.id), id(v.session.id)];
  if (device === undefined || session === undefined) return null;
  return {
    key: v.key,
    device: { id: device, name: line(v.device.name, 80) || "Computer", os: line(v.device.os, 40) ?? "" },
    session: { id: session, name: sessionName(v.session.name) ?? "", folder: line(v.session.folder, 500) ?? "" },
    state: state(v) ?? { state: "idle", since: Date.now() }, facts: facts(v.facts), allowed: v.replies === true, after: id(v.session.after),
    can: Array.isArray(v.can) ? v.can.filter((x) => typeof x === "string").slice(0, 20) : [],
  };
}
