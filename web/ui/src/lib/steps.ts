// Helpers for tool steps in answers (no React here, so they can be tested with bun test).

import type { Step } from "./api";

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Split the answer text at the steps' positions: [text, steps, text, steps, …, text]. */
export function segments(text: string, steps: Step[]): Array<{ kind: "text"; text: string } | { kind: "steps"; steps: Step[] }> {
  const out: Array<{ kind: "text"; text: string } | { kind: "steps"; steps: Step[] }> = [];
  let pos = 0;
  for (const s of steps) {
    const at = Math.max(pos, Math.min(s.at, text.length));
    if (at > pos) out.push({ kind: "text", text: text.slice(pos, at) });
    pos = at;
    const last = out[out.length - 1];
    if (last && last.kind === "steps") last.steps.push(s);
    else out.push({ kind: "steps", steps: [s] });
  }
  out.push({ kind: "text", text: text.slice(pos) });
  return out;
}
