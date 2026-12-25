// A workflow as it's kept: what it's about, its helpers, and what happened. workflow.ts runs it; tell.ts, look.ts and follow.ts say how
// far it is.

import { tokensOf, workedFor, type Helper } from "./helpers.ts";
import type { FlowNow } from "./protocol.ts";

/** One helper of a workflow, also after helpers.ts has forgotten it. */
export interface Part { label: string; state: Helper["state"]; id?: string; helper?: Helper | undefined; steps: number; ms: number; tokens: number; error?: string }
export interface Flow {
  /** "w1" */
  id: string; title: string; call: string; started: number; ended?: number;
  state: "running" | "stopping" | "done" | "failed" | "stopped";
  by?: "user" | "model" | "reload" | "closed";
  phase?: string;
  parts: Part[];
  /** What happened, in order: a phase, a word, a helper. */
  events: ({ at: number } & ({ phase: string } | { log: string } | { part: Part }))[];
  /** What of it gave null, and why. */
  failures: string[];
  /** The script's result as text; or what went wrong. */
  result?: string; error?: string;
}
export const isFlow = (x: object): x is Flow => "parts" in x;
export const flowOver = (f: Pick<Flow, "state">): boolean => f.state !== "running" && f.state !== "stopping";

/** One of its helpers right now. */
export const partNow = (p: Part): Part => (p.helper ? { ...p, state: p.helper.state, steps: p.helper.steps, ms: workedFor(p.helper), tokens: tokensOf(p.helper) } : p);
export function countOf(f: Flow): FlowNow {
  const all = f.parts.map((p) => partNow(p).state), n = (...s: string[]) => all.filter((x) => s.includes(x)).length;
  return { total: all.length, done: n("done"), failed: n("failed", "stopped"), running: n("running", "stopping"), waiting: n("waiting") };
}
export const flowTokens = (f: Flow): number => f.parts.reduce((n, p) => n + partNow(p).tokens, 0);
