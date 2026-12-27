// A reply's tool steps. A reply can take several model turns: the model calls tools, gets their
// results, and goes on. messages.content holds all the text shown (every turn's text, joined) and
// messages.thinking all thinking; messages.steps (JSON, below) keeps each turn's text, tool calls and
// tool results, so the exact conversation can be sent to the node again later (follow-ups, retry,
// branch, edit) and the UI can show the steps.

import type { Way } from "./files/kind.ts";
import { shortArgs } from "./files/tools.ts";
import { linkKey, urlsInText } from "./web/links.ts";
import { citedIds, numberedSources } from "./web/source-ids.ts";

/** A search result as the UI shows it. `snippet` is missing in replies saved before 2026-12-22. */
export interface FoundPage {
  title: string;
  url: string;
  published: string | null;
  snippet?: string;
  /** The number the model cites it by ("S3"); missing in replies saved before 2026-12-22. */
  id?: string;
}

/** Start of the result a call gets when the reply has used up its tool calls (llm.ts). */
export const TOOL_LIMIT_TEXT = "Tool limit reached";

export type StepView =
  | { kind: "search"; query: string; results: FoundPage[]; error?: string }
  | { kind: "page"; url: string; finalUrl: string | null; title: string; chars: number; cut: boolean; error?: string; id?: string; /** Not from the site, which turned us away: the copy of this search service (web/copies.ts). */ copy?: string }
  | FileView
  | PythonView
  | ArtifactStep
  | ChatsView
  | AskView
  | PlacesView;

/** A question to the person that ended the reply (ask/tools.ts). The answer is the next message. */
export interface AskView {
  kind: "ask";
  about: "choice" | "location";
  /** choice. */
  question?: string;
  choices?: string[];
  /** location: what for. */
  reason?: string;
}

/** Places that were looked up for a map (places/tool.ts). */
export interface PlacesView {
  kind: "places";
  /** In the order they were asked for; `found` is empty when nothing was. For a kind of place it's the nearest ones. */
  places: Array<{ asked: string; found: Array<{ name: string; about: string; km?: number }>; /** Only something with a similar name, or somewhere else. */ weak?: true }>;
  /** Some weren't found because they are outside of this area, the only one with streets and buildings: "Iceland". */
  known?: string;
  /** The address services that knew some of them (places/addresses.ts): "US Census Bureau". */
  from?: string[];
}

/** What a reply did with the person's artifacts (artifacts/tools.ts). */
export interface ArtifactStep {
  kind: "artifact";
  op: "publish" | "list" | "open";
  /** The artifact, and the version that was made or opened. */
  id?: string;
  title?: string;
  name?: string;
  v?: number;
  /** publish: it wasn't there before. */
  created?: boolean;
  /** publish: that version is the same text, so none was made. */
  same?: boolean;
  /** The chat's file: its path, and the state that was published or made. */
  path?: string;
  file?: string;
  /** publish, of one that was there: lines. */
  added?: number;
  removed?: number;
  /** list: what for, and how many there are. */
  query?: string;
  count?: number;
  error?: string;
}

/** A look into the person's other chats (chat-search/). Without what was found: that stays with the chats it's from, and `set`
 * names it. For the page `chats` is filled in each time (Finder.shown), and never stored. */
export interface ChatsView {
  kind: "chats";
  way: "search" | "open";
  /** Only "found" looked at anything. */
  ended: "found" | "denied" | "unanswered" | "stopped" | "failed";
  query?: string;
  error?: string;
  /** Allowed for this call only, or for all in this chat. */
  by?: "once" | "chat";
  set?: string;
  /** How many chats it was. Fewer in `chats`: the others were deleted since. */
  count?: number;
  /** open: which messages, of how many. */
  from?: number;
  to?: number;
  total?: number;
  chats?: FoundChat[];
}
export interface FoundChat {
  id: string;
  title: string;
  /** The newest message that was looked at. */
  at: number;
  pieces?: Array<{ role: "user" | "assistant"; text: string }>;
}

/** A run of Python (python/tool.ts). The code is in the call's arguments. */
export interface PythonView {
  kind: "python";
  ended: "done" | "error" | "time" | "memory" | "output" | "broken" | "not run";
  /** How long the code ran. */
  ms?: number;
  /** What ran it, for people who want to know. */
  how: string;
  /** Those handed in, by their paths. */
  files?: string[];
  output?: string;
  /** The last expression's. */
  value?: string;
  /** The traceback, or why it wasn't run. */
  error?: string;
  /** Files of the chat that it made or changed. `upload`: the attachment, of one that isn't a text of the chat's own, and how that is read. */
  made?: Array<{ path: string; id: string; size: number; lines: number; versions: boolean; v: number; created: boolean; title?: string; upload?: string; label?: string; way?: Way }>;
  /** Attachments, with their sizes. */
  pictures?: Array<{ id: string; width: number; height: number }>;
  /** What was cut, left out or stopped, in plain words. */
  notes?: string[];
}

