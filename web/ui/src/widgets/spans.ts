// Where the widgets are in a growing answer, for the smooth reveal (lib/smooth.ts).

import { mayHaveWidgets, parseAnswer } from "./parse";

export interface Span {
  start: number;
  end: number;
  /** Shows nothing until it's complete. */
  app: boolean;
  /** Still being written. */
  open: boolean;
}

let last: { text: string; spans: Span[] } | null = null;

export function widgetSpans(text: string): Span[] {
  if (last?.text === text) return last.spans;
  const spans = mayHaveWidgets(text) ? parseAnswer(text, false).flatMap((s) => (s.kind === "md" ? [] : [{ start: s.start, end: s.end, app: s.kind !== "widget", open: !s.done }])) : [];
  last = { text, spans };
  return spans;
}

let masked: { text: string; out: string } | null = null;
/** The text with widgets as plain letters, the same length. */
export function maskWidgets(text: string, spans: Span[]): string {
  if (masked?.text === text) return masked.out;
  let out = "";
  let at = 0;
  for (const s of spans) {
    out += text.slice(at, s.start) + "x".repeat(s.end - s.start);
    at = s.end;
  }
  out += text.slice(at);
  masked = { text, out };
  return out;
}
