// The words of the Code page. No React here, so it can be tested with bun test.

import type { Row } from "./types";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const startOfDay = (ts: number) => {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const dayOf = (ts: number, now: number) => {
  const d = new Date(ts);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
};

/** "4 min", "3 h"; null from a day on. */
function short(ms: number): string | null {
  if (ms < HOUR) return `${Math.max(1, Math.floor(ms / MIN))} min`;
  return ms < DAY ? `${Math.floor(ms / HOUR)} h` : null;
}
const daysBetween = (ts: number, now: number) => Math.round((startOfDay(now) - startOfDay(ts)) / DAY);

/** "just now", "8 min ago", "yesterday", "on Dec 19". */
export function ago(ts: number, now = Date.now()): string {
  const ms = now - ts;
  if (ms < MIN) return "just now";
  const near = short(ms);
  if (near) return `${near} ago`;
  return daysBetween(ts, now) === 1 ? "yesterday" : `on ${dayOf(ts, now)}`;
}

/** How long it has been offline: "Offline for 4 min", "Offline since yesterday". */
export function offline(ts: number, now = Date.now()): string {
  const ms = now - ts;
  if (ms < MIN) return "Offline";
  const near = short(ms);
  if (near) return `Offline for ${near}`;
  return `Offline since ${daysBetween(ts, now) === 1 ? "yesterday" : dayOf(ts, now)}`;
}

/** What a mark beside the words says too. */
export type Tone = "working" | "turn" | "done" | "stopped" | "failed" | "off";
export function stateOf(s: Pick<Row, "state" | "since" | "ended"> & { live?: boolean; seenAt?: number }, now = Date.now()): { tone: Tone; words: string } {
  if (s.live === false) return { tone: "off", words: offline(s.seenAt ?? now, now) };
  if (s.state === "working") return { tone: "working", words: "Working" };
  if (s.state === "question") return { tone: "turn", words: "Your turn" };
  const when = s.since ? ` ${ago(s.since, now)}` : "";
  if (s.ended === "error") return { tone: "failed", words: `Failed${when}` };
  if (s.ended === "stopped") return { tone: "stopped", words: `Stopped${when}` };
  if (s.ended === "done") return { tone: "done", words: `Finished${when}` };
  return { tone: "turn", words: "Your turn" };
}

/** Tokens: "840", "3.4k", "34k", "1.2M". */
export function size(n: number): string {
  const one = (x: number, unit: string) => `${x < 9.95 ? x.toFixed(1).replace(/\.0$/, "") : Math.round(x)}${unit}`;
  return n < 1000 ? String(Math.round(n)) : n < 999_500 ? one(n / 1000, "k") : one(n / 1_000_000, "M");
}

/** "45 s", "2 min 5 s". */
export const wait = (s: number) => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`);

/** A path in the part that may be cut and the name that may not. */
export function pathParts(path: string): { dir: string; name: string } {
  const clean = path.replace(/[/\\]+$/, "") || path;
  const at = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return at <= 0 ? { dir: "", name: path } : { dir: path.slice(0, at), name: path.slice(at) };
}

// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)?|[P^_][^\x1b]*(?:\x1b\\)?|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])/g;
/** A terminal's output as text: without colours, and with only the last state of a line that was written over. */
export function plain(out: string): string {
  let s = out.replace(/\r\n/g, "\n");
  if (s.includes("\x1b")) s = s.replace(ESCAPES, "");
  if (s.includes("\r")) s = s.replace(/[^\n]*\r(?=[^\n])/g, "").replace(/\r/g, "");
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").replace(/[ \t]*\n+$/, "");
}

/** The code as pi shows it, in pairs: "K7 42 QM". */
export const CODE_LENGTH = 6;
export const codeOf = (typed: string) => typed.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, CODE_LENGTH);
export const inPairs = (code: string) => code.replace(/(..)(?=.)/g, "$1 ");
