// The list of commands and monitors in the background and of pi's helpers. No React here, so it can be tested with bun test.

import type { Entry, Job, PlacedHelper, PlacedJob } from "./types";

type Known = Pick<Entry, "state">;
/** It isn't over: a helper can also wait for its turn. */
export const runs = (p: Known) => p.state === "running" || p.state === "stopping" || p.state === "waiting";
/** It's done, and stays there for messages: not among those that are over. */
export const isReady = (p: Known): boolean => p.state === "done" && (p as { ready?: boolean }).ready === true;
/** Nobody is at work on what pi does: it has stopped, and no subagent goes on for it. (A command can be a server that runs all day.) */
export const rests = (state: string, helpers: readonly Known[] | null): boolean => state === "idle" && !helpers?.some(runs);
export const isHelper = (p: Entry): p is PlacedHelper => "task" in p;

export type Kind = "subagent" | "workflow" | "command" | "monitor";
export const kindOf = (p: Entry): Kind => (!isHelper(p) ? (p.monitor ? "monitor" : "command") : p.flow ? "workflow" : "subagent");
/** What the strip says of one that isn't over. (A command stands there as it was typed, so it needs no name, and only a monitor is watching.) */
export function atWork(p: Entry): string {
  const kind = kindOf(p), word = isReady(p) ? "Ready" : p.state === "stopping" ? "Stopping" : p.state === "waiting" ? "Waiting" : kind === "subagent" ? "Working" : kind === "monitor" ? "Watching" : "Running";
  return kind === "command" || kind === "monitor" ? word : `${kind === "subagent" ? "Subagent" : "Workflow"} ${word.toLowerCase()}`;
}

/** A command that seems to have begun so little earlier or later began when it was thought to: only the message took longer. */
const NEAR_MS = 3000;
/** With the time here at which each began: pi says for how long, as its clock may be another. */
export function place<T extends Known & { id: string; ms: number }>(list: readonly T[], before: ReadonlyArray<T & { began: number }> | null, now = Date.now()): Array<T & { began: number }> {
  return list.map((p) => {
    // (One that waited hadn't begun.)
    const was = before?.find((b) => b.id === p.id && b.state !== "waiting")?.began;
    const began = now - p.ms;
    return { ...p, began: was !== undefined && Math.abs(was - began) < NEAR_MS ? was : began };
  });
}

/** Jobs with their times by the clock here. Those that seem to have moved by a little haven't, so the time until the next run never jumps. */
export function placeJobs(list: readonly Job[], before: readonly PlacedJob[] | null, now = Date.now()): PlacedJob[] {
  const near = (at: number, was: number | undefined) => (was !== undefined && Math.abs(was - at) < NEAR_MS ? was : at);
  return list.map((j) => {
    const was = before?.find((b) => b.id === j.id);
    return { ...j, nextAt: j.next === undefined ? undefined : near(now + j.next, was?.nextAt), lastAt: j.last && near(now - j.last.ago, was?.lastAt) };
  });
}

/** How those went that have ended, in words: "5 finished", "2 failed", "1 stopped". */
export function ended(list: readonly Known[]): Array<{ words: string; bad?: boolean }> {
  const count = (...states: Entry["state"][]) => list.filter((p) => states.includes(p.state)).length;
  const [done, failed, stopped] = [count("done"), count("failed", "time"), count("stopped")];
  return [...(done ? [{ words: `${done} finished` }] : []), ...(failed ? [{ words: `${failed} failed`, bad: true }] : []), ...(stopped ? [{ words: `${stopped} stopped` }] : [])];
}

/** The line that stands for several: "3 subagents working, 1 waiting", "1 subagent waiting, 2 ready", "2 subagents, 1 command", and how they went once none is there any more. */
export function several(list: readonly Entry[]): string {
  const on = list.filter((p) => runs(p) || isReady(p)), count = (n: number, kind: Kind) => `${n} ${kind}${n === 1 ? "" : "s"}`;
  const kinds = (["subagent", "workflow", "command", "monitor"] as const).map((kind) => ({ kind, n: on.filter((p) => kindOf(p) === kind).length })).filter((k) => k.n > 0);
  if (kinds.length === 0) return ended(list).map((e) => e.words).join(", ");
  if (kinds.length > 1) return kinds.map((k) => count(k.n, k.kind)).join(", ");
  const { kind, n } = kinds[0]!, waiting = on.filter((p) => p.state === "waiting").length, ready = on.filter(isReady).length;
  const [first, ...rest] = [{ n: n - waiting - ready, word: kind === "subagent" ? "working" : kind === "monitor" ? "watching" : "running" }, { n: waiting, word: "waiting" }, { n: ready, word: "ready" }].filter((x) => x.n > 0);
  return [`${count(first!.n, kind)} ${first!.word}`, ...rest.map((x) => `${x.n} ${x.word}`)].join(", ");
}

/** More than this of an output isn't kept. */
const MOST = 100_000;
const KEPT = 60_000;
export interface Written { text: string; cut: boolean }
/** With another piece: `fresh` begins again. */
export function written(before: Written | null, piece: { text: string; fresh?: boolean; cut?: boolean }): Written {
  const text = piece.fresh || !before ? piece.text : before.text + piece.text;
  const cut = piece.fresh || !before ? !!piece.cut : before.cut;
  if (text.length <= MOST) return { text, cut };
  const from = text.length - KEPT;
  const line = text.indexOf("\n", from) + 1;
  return { text: text.slice(line > 0 && line < from + 2000 ? line : from), cut: true };
}
