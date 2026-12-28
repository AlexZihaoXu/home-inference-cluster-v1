// From what pi has to what the page shows: one mapping for the messages of a session, whether they come from its file or happen
// now, so that both give the same items with the same ids. No secrets are hidden here, and nothing is shortened much: seal() in
// feed.ts does that to every item on its way out.

import { keepsSecrets } from "./browse.ts";
import { withoutNote } from "./files.ts";
import { away } from "./look.ts";
import { ASKS_AGAIN, type Away } from "./outage.ts";
import { oneLine, plain, webAddress, type Item, type ItemOf, type Source, type ToolKind } from "./protocol.ts";

// Loose on purpose: pi may add to these, and other extensions bring tools of their own.
export interface Message {
  role: string; timestamp?: number; content?: unknown; toolCallId?: string; toolName?: string; details?: unknown; isError?: boolean;
  stopReason?: string; errorMessage?: string; command?: string; output?: string; exitCode?: number; cancelled?: boolean; excludeFromContext?: boolean; display?: boolean; customType?: string; durationMs?: number;
}
export interface Entry {
  type: string; id: string; parentId: string | null; timestamp: string; message?: Message; customType?: string; data?: unknown;
  content?: unknown; details?: unknown; display?: boolean; provider?: string; modelId?: string; thinkingLevel?: string; tokensBefore?: number;
}
export interface Result { content?: unknown; details?: unknown }
interface Call { id: string; at: number; name: string; args: Record<string, unknown> }

/** Our own entries in a session: what is done from HIC is marked in it. The model doesn't get them. */
export const MARK = "hic";
export interface Mark { from: "hic"; what: "message" | "answer" | "stop" | "command" | "away"; answer?: string; /** The message as it was typed, if pi made more of it. */ typed?: string; /** Names of the files that came along, but for images that are in the message; [] if there are only those. */ files?: string[]; command?: string; /** HIC was away: once when it began and once when it was over, both with the same `since`. */ away?: Away }

const TOOLS: Record<string, ToolKind> = {
  bash: "run", powershell: "run", read: "read", edit: "edit", write: "write", ls: "list", grep: "find", find: "find",
  web_search: "search", fetch_content: "page", get_search_content: "page",
};

const record = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});
const string = (v: unknown): string => (typeof v === "string" ? v : "");
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const blocks = (content: unknown): Record<string, unknown>[] => (Array.isArray(content) ? content.map(record) : typeof content === "string" ? [{ type: "text", text: content }] : []);
export const textOf = (content: unknown): string => blocks(content).filter((b) => b.type === "text").map((b) => string(b.text)).join("\n");
/** pi puts all of a skill into the message; in its own window only the name is seen. */
const skillAsTyped = (s: string): string => {
  const m = /^<skill name="([^"\n]{1,200})" location="[^\n]*">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]*))?$/.exec(s);
  return m ? `/skill:${m[1]}${m[2] ? ` ${m[2]}` : ""}` : s;
};
/** A message that pi begins with, as the one from HIC that it is. */
export const asSent = (item: ItemOf<"user">, m: Pick<Mark, "typed" | "files">): ItemOf<"user"> => ({
  ...item, from: "hic", ...(m.typed ? { typed: m.typed } : {}), ...(m.files ? { text: withoutNote(item.text) } : {}), ...(m.files?.length ? { files: m.files } : {}),
});
const imagesOf = (content: unknown): number => blocks(content).filter((b) => b.type === "image").length;
/** The nth picture of an item, as the model got it: one in a message, or in what a tool gave. */
export function imageIn(messages: readonly Message[], item: string, n: number): Buffer | undefined {
  const [, kind, at, part] = /^([ua])(\d+)(?:\.(\d+))?$/.exec(item) ?? [];
  let from = messages.find((m) => String(m.timestamp ?? 0) === at && m.role === (kind === "u" ? "user" : "assistant"));
  if (kind === "a" && from) {
    const call = blocks(from.content)[Number(part)]?.id;
    from = typeof call === "string" ? messages.find((m) => m.role === "toolResult" && m.toolCallId === call) : undefined;
  }
  const b = from && blocks(from.content).filter((b) => b.type === "image")[n];
  return b && typeof b.data === "string" ? Buffer.from(b.data, "base64") : undefined;
}
const linesIn = (s: string): number => (s === "" ? 0 : s.split("\n").length - (s.endsWith("\n") ? 1 : 0));

