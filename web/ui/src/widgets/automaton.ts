// Runs a string through a drawn state machine (INF-5): deterministic or not, with ε-moves. The app works
// this out from the transitions, so it's right whatever the text around the machine says.

import type { Graph } from "./graph";

export interface Trace {
  /** The input's symbols, one per step. */
  symbols: string[];
  /** The active states before the first symbol and after each one. */
  active: Array<Set<number>>;
  /** The arrows taken to get there (indexes into the graph's edges), ε-moves included. */
  taken: Array<Set<number>>;
  accepted: boolean;
}

const RANGE = /^\[?(\S)\s*[-–]\s*(\S)\]?$/;
const ANY = /^(?:Σ|any|other|\*|\.)$/i;

/** Whether a label stands for a symbol: itself, or a range such as 0-9. */
function matches(label: string, sym: string): boolean {
  if (label === sym) return true;
  const r = RANGE.exec(label);
  return !!r && sym.length === 1 && sym >= r[1]! && sym <= r[2]!;
}

/** True if strings can be run: every arrow's labels are single characters, ranges or ε. */
export function canRun(g: Graph): boolean {
  return (
    g.edges.length > 0 &&
    g.nodes.some((n) => n.double) &&
    g.edges.every((e) => e.labels.length > 0 && e.labels.every((l) => l === "ε" || [...l].length === 1 || RANGE.test(l) || ANY.test(l)))
  );
}

export function run(g: Graph, input: string): Trace {
  const symbols = [...input.replace(/\s+/g, "").replace(/^ε$/, "")].slice(0, 200);
  const closure = (from: Set<number>, taken: Set<number>) => {
    const out = new Set(from);
    const todo = [...from];
    while (todo.length) {
      const s = todo.pop()!;
      g.edges.forEach((e, i) => {
        if (e.from !== s || !e.labels.includes("ε")) return;
        taken.add(i);
        if (!out.has(e.to)) {
          out.add(e.to);
          todo.push(e.to);
        }
      });
    }
    return out;
  };
  const first = new Set<number>();
  let now = closure(new Set(g.nodes.flatMap((n, i) => (n.start ? [i] : []))), first);
  const active = [now];
  const taken = [first];
  for (const sym of symbols) {
    const used = new Set<number>();
    const next = new Set<number>();
    for (const s of now) {
      const out = g.edges.map((e, i) => ({ e, i })).filter(({ e }) => e.from === s);
      const exact = out.filter(({ e }) => e.labels.some((l) => matches(l, sym)));
      // "other" and Σ: what no other arrow from here takes (Σ and any: every symbol).
      const rest = out.filter(({ e }) => e.labels.some((l) => ANY.test(l) && (!/^other$/i.test(l) || exact.length === 0)));
      for (const { e, i } of new Set([...exact, ...rest])) {
        next.add(e.to);
        used.add(i);
      }
    }
    now = closure(next, used);
    active.push(now);
    taken.push(used);
  }
  return { symbols, active, taken, accepted: [...now].some((i) => g.nodes[i]!.double) };
}
