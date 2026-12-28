// pi's helpers: which step of the conversation is whose, and their words there. No React here, so it can be tested with bun test.

import { runs } from "./running";
import { merge } from "./session";
import type { Helper, Item, PlacedHelper, Tool, ToolItem, UserItem } from "./types";
import { awaitWords, skillOf, skillWords } from "./words";

/** What pi does, in words: while it runs, done, and when it didn't work. */
export const VERBS: Record<Exclude<Tool, "search" | "page">, [string, string, string]> = {
  run: ["Running", "Ran", "Failed"],
  read: ["Reading", "Read", "Couldn't read"],
  edit: ["Editing", "Edited", "Couldn't edit"],
  write: ["Writing", "Wrote", "Couldn't write"],
  list: ["Listing files", "Listed files", "Couldn't list files"],
  find: ["Looking for", "Looked for", "Couldn't look for"],
  other: ["Using", "Used", "Didn't work"],
};

/** The same for reading a skill. */
export const SKILL: [string, string, string] = ["Reading the skill", "Read the skill", "Couldn't read the skill"];

/** The step that gives a task to a helper. Only asked where pi's package has them: another tool could have this name. */
export const isAsking = (i: Item): i is ToolItem => i.kind === "tool" && i.tool === "other" && i.name === "agent";

/** The step that begins a workflow. */
export const isFlowStep = (i: Item): i is ToolItem => i.kind === "tool" && i.tool === "other" && i.name === "workflow";

/** Steps, where helpers that were asked one after the other are one. */
export type Part<T extends Item> = { key: string; asked: ToolItem[] } | { key: string; step: T };
export function partsOf<T extends Item>(steps: readonly T[], helpers: boolean): Part<T>[] {
  const out: Part<T>[] = [];
  for (const step of steps) {
    const last = out.at(-1);
    if (!helpers || !isAsking(step)) out.push({ key: step.id, step });
    else if (last && "asked" in last) last.asked.push(step);
    else out.push({ key: step.id, asked: [step] });
  }
  return out;
}

/** By the step that started each. (Those of a workflow were started by the script.) */
export const byCall = (list: readonly PlacedHelper[] | null): ReadonlyMap<string, PlacedHelper> => new Map((list ?? []).flatMap((h) => (h.call === undefined || h.workflow ? [] : [[h.call, h] as const])));

/** How a helper is: by its own word, or, when pi's list doesn't have it (any more), by its step. */
export const stateOfAsked = (item: ToolItem, h: Helper | undefined): Helper["state"] => h?.state ?? (item.state === "running" ? "running" : item.state === "error" ? "failed" : "done");

/** In front of what one was asked. `waits`: pi waits for it; else it works in the background, and the asking is over. */
export function askedWords(state: Helper["state"], name?: string, waits = true): string {
  const who = name || "a subagent";
  switch (state) {
    case "done": return `Asked ${who}`;
    case "failed": return name ? `${name} failed` : "A subagent failed";
    case "stopped": return `Stopped ${who}`;
    default: return `${waits ? "Asking" : "Asked"} ${who}`;
  }
}
/** For several at once. */
export const groupWords = (states: ReadonlyArray<Helper["state"]>, waits = true): string => `${waits && states.some((state) => runs({ state })) ? "Asking" : "Asked"} ${states.length} subagents`;

/** What a helper does right now: its step, or what it writes, which is the next step or its answer. `tool`: beside `what`. */
export function nowWords(h: Pick<Helper, "state" | "now" | "writes" | "awaits">): { verb: string; what: string; tool?: Tool } {
  if (h.state === "waiting") return { verb: h.awaits ? awaitWords(h.awaits) : "Waiting for its turn", what: "" };
  if (h.state === "stopping") return { verb: "Stopping", what: "" };
  if (!h.now && h.writes === true) return { verb: "Writing", what: "" };
  const at = h.now ?? (h.writes || null);
  if (!at || at === true) return { verb: "Thinking", what: "" };
  const { tool, what } = at;
  if (!h.now && tool === "run") return { verb: "Writing a command", what: "" };
  const skill = tool === "read" ? skillOf(what) : null;
  if (skill) return { verb: SKILL[0], what: skillWords(skill), tool };
  return { verb: tool === "search" ? "Searching" : tool === "page" ? "Reading" : VERBS[tool][0], what, tool };
}

/** What the page has of one's steps. */
export interface Steps { items: Item[]; cut: boolean }
/** More than so many aren't kept: pi sends the newest hundred each time. */
const MOST = 400;
/** With what pi says now. Steps that didn't change stay the same objects, and those that pi has left out since stay on the page. */
export function stepsOf(before: Steps | null, now: { items?: Item[]; cut?: boolean }): Steps {
  const m = merge(before?.items ?? null, now.items ?? [], !!now.cut);
  return { items: m.items.slice(-MOST), cut: m.items.length > MOST || (m.kept ? !!before?.cut : m.more) };
}

/** What it has read and done, and the messages it hasn't read yet. */
export function unreadOf(items: readonly Item[]): { read: Item[]; unread: UserItem[] } {
  const waits = (i: Item): i is UserItem => i.kind === "user" && !!i.waits;
  return { read: items.filter((i) => !waits(i)), unread: items.filter(waits) };
}

/** What pi's package lets one do from here: nothing, write to those at work, or also to those that are done, and interrupt one. */
export type Tells = "work" | "all" | null;
export const hears = (h: Helper, tells: Tells): boolean => (tells === "all" ? h.tells === true : tells === "work" && (h.state === "running" || h.state === "waiting"));

/** While one works, the text at its end is still being written, which pi doesn't say of helpers. */
export function writing(items: Item[]): Item[] {
  const last = items.at(-1);
  return (last?.kind === "text" || (last?.kind === "thinking" && last.ms == null)) && !last.open ? [...items.slice(0, -1), { ...last, open: true }] : items;
}

/** What the panel of helpers, commands and jobs is called, whatever is in it. */
export const ACTIVITIES = "Activities";