/** The titles and links in what web_search says: "1. Title", and its address on the next line. */
export function sourcesIn(text: string): Source[] {
  const out: Source[] = [], lines = text.split("\n"), seen = new Set<string>();
  for (let i = 0; i + 1 < lines.length && out.length < 50; i++) {
    const title = /^\d{1,3}\. (.{0,1000})$/.exec(lines[i]!), url = webAddress(lines[i + 1]!.trim());
    if (title && url && lines[i + 1]!.startsWith("   ") && !seen.has(url)) { seen.add(url); out.push({ title: oneLine(title[1]) || url, url }); i++; }
  }
  return out;
}

/** What a tool was asked, in one text. */
function whatOf(tool: ToolKind, name: string, a: Record<string, unknown>): string {
  switch (tool) {
    case "run": return string(a.command);
    case "read": case "edit": case "write": return string(a.path) || string(a.file_path);
    case "list": return string(a.path) || ".";
    case "find": return [string(a.pattern), string(a.path) && `in ${string(a.path)}`, string(a.glob) && `(${string(a.glob)})`].filter(Boolean).join(" ");
    case "search": { const q = strings(a.queries); return (q.length ? q : [string(a.query)]).join("\n"); }
    case "page": { const u = strings(a.urls); return u.length ? u.join("\n") : string(a.url) || string(a.query) || (name === "get_search_content" ? string(a.findText) || strings(a.findText).join(", ") : ""); }
    // Ours: what it runs, or the text it looks for and where.
    case "other": if (name === "monitor" && (a.command || a.pattern)) return string(a.command) || `${string(a.pattern)} (${string(a.task)})`;
      // Its task.
      if (name === "agent") return oneLine(string(a.prompt), 200);
      if (name === "workflow") return titleOf(a.script);
      // What it does comes first: the page has words for each.
      if (name === "artifact" && string(a.action)) return `${string(a.action)} ${a.action === "list" ? string(a.query) : string(a.path) || string(a.artifact)}`.trim();
      if (name === "schedule") return `${string(a.action)} ${a.action === "list" ? "" : oneLine(string(a.name) || string(a.id), 100)}`.trim();
      // (job_: in 1.23.)
      if (name === "run_context" || name === "job_context") return "";
      if (name === "run_decide" || name === "job_decide") return string(a.end);
      if (name === "notify") return oneLine(string(a.message), 200);
      // To whom, or which question; the result knows who asked that.
      if (name === "message") return messageOf(a);
      // What changed is known with the result.
      if (name === "todo_write") return "";
      return Object.entries(a).slice(0, 12).map(([k, v]) => `${k}: ${typeof v === "string" ? v.slice(0, 400) : (JSON.stringify(v) ?? "").slice(0, 400)}`).join("\n");
  }
}

function messageOf(a: Record<string, unknown>): string {
  const re = oneLine(string(a.reply_to), 20), to = oneLine(string(a.to), 20) || "?", text = string(a.text).trim();
  if (re) return a.close && !text ? `close ${re}: ${a.close === "answered" ? "already answered" : "not needed"}` : `reply ${re}: ${text}`;
  return to === "list" ? to : `${a.interrupt === true ? "interrupt" : a.needs_reply === true ? "ask" : "to"} ${to}: ${text}`;
}

