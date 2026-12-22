// A reply's tool steps. A reply can take several model turns: the model calls tools, gets their
// results, and goes on. messages.content holds all the text shown (every turn's text, joined) and
// messages.thinking all thinking; messages.steps (JSON, below) keeps each turn's text, tool calls and
// tool results, so the exact conversation can be sent to the node again later (follow-ups, retry,
// branch, edit) and the UI can show the steps.

import { linkKey, urlsInText } from "./web/links.ts";

export type StepView =
  | { kind: "search"; query: string; results: Array<{ title: string; url: string; published: string | null }>; error?: string }
  | { kind: "page"; url: string; finalUrl: string | null; title: string; chars: number; cut: boolean; error?: string };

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
}

export interface StoredTurn {
  /** This turn's answer text (without the separator added between turns). */
  text: string;
  calls: StepCall[];
  results: StepResult[];
}

/** messages.steps, version 1. Null for replies without tool calls. */
export interface StoredSteps {
  v: 1;
  turns: StoredTurn[];
}

/** A step as the API sends it. */
export interface UiStep {
  id: string;
  name: string;
  args: Record<string, unknown>;
  at: number;
  status: "running" | "done" | "error";
  view: StepView | null;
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
  for (const t of s.turns) {
    for (const c of t.calls) {
      const r = t.results.find((x) => x.id === c.id);
      out.push({
        id: c.id, name: c.name, args: c.args, at: c.at,
        status: r ? (r.isError ? "error" : "done") : running ? "running" : "error",
        view: r?.view ?? null,
      });
    }
  }
  return out;
}

/**
 * The sources to list under an answer: the pages it opened, and the search results whose links the
 * answer cites. When it cites none and opened none, the first few search results.
 */
export function sourcesOf(s: StoredSteps | null, answer: string): Array<{ title: string; url: string }> {
  if (!s) return [];
  const cited = new Set(urlsInText(answer).map(linkKey).filter((k): k is string => k !== null));
  const seen = new Set<string>();
  const opened: Array<{ title: string; url: string }> = [];
  const found: Array<{ title: string; url: string; cited: boolean }> = [];
  const results = s.turns.flatMap((t) => t.results).filter((r) => r.view && !r.isError);
  for (const r of results) {
    const v = r.view!;
    if (v.kind !== "page") continue;
    const url = v.finalUrl ?? v.url;
    const k = linkKey(url);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    opened.push({ title: v.title || url, url });
  }
  for (const r of results) {
    const v = r.view!;
    if (v.kind !== "search") continue;
    for (const i of v.results) {
      const k = linkKey(i.url);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      found.push({ title: i.title, url: i.url, cited: cited.has(k) });
    }
  }
  const citedResults = found.filter((f) => f.cited).map(({ title, url }) => ({ title, url }));
  if (opened.length || citedResults.length) return [...opened, ...citedResults];
  return found.slice(0, 5).map(({ title, url }) => ({ title, url }));
}

/** The URLs in a reply's search results (for the allowed-links rule). */
export function searchUrlsOf(s: StoredSteps | null): string[] {
  if (!s) return [];
  return s.turns.flatMap((t) => t.results.flatMap((r) => (r.view?.kind === "search" ? r.view.results.map((x) => x.url) : [])));
}
