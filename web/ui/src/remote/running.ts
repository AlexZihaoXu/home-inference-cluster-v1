// The list of commands in the background and of pi's helpers. No React here, so it can be tested with bun test.

import type { Entry, Job, PlacedHelper, PlacedJob } from "./types";

type Known = Pick<Entry, "state">;
/** It isn't over: a helper can also wait for its turn. */
export const runs = (p: Known) => p.state === "running" || p.state === "stopping" || p.state === "waiting";
export const isHelper = (p: Entry): p is PlacedHelper => "task" in p;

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

/** The line that stands for several: "3 running, 1 waiting", and how they went once none does. */
export function several(list: readonly Known[]): string {
  const waiting = list.filter((p) => p.state === "waiting").length, n = list.filter(runs).length - waiting;
  return n || waiting ? [n && `${n} running`, waiting && `${waiting} waiting`].filter(Boolean).join(", ") : ended(list).map((e) => e.words).join(", ");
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