/** What a workflow's script is about, in a few words: the comment that it begins with, or the names of its phases. */
export function titleOf(script: unknown): string {
  const s = string(script).slice(0, 100_000), said = /^\s*\/\/+[ \t]*(\S[^\n]*)/.exec(s)?.[1];
  return oneLine(said, 80) || oneLine([...new Set([...s.matchAll(/\bphase\(\s*(["'`])([^"'`$\n]{1,80})\1/g)].map((m) => m[2]!))].join(", "), 80) || "Several subagents";
}

/** A step in one line: what a tool is asked, and which kind it is. */
export function stepOf(name: string, args: unknown): { tool: ToolKind; what: string } {
  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name]! : "other";
  return { tool, what: oneLine(whatOf(tool, name, record(args)), 1000) };
}

/** The lines that a unified patch adds and takes out. */
export function countPatch(patch: string): { add: number; del: number } {
  let add = 0, del = 0, inside = false;
  for (const l of patch.split("\n")) {
    if (l.startsWith("@@")) inside = true;
    else if (inside && l.startsWith("+")) add++;
    else if (inside && l.startsWith("-")) del++;
  }
  return { add, del };
}

const modelSet = (id: string) => ({ sort: "model" as const, text: `Model set to ${id}` });
const thinkingSet = (level: string) => ({ sort: "thinking" as const, text: `Thinking set to ${level}` });

export class Mapping {
  /** How long things took. Of thoughts pi's file doesn't say it, so that's only known if this ran meanwhile. */
  readonly ms: Map<string, number>;
  private readonly calls = new Map<string, Call>();
  /** What pi-web-access kept of its searches: it has a few words of each page. */
  private readonly searches = new Map<string, Source[]>();
  /** The next message is this one from HIC. */
  private sent: Pick<Mark, "typed" | "files"> | undefined;
  private talked = false;
  /** The last thing was that the model or its thinking was changed, and the page has a line for it. */
  private changed = false;
  constructor(ms = new Map<string, number>()) { this.ms = ms; }

  /** The item of a call, by pi's id of it. */
  idOf(call: string): string | undefined { return this.calls.get(call)?.id; }

  entry(e: Entry): Item[] {
    const at = Date.parse(e.timestamp) || 0, id = `e${e.id}`, changed = this.changed;
    this.changed = false;
    switch (e.type) {
      case "message": return e.message ? this.message(e.message) : [];
      case "custom_message": return e.display ? this.message({ role: "custom", customType: e.customType, content: e.content, details: e.details, display: true, timestamp: at }) : [];
      case "custom": {
        const d = record(e.data);
        if (e.customType === MARK && d.what === "away") { this.changed = changed; const a = record(d.away) as unknown as Away; return [{ kind: "note", id: `o${a.since}`, at, sort: "other", text: away(a) }]; }
        if (e.customType === MARK && d.what !== "command") this.sent = d.what === "message" ? { typed: string(d.typed), ...(Array.isArray(d.files) ? { files: strings(d.files) } : {}) } : undefined;
        if (e.customType === MARK && d.what === "command") return this.command(string(d.command), changed).map((n) => ({ kind: "note", id, at, ...n }));
        if (e.customType === "web-search-results" && typeof d.id === "string") {
          const found = (Array.isArray(d.queries) ? d.queries : []).flatMap((q) => { const r = record(q).results; return Array.isArray(r) ? r.map(record) : []; });
          this.searches.set(d.id, found.map((r) => ({ title: oneLine(r.title), url: webAddress(r.url), text: oneLine(r.snippet, 300) })).filter((r) => r.url));
        }
        return [];
      }
      case "compaction": return [{ kind: "note", id, at, sort: "compacted", text: "Earlier messages were summarized to make room" }];
      case "branch_summary": return [{ kind: "note", id, at, sort: "other", text: "Went back to an earlier point" }];
      // Those a session begins with say nothing new.
      case "model_change": case "thinking_level_change": {
        if (!this.talked) return [];
        this.changed = true;
        return [{ kind: "note", id, at, ...(e.type === "model_change" ? modelSet(string(e.modelId)) : thinkingSet(string(e.thinkingLevel))) }];
      }
      default: return [];
    }
  }

  /** A command from HIC: the page has no other sign of it. `changed`: but for what it changed there is a line already. */
  private command(text: string, changed: boolean): Pick<ItemOf<"note">, "sort" | "text">[] {
    const [, name, rest = ""] = /^\/(\S+)\s*([\s\S]*)$/.exec(text) ?? [];
    switch (name) {
      // The first says so itself, and the other is another session.
      case undefined: case "compact": case "new": return [];
      case "thinking": return changed ? [] : [thinkingSet(rest.toLowerCase())];
      case "model": return changed ? [] : [modelSet(rest.slice(rest.indexOf("/") + 1))];
      case "name": return [{ sort: "command", text: `Session renamed to ${oneLine(rest, 100)}` }];
      default: return [{ sort: "command", text: `Ran ${oneLine(text, 200)}` }];
    }
  }

  message(m: Message): Item[] {
    const at = m.timestamp ?? 0;
    switch (m.role) {
      case "user": {
        const sent = this.sent, item: ItemOf<"user"> = { kind: "user", id: `u${at}`, at, text: skillAsTyped(textOf(m.content)), images: imagesOf(m.content), from: "pi" };
        this.sent = undefined;
        this.talked = true;
        return [sent ? asSent(item, sent) : item];
      }
      case "assistant": return this.assistant(m, at);
      case "toolResult": {
        const id = this.idOf(string(m.toolCallId));
        if (id && typeof m.durationMs === "number") this.ms.set(id, m.durationMs);
        const item = this.tool(string(m.toolCallId), { content: m.content, details: m.details }, m.isError ? "error" : "ok");
        return item ? [item] : [];
      }
      case "bashExecution": return [{
        kind: "tool", id: `b${at}`, at, tool: "run", name: m.excludeFromContext ? "!!" : "!", what: string(m.command), state: m.cancelled || m.exitCode ? "error" : "ok", out: plain(string(m.output)),
      } as ItemOf<"tool">];
      case "custom": {
        // Ours have the same for people, in short: what the model reads is long.
        const said = m.customType === "hic-background" ? strings(record(m.details).said) : [], text = said.length > 0 ? said.join("\n") : textOf(m.content);         return m.display && text.trim() ? [{ kind: "note", id: `c${at}`, at, sort: "other", text }] : [];
      }
      default: return [];
    }
  }

  private assistant(m: Message, at: number): Item[] {
    const out: Item[] = [], again = m.stopReason === "error" && m.errorMessage === ASKS_AGAIN;
    // A step that wasn't written to its end was never done, and comes again.
    blocks(m.content).forEach((b, i) => { const item = again && b.type === "toolCall" ? undefined : this.block(b, i, at); if (item) out.push(item); });
    if (m.stopReason === "error") out.push({ kind: "note", id: `a${at}.error`, at, sort: again ? "other" : "error", text: oneLine(m.errorMessage, 600) || "The model's answer failed" });
    if (m.stopReason === "aborted") out.push({ kind: "note", id: `a${at}.error`, at, sort: "other", text: "Stopped" });
    return out;
  }

  /** One part of an answer: a text, a thought or a call. */
  block(b: Record<string, unknown>, i: number, at: number): Item | undefined {
    const id = `a${at}.${i}`;
    if (b.type === "text") return string(b.text).trim() ? { kind: "text", id, at, text: string(b.text) } : undefined;
    if (b.type === "thinking") return string(b.thinking).trim() ? { kind: "thinking", id, at, text: string(b.thinking), ...this.took(id) } : undefined;
    if (b.type !== "toolCall") return undefined;
    const call = { id, at, name: string(b.name), args: record(b.arguments) };
    this.calls.set(string(b.id), call);
    return this.called(call);
  }

  private took(id: string): { ms?: number } { const ms = this.ms.get(id); return ms === undefined ? {} : { ms }; }

  private called(call: Call): ItemOf<"tool"> {
    const tool = Object.hasOwn(TOOLS, call.name) ? TOOLS[call.name]! : "other";
    const item: ItemOf<"tool"> = { kind: "tool", id: call.id, at: call.at, tool, name: call.name, what: whatOf(tool, call.name, call.args), state: "running", ...this.took(call.id) };
    if (tool === "write") item.add = linesIn(string(call.args.content));
    return item;
  }

  /** A call that is still being written: what it is so far, and the text that is in the making. Others than these are short. */
  draft(b: Record<string, unknown>, i: number, at: number): { item: ItemOf<"tool">; text: string } | undefined {
    const name = string(b.name), tool = Object.hasOwn(TOOLS, name) ? TOOLS[name]! : "other", a = record(b.arguments);
    if (b.type !== "toolCall" || (tool !== "write" && tool !== "edit" && tool !== "run" && tool !== "other")) return undefined;
    const item: ItemOf<"tool"> = { kind: "tool", id: `a${at}.${i}`, at, tool, name, what: "", state: "running", writing: true };
    if (tool === "run") return { item, text: string(a.command) };
    if (tool === "other") return { item, text: "" };
    // Its path is whole once something comes after it.
    if (Object.keys(a).some((k) => k !== "path" && k !== "file_path")) item.what = string(a.path) || string(a.file_path);
    if (tool === "write") { item.add = linesIn(string(a.content)); return { item, text: string(a.content) }; }
    const edits = (Array.isArray(a.edits) ? a.edits : [a]).map(record), signed = (s: string, sign: string) => s.replace(/\n$/, "").split("\n").map((l) => sign + l).join("\n");
    for (const e of edits) { item.del = (item.del ?? 0) + linesIn(string(e.oldText)); item.add = (item.add ?? 0) + linesIn(string(e.newText)); }
    return { item, text: edits.flatMap((e) => [string(e.oldText) && signed(string(e.oldText), "-"), string(e.newText) && signed(string(e.newText), "+")]).filter(Boolean).join("\n") };
  }

  /** A call with what came of it, or what there is of that so far. */
  tool(callId: string, result: Result, state: "running" | "ok" | "error"): ItemOf<"tool"> | undefined {
    const call = this.calls.get(callId);
    if (!call) return undefined; // one that another tool made
    const item = this.called(call), d = record(result.details), text = plain(textOf(result.content));
    // pi-web-access says so in its details.
    item.state = state === "ok" && (item.tool === "search" || item.tool === "page") && string(d.error) ? "error" : state;
    if (item.state === "error") return { ...item, out: text || string(d.error) };
    const images = imagesOf(result.content);
    if (images > 0) item.images = images;
    switch (item.tool) {
      // Of a picture the text only says that it is one.
      case "read": if (state === "ok" && images === 0) item.lines = linesIn(text); break;
      // What the page can't open in the folder isn't shown here either.
      case "write": if (state === "ok" && string(call.args.content).trim() && !keepsSecrets(item.what)) item.out = string(call.args.content); break;
      case "edit": { const patch = string(d.patch); if (patch) Object.assign(item, countPatch(patch), { out: patch }); break; }
      case "find": case "list": item.out = text; if (state === "ok") item.lines = /^No (?:files|matches)|^\(empty/.test(text) ? 0 : linesIn(text); break;
      case "search": {
        if (state !== "ok") break;
        const kept = this.searches.get(string(d.searchId)), found = sourcesIn(text);
        const words = new Map(kept?.map((s) => [s.url, s.text]));
        item.results = (found.length ? found : (kept ?? [])).map((s) => { const w = words.get(s.url); return w ? { ...s, text: w } : s; });
        break;
      }
      case "page": {
        if (state !== "ok") break;
        const urls = strings(d.urls);
        // Several at once: they are in `what`.
        if (urls.length > 1) break;
        const url = webAddress(d.url) || webAddress(urls[0]) || webAddress(call.args.url);
        if (url) item.page = { url, title: oneLine(d.title) };
        break;
      }
      default: if ((item.name === "todo_write" || item.name === "message") && string(d.said)) item.what = oneLine(d.said, 1000); else item.out = text;
    }
    return item;
  }
}
