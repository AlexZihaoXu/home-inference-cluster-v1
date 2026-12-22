// Quizzes and flashcards without their looks (INF-5): which option is right, and what's kept.

import type { Json } from "./state";
import type { Option } from "./catalog";

const norm = (s: string) => s.replace(/\$|\\[()]|\*\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
/** "B) Paris" → "Paris" */
export const bareOption = (s: string) => s.replace(/^\s*(?:\(?[A-Ha-h][).:]\s+)/, "");

/** The place of the right option, or -1 when the answer names none. The answer is its text; a letter or a
 * number (from 0) counts only when no option reads like that. */
export function rightOption(options: Option[], answer: string | undefined): number {
  if (answer === undefined) return -1;
  const a = norm(answer);
  const i = options.findIndex((o) => norm(o.label) === a || norm(String(o.value ?? "")) === a);
  if (i >= 0) return i;
  const bare = norm(bareOption(answer));
  const j = options.findIndex((o) => norm(bareOption(o.label)) === bare);
  if (j >= 0) return j;
  if (/^[a-h][).]?$/.test(a)) return a.charCodeAt(0) - 97 < options.length ? a.charCodeAt(0) - 97 : -1;
  return /^\d$/.test(a) && Number(a) < options.length ? Number(a) : -1;
}

const UP: Record<string, string> = { ...Object.fromEntries([..."0123456789"].map((c, i) => [c, "⁰¹²³⁴⁵⁶⁷⁸⁹"[i]!])), "+": "⁺", "-": "⁻", "−": "⁻", n: "ⁿ", x: "ˣ", t: "ᵗ", k: "ᵏ", a: "ᵃ", b: "ᵇ", " ": "" };
/** "3x^2" and "e^(2x)" with raised exponents, where the text isn't LaTeX or code anyway. */
export function raised(s: string): string {
  if (!s.includes("^") || /[$`\\]/.test(s)) return s;
  return s.replace(/(?<=[\w)\]])\^(?:\(([^()]{1,8})\)|([-−]?(?:\d+|[a-z](?![a-z]))))/g, (all, a: string | undefined, b: string | undefined) => {
    const up = [...(a ?? b)!].map((c) => UP[c]);
    return up.every((c) => c !== undefined) ? up.join("") : all;
  });
}

export interface QuizState {
  /** The question that's open; as many as there are: the result. */
  at: number;
  /** The option picked for each question, null for none yet. */
  picks: Array<number | null>;
}
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const whole = (v: unknown, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : 0);

/** What was saved, cut to the questions there are. `sizes`: how many options each has. */
export function readQuiz(saved: Json | undefined, sizes: number[]): QuizState {
  const s = rec(saved);
  const picks = sizes.map((n, i) => { const p = list(s.picks)[i]; return typeof p === "number" && Number.isInteger(p) && p >= 0 && p < n ? p : null; });
  return { at: whole(s.at, sizes.length), picks };
}

export interface CardState {
  /** The cards still to go, the open one first. */
  queue: number[];
  known: number[];
  /** Cards that were put back at least once. */
  again: number[];
}
export function readCards(saved: Json | undefined, n: number): CardState {
  const s = rec(saved);
  const ids = (v: unknown) => [...new Set(list(v))].filter((x): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0 && x < n);
  const known = ids(s.known);
  const queue = ids(s.queue).filter((i) => !known.includes(i));
  // Cards it doesn't know about (none saved yet, or more have arrived) come last.
  for (let i = 0; i < n; i++) if (!known.includes(i) && !queue.includes(i)) queue.push(i);
  return { queue, known, again: ids(s.again) };
}
export function nextCard(s: CardState, knew: boolean): CardState {
  const [open, ...rest] = s.queue;
  if (open === undefined) return s;
  return knew ? { queue: rest, known: [...s.known, open], again: s.again } : { queue: [...rest, open], known: s.known, again: s.again.includes(open) ? s.again : [...s.again, open] };
}
