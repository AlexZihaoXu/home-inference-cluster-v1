// The list of commands in the background. No React here, so it can be tested with bun test.

import type { Placed, Program } from "./types";

export const runs = (p: Pick<Program, "state">) => p.state === "running" || p.state === "stopping";

/** A command that seems to have begun so little earlier or later began when it was thought to: only the message took longer. */
const NEAR_MS = 3000;
/** With the time here at which each began: pi says for how long, as its clock may be another. */
export function place(list: readonly Program[], before: readonly Placed[] | null, now = Date.now()): Placed[] {
  return list.map((p) => {
    const was = before?.find((b) => b.id === p.id)?.began;
    const began = now - p.ms;
    return { ...p, began: was !== undefined && Math.abs(was - began) < NEAR_MS ? was : began };
  });
}

/** How those went that have ended, in words: "5 finished", "2 failed", "1 stopped". */
export function ended(list: readonly Program[]): Array<{ words: string; bad?: boolean }> {
  const count = (...states: Program["state"][]) => list.filter((p) => states.includes(p.state)).length;
  const [done, failed, stopped] = [count("done"), count("failed", "time"), count("stopped")];
  return [...(done ? [{ words: `${done} finished` }] : []), ...(failed ? [{ words: `${failed} failed`, bad: true }] : []), ...(stopped ? [{ words: `${stopped} stopped` }] : [])];
}

/** The line that stands for several: "3 running", and how they went once none does. */
export function several(list: readonly Program[]): string {
  const n = list.filter(runs).length;
  return n ? `${n} running` : ended(list).map((e) => e.words).join(", ");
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
