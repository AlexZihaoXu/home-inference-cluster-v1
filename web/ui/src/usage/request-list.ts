// The admin's list of requests, without its look: what a request's numbers mean in words, and how new ones get into a list
// that someone may be reading.

import type { ModelRequest, RequestPage } from "@/lib/api";
import { duration, rate } from "@/lib/stats";
import { percent } from "./format";

/** The parts of a prompt, by what the model had to do for them. "cached": the node didn't say from where. */
export type Part = "memory" | "disk" | "cached" | "new";
export const PARTS: Record<Part, { name: string; about: string }> = {
  memory: { name: "Hot cache", about: "in memory" },
  disk: { name: "Cold cache", about: "from disk" },
  new: { name: "Prefilled", about: "read anew" },
  cached: { name: "Cached", about: "not known from where" },
};

type Prompt = Pick<ModelRequest, "input" | "cached" | "disk">;
/** The prompt's parts that there are, cached ones first. They add up to it. */
export function partsOf(r: Prompt): Array<{ part: Part; n: number }> {
  const all: Array<{ part: Part; n: number }> = r.disk === null
    ? [{ part: "cached", n: r.cached }]
    : [{ part: "memory", n: r.cached - r.disk }, { part: "disk", n: r.disk }];
  return [...all, { part: "new" as const, n: r.input - r.cached }].filter((p) => p.n > 0);
}
/** What a prompt mostly was; null without one. */
export const mostly = (r: Prompt & Pick<ModelRequest, "source">): Part | null => (r.input === 0 ? null : (r.source ?? "cached"));

/** Tokens per second while it wrote; null if the node didn't say. */
export const speedOf = (r: Pick<ModelRequest, "output" | "wrote">): string | null => (r.wrote && r.output > 0 ? `${rate((r.output / r.wrote) * 1000)} tok/s` : null);

/** Where a request is, or how it ended. "" for those from before the list. */
export function state(r: Pick<ModelRequest, "outcome" | "waited" | "first">): string {
  if (r.outcome === "running") return r.first !== null ? "Writing" : r.waited !== null ? "Reading" : "Waiting";
  return r.outcome === null ? "" : { done: "Done", stopped: "Stopped", failed: "Failed" }[r.outcome];
}

const WHY: Record<string, string> = {
  unreachable: "The node couldn't be reached.",
  no_node: "No node could take it: they were off, paused or still loading.",
  stopped_by_admin: "An admin stopped the node in the middle of it.",
  server_error: "Something went wrong on the server.",
  no_answer: "The node didn't answer.",
  cut_off: "The node broke off in the middle.",
  server_stopped: "The server was stopped or restarted.",
  engine_error: "The engine reported an error.",
  engine_unavailable: "The engine wasn't running.",
  queue_full: "The node was full.",
  queue_timeout: "It waited too long at the node.",
  timeout: "It ran longer than the node allows.",
  context_length_exceeded: "It was longer than the model's context.",
  payload_too_large: "It was too large.",
  thread_unknown: "The node no longer had the earlier messages. The program was told to send them again.",
  unauthorized: "The node didn't accept the server's key.",
  model_not_found: "The node doesn't have the model.",
  invalid_request: "The node didn't accept the request.",
};
export const why = (error: string): string => WHY[error] ?? `The node said: ${error.replaceAll("_", " ")}.`;

/** The times worth showing, in the order they happened. */
export function timesOf(r: ModelRequest): Array<{ name: string; value: string; strong?: boolean }> {
  const out: Array<{ name: string; value: string; strong?: boolean }> = [];
  const add = (name: string, n: number | null, strong?: boolean) => void (n !== null && out.push({ name, value: duration(n), ...(strong ? { strong } : {}) }));
  add("Waited in the queue", r.waited);
  if (r.first !== null && r.waited !== null) add("Read the prompt", Math.max(0, r.first - r.waited));
  add("Time to first token", r.first, true);
  add("Wrote", r.wrote);
  if (r.paused) add("Paused for others", r.paused);
  add(r.outcome === "running" ? "So far" : "Total", r.took, true);
  return out;
}

/** The line for screen readers. */
export function spoken(r: ModelRequest, when: string, who: string, through: string): string {
  const kind = mostly(r);
  const share = partsOf(r).find((p) => p.part === kind);
  return [
    when, who, through,
    r.input > 0 ? `${r.input} tokens in, ${percent(share!.n / r.input)} ${PARTS[kind!].name.toLowerCase()}` : "nothing read",
    `${r.output} tokens out`,
    r.first !== null && `first token after ${duration(r.first)}`,
    r.took !== null && `${duration(r.took)} in all`,
    state(r),
  ].filter(Boolean).join(", ");
}

// ---- the list while it is open ----

export interface List {
  rows: ModelRequest[];
  /** There are older ones than the last row. */
  more: boolean;
  /** New ones that wait to be shown, the newest first. */
  held: ModelRequest[];
  /** Between the held ones and the rows there are more: showing them starts the list anew. */
  gap: boolean;
}
/** Longer than this it is cut at the end as new ones come in. */
const LONG = 400;

const newer = (a: ModelRequest, b: ModelRequest) => b.at - a.at || b.id - a.id;
export const begin = (page: RequestPage): List => ({ rows: page.requests, more: page.more, held: [], gap: false });

/** The page of older ones, at the end. */
export function append(l: List, page: RequestPage): List {
  const known = new Set(l.rows.map((r) => r.id));
  return { ...l, rows: [...l.rows, ...page.requests.filter((r) => !known.has(r.id))], more: page.more };
}

/**
 * The newest page has been asked for again. The rows that are there get their newer numbers where they stand. New ones go
 * in when the list is `calm`; while someone reads it they are held back, so that nothing moves.
 */
export function refresh(l: List, page: RequestPage, calm: boolean): List {
  const now = new Map([...page.also, ...page.requests].map((r) => [r.id, r]));
  const rows = l.rows.map((r) => now.get(r.id) ?? r);
  const known = new Set(rows.map((r) => r.id));
  const last = rows.at(-1);
  const fresh = page.requests.filter((r) => !known.has(r.id) && (!l.more || !last || newer(r, last) < 0));
  const gap = page.more && rows.length > 0 && !page.requests.some((r) => known.has(r.id));
  const next = { ...l, rows, held: fresh, gap };
  if (!calm) return next;
  // What the filters no longer let through goes: a request that ran, in a list of those that run.
  const end = page.requests.at(-1);
  const fits = new Set(page.requests.map((r) => r.id));
  return show({ ...next, rows: gap ? rows : rows.filter((r) => fits.has(r.id) || (page.more && end !== undefined && newer(r, end) > 0)) }, page.more);
}

/** The held ones go in. `more`: whether there are older ones than theirs, for a list that starts anew. */
export function show(l: List, more = true): List {
  const rows = l.gap ? l.held : [...l.held, ...l.rows].sort(newer);
  const long = rows.length > LONG;
  return { rows: long ? rows.slice(0, LONG) : rows, more: long || (l.gap ? more : l.more), held: [], gap: false };
}

/** For the server: older ones than this. */
export const placeOf = (r: ModelRequest) => `${r.at}-${r.id}`;

/** Which rows are new above one that was there; not the older ones that were loaded at the end, nor those of a list that began anew. */
export function arrived(before: readonly ModelRequest[], now: readonly ModelRequest[]): number[] {
  const known = new Set(before.map((r) => r.id));
  const last = before.length ? now.findLastIndex((r) => known.has(r.id)) : now.length;
  return now.slice(0, Math.max(last, 0)).flatMap((r) => (known.has(r.id) ? [] : [r.id]));
}