/** A picture that a tool shows the model. In later turns it's sent again by its id, like the ones people upload. */
export interface Picture {
  /** An attachment's. */
  id: string;
  mime: string;
  size: number;
}

/** A file tool's step (INF-6, INF-19): what it did, never the text. */
export interface FileView {
  kind: "file";
  op: "read" | "ls" | "view" | "search" | "write" | "edit" | "move" | "copy" | "delete" | "link";
  path: string;
  /** What part it was, or how much was found, for people: "Lines 1 to 2,000 of 48,210". */
  note?: string;
  /** move, copy: the new path. */
  to?: string;
  /** search: what for. */
  query?: string;
  /** Of an uploaded file: its kind, such as "PDF". */
  label?: string;
  /** view: the pictures, by their ids. */
  pictures?: string[];
  /** delete: a folder with so many files. */
  folder?: number;
  /** Its name for people. */
  title?: string;
  /** write, edit: the file after it (its change's id, only valid in this chat). */
  id?: string;
  size?: number;
  lines?: number;
  versions?: boolean;
  v?: number;
  created?: boolean;
  /** How many replacements an edit made. */
  edits?: number;
  /** Lines it added and removed, for a file that was there. */
  added?: number;
  removed?: number;
  error?: string;
}

export interface StepCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** How much of the shown text (messages.content) came before this call. */
  at: number;
}

export interface StepResult {
  id: string;
  name: string;
  isError: boolean;
  /** The text the model got. */
  content: string;
  /** What the UI shows. */
  view: StepView | null;
  ms: number | null;
  /** What the model saw besides the text. */
  pictures?: Picture[];
}

export interface StoredTurn {
  /** This turn's answer text (without the separator added between turns). */
  text: string;
  calls: StepCall[];
  results: StepResult[];
  /** Where this turn's thinking starts in messages.thinking (missing in replies saved before INF-1 r8). */
  thinkingAt?: number;
  /** Where this turn's text starts in messages.content. */
  textAt?: number;
  /** How long this turn thought (ms), null when it didn't. */
  thinkingMs?: number | null;
}

/** One model turn as the UI places it: its thinking and text start, and its own thinking time. */
export interface UiRound {
  thinkingAt: number;
  textAt: number;
  thinkingMs: number | null;
}

/** messages.steps, version 1. Null for replies without tool calls. */
export interface StoredSteps {
  v: 1;
  turns: StoredTurn[];
}

/** The model still writes the call; it has to wait for its turn; what runs it has to start; it runs.
 * "asking": it waits for the person's word, and the event has the question. */
export type ToolStage = "writing" | "asking" | "waiting" | "starting" | "running";

/** A step as the API sends it. */
export interface UiStep {
  id: string;
  name: string;
  args: Record<string, unknown>;
  at: number;
  status: "running" | "done" | "error";
  view: StepView | null;
  /** Index of the model turn that made the call. */
  turn: number;
  /** The call never ran: the reply had used up its tool calls. */
  skipped?: true;
}

export const isSkipped = (r: { isError: boolean; content: string } | undefined): boolean => !!r?.isError && r.content.startsWith(TOOL_LIMIT_TEXT);

/** A source under an answer; date and extract when a search returned the page. */
export interface UiSource {
  title: string;
  url: string;
  published?: string;
  snippet?: string;
  /** The number the answer cites it by ("[S3]"). */
  id?: string;
}

export function parseSteps(raw: string | null): StoredSteps | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as StoredSteps;
    return s && s.v === 1 && Array.isArray(s.turns) ? s : null;
  } catch {
    return null;
  }
}

/** Only worth storing when a tool was called. */
export function hasCalls(s: StoredSteps | null): s is StoredSteps {
  return !!s && s.turns.some((t) => t.calls.length > 0);
}

export function uiSteps(s: StoredSteps | null, running = false): UiStep[] {
  if (!s) return [];
  const out: UiStep[] = [];
  s.turns.forEach((t, turn) => {
    for (const c of t.calls) {
      const r = t.results.find((x) => x.id === c.id);
      out.push({
        id: c.id, name: c.name, args: shortArgs(c.name, c.args), at: c.at,
        status: r ? (r.isError ? "error" : "done") : running ? "running" : "error",
        view: r?.view ?? null, turn, ...(isSkipped(r) ? { skipped: true as const } : {}),
      });
    }
  });
  return out;
}

