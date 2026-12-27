// A reply in the order it happened (INF-1): each model turn's thinking, then its text, then its tool
// steps, then the next turn. The last turn's text is the answer; everything before it is what folds
// into one line ("Thought for 6 s · 3 searches · 1 page") once the reply is done.
// No React here, so it can be tested with bun test.

import type { ArtifactStepView, AskView, FileStepView, Round, Step } from "./api";
import { segments } from "./steps";

export type TimelineItem =
  | {
      kind: "thinking";
      key: string;
      round: number;
      text: string;
      /** Index of `text`'s first character in the reply's thinking (for the fade). */
      offset: number;
      /** Where this round's thinking ends in the full thinking (it's revealed once shown up to here). */
      end: number;
      ms: number | null;
    }
  | { kind: "text"; key: string; round: number; text: string; offset: number }
  | { kind: "steps"; key: string; round: number; steps: Step[] };

export interface TimelineInput {
  /** Thinking and text revealed so far (the whole strings when nothing animates). */
  thinking: string;
  text: string;
  /** Length of all thinking received so far. */
  fullThinking: number;
  steps: Step[];
  /** The model turns, or null for replies saved without them (then all thinking comes first). */
  rounds: Round[] | null;
  /** Total thinking time (used without rounds). */
  thinkingMs: number | null;
  /** The newest round is thinking right now (show its block even before its first letter). */
  thinkingNow: boolean;
}

export interface Timeline {
  items: TimelineItem[];
  /** The answer: the last turn's text, when nothing came after it. */
  answer: { text: string; offset: number };
}

/** s[from, to) without its leading blank lines and spaces, and where what's left starts. */
function piece(s: string, from: number, to: number): { text: string; offset: number } {
  const raw = s.slice(Math.min(from, s.length), Math.max(Math.min(to, s.length), Math.min(from, s.length)));
  const lead = raw.length - raw.trimStart().length;
  return { text: raw.slice(lead), offset: from + lead };
}

export function buildTimeline(p: TimelineInput): Timeline {
  const items: TimelineItem[] = [];
  const rounds = p.rounds && p.rounds.length ? p.rounds : null;
  if (rounds) {
    rounds.forEach((r, k) => {
      const next = rounds[k + 1];
      const end = next ? next.thinkingAt : p.fullThinking;
      const th = piece(p.thinking, r.thinkingAt, end);
      const last = k === rounds.length - 1;
      if (th.text.trim() || (last && p.thinkingNow)) {
        items.push({ kind: "thinking", key: `th${k}`, round: k, text: th.text, offset: th.offset, end, ms: r.thinkingMs });
      }
      const tx = piece(p.text, r.textAt, next ? next.textAt : p.text.length);
      if (tx.text.trim()) items.push({ kind: "text", key: `tx${k}`, round: k, text: tx.text, offset: tx.offset });
      // A round's steps show once its thinking and the text before them have been revealed.
      const thinkingShown = p.thinking.length >= end;
      const steps = p.steps.filter((s) => s.turn === k && thinkingShown && p.text.length >= s.at);
      if (steps.length) items.push({ kind: "steps", key: `s${steps[0]!.id}`, round: k, steps });
    });
  } else {
    const th = piece(p.thinking, 0, p.thinking.length);
    if (th.text.trim() || p.thinkingNow) {
      items.push({ kind: "thinking", key: "th0", round: 0, text: th.text, offset: th.offset, end: p.fullThinking, ms: p.thinkingMs });
    }
    const thinkingShown = p.thinking.length >= p.fullThinking;
    const steps = thinkingShown ? p.steps.filter((s) => s.at <= p.text.length) : [];
    let pos = 0;
    segments(p.text, steps).forEach((s, i) => {
      if (s.kind === "steps") items.push({ kind: "steps", key: `s${s.steps[0]!.id}`, round: 0, steps: s.steps });
      else {
        const tx = piece(p.text, pos, pos + s.text.length);
        if (tx.text.trim()) items.push({ kind: "text", key: `tx${i}`, round: 0, text: tx.text, offset: tx.offset });
        pos += s.text.length;
      }
    });
  }
  const last = items[items.length - 1];
  if (last && last.kind === "text") {
    items.pop();
    return { items, answer: { text: last.text, offset: last.offset } };
  }
  return { items, answer: { text: "", offset: p.text.length } };
}

/** The question that ended a reply, and the steps without it: it's shown under the text (components/Asking.tsx). What was called
 * after it didn't run. `writing`: one that is still being written. */
export function askedIn(steps: Step[]): { steps: Step[]; question: { step: string; view: AskView } | null; writing: Step | null } {
  const at = steps.findIndex((s) => s.view?.kind === "ask");
  if (at >= 0) return { steps: steps.slice(0, at), question: { step: steps[at]!.id, view: steps[at]!.view as AskView }, writing: null };
  const last = steps.at(-1);
  const writing = last?.status === "running" && ASK_TOOLS.has(last.name) ? last : null;
  return { steps: writing ? steps.slice(0, -1) : steps, question: null, writing };
}
const ASK_TOOLS = new Set(["ask_user", "ask_location"]);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A step that ran and worked (not skipped, no error). */
export const worked = (s: Step) => s.status === "done" && !s.skipped && !(s.view && "error" in s.view && s.view.error);

