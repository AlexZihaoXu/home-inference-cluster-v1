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

/** The steps with more of one's code or output (the server's "live" event): `d` takes the place of everything after `from`. */
export function grown(steps: Step[], e: Record<string, unknown>): Step[] {
  const part = e.part;
  if (part !== "code" && part !== "output") return steps;
  return steps.map((s) => (s.id === e.id && s.status === "running" ? { ...s, live: { ...s.live, [part]: (s.live?.[part] ?? "").slice(0, Number(e.from) || 0) + String(e.d ?? "") } } : s));
}