/** Each turn's place in the reply, or null when they weren't recorded (older replies). */
export function uiRounds(s: StoredSteps | null): UiRound[] | null {
  if (!s || !s.turns.length || !s.turns.every((t) => typeof t.thinkingAt === "number" && typeof t.textAt === "number")) return null;
  return s.turns.map((t) => ({ thinkingAt: t.thinkingAt!, textAt: t.textAt!, thinkingMs: t.thinkingMs ?? null }));
}

/**
 * The sources to list under an answer. With source numbers: the ones it cites, in order, also from earlier replies
 * (`earlier`). Without (older replies, or no citation): the pages it opened and the search results whose links it
 * contains; when there are none, the first few search results.
 */
export function sourcesOf(s: StoredSteps | null, answer: string, earlier?: ReadonlyMap<string, UiSource>): UiSource[] {
  const own = numberedSources(s);
  const byNumber = citedIds(answer).map((id) => own.get(id) ?? earlier?.get(id)).filter((x): x is UiSource => x !== undefined);
  if (byNumber.length > 0) return byNumber;
  if (!s) return [];
  const cited = new Set(urlsInText(answer).map(linkKey).filter((k): k is string => k !== null));
  citeLooseMatches(s, cited);
  const seen = new Set<string>();
  const opened: UiSource[] = [];
  const found: Array<{ source: UiSource; cited: boolean }> = [];
  const results = s.turns.flatMap((t) => t.results).filter((r) => r.view && !r.isError);
  // What the searches said about each page.
  const about = new Map<string, Pick<UiSource, "published" | "snippet" | "id">>();
  for (const r of results) {
    const v = r.view!;
    if (v.kind !== "search") continue;
    for (const i of v.results) {
      const k = linkKey(i.url);
      if (k && !about.has(k)) about.set(k, { ...(i.published ? { published: i.published } : {}), ...(i.snippet ? { snippet: i.snippet } : {}), ...(i.id ? { id: i.id } : {}) });
    }
  }
  for (const r of results) {
    const v = r.view!;
    if (v.kind !== "page") continue;
    const url = v.finalUrl ?? v.url;
    const k = linkKey(url);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    opened.push({ title: v.title || url, url, ...about.get(k) });
  }
  for (const r of results) {
    const v = r.view!;
    if (v.kind !== "search") continue;
    for (const i of v.results) {
      const k = linkKey(i.url);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      found.push({ source: { title: i.title, url: i.url, ...about.get(k) }, cited: cited.has(k) });
    }
  }
  const citedResults = found.filter((f) => f.cited).map((f) => f.source);
  if (opened.length || citedResults.length) return [...opened, ...citedResults];
  return found.slice(0, 5).map((f) => f.source);
}

/** A link key without its query: host, port and path. */
const withoutQuery = (key: string) => key.split("?")[0]!;

/**
 * For the Sources list only: an answer often cites a search result without its query string
 * ("…/article.html" for "…/article.html?searchResultPosition=7"). A cited link that matches no result
 * exactly counts for the one result with the same host and path, if exactly one has it and the path
 * isn't empty (pages told apart by their query, like youtube.com/watch?v=…, stay apart).
 * Adds the matched results' keys to `cited`.
 */
function citeLooseMatches(s: StoredSteps, cited: Set<string>) {
  const byPath = new Map<string, Set<string>>();
  for (const r of s.turns.flatMap((t) => t.results)) {
    if (r.isError || r.view?.kind !== "search") continue;
    for (const i of r.view.results) {
      const k = linkKey(i.url);
      if (!k) continue;
      const p = withoutQuery(k);
      if (!byPath.has(p)) byPath.set(p, new Set());
      byPath.get(p)!.add(k);
    }
  }
  const exact = new Set([...byPath.values()].flatMap((v) => [...v]));
  for (const k of [...cited]) {
    if (exact.has(k)) continue;
    const p = withoutQuery(k);
    if (!p.includes("/")) continue; // a bare domain
    const hits = byPath.get(p);
    if (hits && hits.size === 1) cited.add([...hits][0]!);
  }
}

/** The URLs in a reply's search results (for the allowed-links rule). */
export function searchUrlsOf(s: StoredSteps | null): string[] {
  if (!s) return [];
  return s.turns.flatMap((t) => t.results.flatMap((r) => (r.view?.kind === "search" ? r.view.results.map((x) => x.url) : [])));
}