/** The kind of row a step makes: searches, page reads ("Read" and "Couldn't read" alike), others. */
export const stepKind = (s: Step): "search" | "page" | "file" | "python" | "chats" | "other" =>
  s.name === "web_search" ? "search" : s.name === "open_page" ? "page" : FILE_TOOLS.has(s.name) ? "file" : s.name === "run_python" ? "python" : CHAT_TOOLS.has(s.name) ? "chats" : "other";
const CHAT_TOOLS = new Set(["search_chats", "open_chat"]);
const FILE_TOOLS = new Set(["read", "ls", "view", "search", "write", "edit", "move", "copy", "delete"]);

export type Row =
  | { type: "thinking"; item: Extract<TimelineItem, { kind: "thinking" }> }
  | { type: "text"; item: Extract<TimelineItem, { kind: "text" }> }
  | { type: "step"; step: Step };

export interface RowGroup { key: string; kind: string; rows: Row[] }

/**
 * The opened list's rows in groups: rows next to each other of the same kind belong together
 * (searches, page reads, other steps); a thought and the text between rounds are groups of their own.
 */
export function groupRows(items: TimelineItem[]): RowGroup[] {
  const groups: RowGroup[] = [];
  for (const it of items) {
    if (it.kind === "steps") {
      for (const s of it.steps) {
        const kind = stepKind(s);
        const last = groups[groups.length - 1];
        if (last && last.kind === kind) last.rows.push({ type: "step", step: s });
        else groups.push({ key: `g-${s.id}`, kind, rows: [{ type: "step", step: s }] });
      }
    } else if (it.kind === "thinking") groups.push({ key: `g-${it.key}`, kind: "thinking", rows: [{ type: "thinking", item: it }] });
    else groups.push({ key: `g-${it.key}`, kind: "text", rows: [{ type: "text", item: it }] });
  }
  return groups;
}

/** Runs of steps with nothing said or thought in between, whatever their kinds; everything else by itself. Code that runs isn't part
 * of one: it has its own boxes. */
export function runsOf(groups: RowGroup[]): Array<{ key: string; steps: Step[] | null; groups: RowGroup[] }> {
  const runs: Array<{ key: string; steps: Step[] | null; groups: RowGroup[] }> = [];
  for (const g of groups) {
    const steps = g.kind === "thinking" || g.kind === "text" || g.kind === "python" ? null : g.rows.flatMap((r) => (r.type === "step" ? [r.step] : []));
    const last = runs.at(-1);
    if (steps && last?.steps) {
      last.steps.push(...steps);
      last.groups.push(g);
    } else runs.push({ key: g.key, steps, groups: [g] });
  }
  return runs;
}

/** A thinking time, as the thinking blocks show it: "6 s", "7 min 28 s". */
export const seconds = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
};

/** One part of the folded line, with the icon it gets. */
export interface SummaryPart {
  kind: "thought" | "search" | "page" | "file" | "python" | "artifact" | "chats" | "step";
  text: string;
}
/** The folded line: "Thought for 6 s", "3 searches", "1 page", with only the parts that apply. */
export function foldSummary(p: { thought: boolean; thinkingMs: number | null; steps: Step[] }): SummaryPart[] {
  const parts: SummaryPart[] = [];
  const add = (kind: SummaryPart["kind"], n: number, one: string, many: string) => n > 0 && parts.push({ kind, text: plural(n, one, many) });
  if (p.thought) parts.push({ kind: "thought", text: p.thinkingMs === null ? "Thought" : `Thought for ${seconds(p.thinkingMs)}` });
  // Only what worked: a skipped or failed call isn't a search or a page read.
  const ok = p.steps.filter(worked);
  const searches = ok.filter((s) => s.name === "web_search").length;
  const pages = ok.filter((s) => s.name === "open_page").length;
  // Files by name: writing one and changing it twice is one file.
  const onFiles = ok.filter((s) => s.view?.kind === "file" && s.view.path && s.view.op !== "ls" && s.view.op !== "search");
  const files = new Set(onFiles.map((s) => (s.view as FileStepView).path)).size;
  add("search", searches, "search", "searches");
  add("page", pages, "page", "pages");
  add("file", files, "file", "files");
  const runs = ok.filter((s) => s.name === "run_python").length;
  add("python", runs, "Python run", "Python runs");
  const published = ok.filter((s) => s.view?.kind === "artifact" && s.view.op === "publish");
  add("artifact", new Set(published.map((s) => (s.view as ArtifactStepView).id)).size, "artifact", "artifacts");
  // Different ones: a chat that was found and then read is one.
  const looks = ok.filter((s) => s.view?.kind === "chats");
  const chats = new Set(looks.flatMap((s) => (s.view?.kind === "chats" ? (s.view.chats ?? []) : [])).map((c) => c.id)).size;
  if (looks.length) parts.push({ kind: "chats", text: chats ? plural(chats, "chat", "chats") : "Searched chats" });
  add("step", ok.length - searches - pages - onFiles.length - runs - looks.length - published.length, "step", "steps");
  // Nothing worked and no thinking: still a line to open, to see what was tried.
  if (!parts.length) add("step", p.steps.length, "step", "steps");
  return parts;
}
