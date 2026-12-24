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

/** Those that run first, then the newest; but one that has a place in `known` keeps it, and new ones come on top. */
export function inOrder(list: readonly Placed[], known: readonly string[]): Placed[] {
  const newest = [...list].reverse();
  if (!known.length) return newest.sort((a, b) => Number(runs(b)) - Number(runs(a)));
  return [...newest.filter((p) => !known.includes(p.id)), ...known.flatMap((id) => list.find((p) => p.id === id) ?? [])];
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
