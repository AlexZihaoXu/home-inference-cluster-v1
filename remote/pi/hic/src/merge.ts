// A branch of the conversation whose steps go into it: one message, whose text is the branch's report and which has the steps in its details. pi has no way
// to add another agent's steps to a session, so they take their place in it here: before each request, for a summary, and for a new branch. Exactly as
// the branch sent them, so that the server still has them.

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

type Json = Record<string, any>;
/** `size`: its steps, in tokens. `after`: what the main agent reads behind them. */
export interface Merged { steps: Json[]; after: string; size: number }

/** More than this at once is a report's work: pi keeps the newest messages when it makes room, and would keep all of these. */
export const MOST = 60_000;
/** So much stays free for what comes after. */
const FREE = 10_000;
/** As pi has it, unless its settings say otherwise: from there on it makes room. */
const RESERVE = 16_384;

const mergedIn = (m: Json | undefined): Merged | undefined => { const d = m?.details?.merged; return Array.isArray(d?.steps) && typeof d.after === "string" ? d : undefined; };

/** Those of a branch's entries that its model read or wrote. */
export const stepsOf = (entries: readonly Json[]): Json[] => entries.flatMap((e) => (e.type === "message" && e.message?.role !== "system" ? [e.message]
  : e.type === "custom_message" ? [{ role: "custom", customType: e.customType, content: e.content, display: e.display, timestamp: Date.parse(e.timestamp) }] : []));

/** The messages with the steps in their place; undefined if there are none. */
export function whole(messages: readonly Json[]): Json[] | undefined {
  if (!messages.some((m) => m.role === "custom" && mergedIn(m))) return undefined;
  return messages.flatMap((m) => { const is = m.role === "custom" ? mergedIn(m) : undefined; return is ? [...is.steps, { ...m, content: is.after, details: undefined }] : [m]; });
}
/** The same for the entries that a branch begins with. An entry's first step has its id, as a summary may say that it's kept from there. */
export function wholeEntries(entries: readonly Json[]): Json[] {
  if (!entries.some((e) => e.type === "custom_message" && mergedIn(e))) return entries.slice();
  let last: string | null = null;
  return entries.flatMap((e) => {
    const is = e.type === "custom_message" ? mergedIn(e) : undefined, stamp = (m: Json) => new Date(m.timestamp || Date.parse(e.timestamp)).toISOString();
    const all = is ? [...is.steps.map((m, i) => ({ ...(m.role === "custom" ? { type: "custom_message", customType: m.customType, content: m.content, display: m.display } : { type: "message", message: m }), id: i === 0 ? e.id : `${e.id}.${i}`, timestamp: stamp(m) })), { ...e, id: `${e.id}.end`, content: is.after, details: undefined }] : [{ ...e }];
    for (const x of all as Json[]) { x.parentId = last; last = x.id as string; }
    return all as Json[];
  });
}
/** For pi's summary: it would only see the report. (That pi reads the lists again after this isn't written anywhere. If it stops, the summary has the report.) */
export function summarized(preparation: Json | undefined): void {
  for (const k of ["messagesToSummarize", "turnPrefixMessages"]) { const list = preparation?.[k], all = Array.isArray(list) && whole(list); if (all) list.splice(0, list.length, ...all); }
}

/** So many tokens a text or some messages are, at most. */
export const tokensIn = (x: unknown): number => Math.ceil((typeof x === "string" ? x : JSON.stringify(x) ?? "").length / 4);
/** How much the conversation can still take before pi makes room. */
export function roomIn(c: ExtensionContext, reserve = RESERVE): number {
  const u = c.getContextUsage(), size = u?.contextWindow ?? c.model?.contextWindow ?? 0;
  let used = u?.tokens ?? undefined;
  // Right after a summary pi doesn't know it.
  if (used === undefined) try { const { messages } = c.sessionManager.buildSessionProjection(); used = tokensIn(whole(messages as Json[]) ?? messages); } catch { used = size / 2; }
  return Math.max(0, Math.floor(size - reserve - used));
}
export const fits = (size: number, room: number): boolean => size <= MOST && size + FREE <= room;
