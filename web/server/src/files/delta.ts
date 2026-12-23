// How many lines a change added and removed, as `git diff --stat` counts them. Only the numbers: no diff is kept or shown.

export interface Delta { added: number; removed: number }

/** Work that may go into finding what changed, in lines compared: some milliseconds. Beyond it, it's only counted which lines
 * are new and which are gone, not where. Several changes can share one. */
export interface Budget { left: number }
const WORK = 500_000;
const MAX_STEPS = 2000;

/** Lines as an editor counts them: a final newline doesn't start another. */
const linesOf = (s: string) => (s === "" ? [] : (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n"));

export function delta(before: string, after: string, budget: Budget = { left: WORK }): Delta {
  if (before === after) return { added: 0, removed: 0 };
  let [a, b] = [linesOf(before), linesOf(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  [a, b] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const [n, m] = [a.length, b.length];
  if (n === 0 || m === 0) return { added: m, removed: n };
  // Myers: the fewest lines to add and remove. `far[k]`: how far one gets in `a` on diagonal k with d of them.
  const max = Math.min(n + m, MAX_STEPS);
  const far = new Int32Array(2 * max + 3);
  for (let d = 0; d <= max && budget.left > 0; d++) {
    budget.left -= d + 1;
    for (let k = -d; k <= d; k += 2) {
      const at = k + max + 1;
      let x = k === -d || (k !== d && far[at - 1]! < far[at + 1]!) ? far[at + 1]! : far[at - 1]! + 1;
      while (x < n && x - k < m && x - k >= 0 && a[x] === b[x - k]) {
        x++;
        budget.left--;
      }
      far[at] = x;
      if (x >= n && x - k >= m) return { added: (d + m - n) / 2, removed: (d + n - m) / 2 };
    }
  }
  const left = new Map<string, number>();
  for (const l of a) left.set(l, (left.get(l) ?? 0) + 1);
  let same = 0;
  for (const l of b) {
    const c = left.get(l) ?? 0;
    if (c > 0) {
      same++;
      left.set(l, c - 1);
    }
  }
  return { added: m - same, removed: n - same };
}

export const sum = (list: readonly Delta[]): Delta => list.reduce((t, d) => ({ added: t.added + d.added, removed: t.removed + d.removed }), { added: 0, removed: 0 });

/** An edit while the model writes it: its replacements so far. The last one may be half written; what it takes away counts
 * once it's whole, so that the numbers only go up. */
export function deltaSoFar(edits: unknown, whole: boolean): Delta {
  const list = (Array.isArray(edits) ? edits : []).map((e) => ({ from: typeof e?.oldText === "string" ? e.oldText : "", to: typeof e?.newText === "string" ? e.newText : null }));
  const budget = { left: WORK };
  return sum(list.map(({ from, to }, i) => {
    if (to === null) return { added: 0, removed: 0 };
    const d = delta(from, to, budget);
    return whole || i < list.length - 1 ? d : { added: d.added, removed: 0 };
  }));
}
