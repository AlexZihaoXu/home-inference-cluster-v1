// safeCut (lib/smooth) for a long text that is still arriving. It runs on every frame, so it can't look at the whole text
// each time: this one remembers where the text's parts begin (lib/split) and looks only at the one that is being shown,
// up to the end. safe-cut.test.ts checks that both cut at the same places.

import { AnswerReader } from "@/widgets/parse";
import { markdownCut, widgetCut } from "./smooth";
import { type Part, Splitter } from "./split";

/** Inside a long code block, this much of it before the cut is looked at. */
const CODE_LOOK = 1000;
/** With a widget after the Markdown, this much of it: more letters on the line, as far as Markdown is concerned. */
const NEXT = 200;

export class SafeCut {
  private reader = new AnswerReader();
  private splitter = new Splitter();
  private from = 0;

  /** The visible length for a reveal position `n` in `whole`. */
  at(whole: string, n: number, final: boolean): number {
    const cut = Math.max(0, Math.min(Math.floor(n), whole.length));
    if (cut === 0) return 0;
    const segments = this.reader.read(whole, false, true);
    let k = segments.length - 1;
    while (k > 0 && segments[k]!.start >= cut) k--;
    // Between two pieces there may be empty lines that belong to none.
    let start = 0;
    let end = whole.length;
    for (let i = Math.max(0, k); i < segments.length; i++) {
      const s = segments[i]!;
      if (s.kind === "md") continue;
      if (cut <= s.start) {
        end = s.start;
        break;
      }
      if (cut < s.end || (cut === s.end && !s.done)) return widgetCut(whole, { start: s.start, end: s.end, app: s.kind !== "widget" }, cut, final);
      start = s.end;
    }
    if (k > 0 && start === 0) start = segments[k - 1]!.end;
    if (cut === start) return cut;
    if (start !== this.from) {
      this.splitter = new Splitter();
      this.from = start;
    }
    const text = whole.slice(start, end);
    const at = cut - start;
    const open = end < whole.length ? "x".repeat(Math.min(NEXT, whole.length - end)) : "";
    const { base, lead } = this.window(text, at);
    const r = markdownCut(lead + text.slice(base) + open, at - base + lead.length, final || open !== "");
    return start + base + r - lead.length;
  }

  /** Where to start looking for a cut at `at`, and what to put before it. */
  private window(text: string, at: number): { base: number; lead: string } {
    const groups = this.splitter.update(text, true);
    let part: Part | null = null;
    for (let g = groups.length - 1; g >= 0 && !part; g--) for (let i = groups[g]!.length - 1; i >= 0 && !part; i--) if (groups[g]![i]!.start < at) part = groups[g]![i]!;
    if (!part) return { base: 0, lead: "" };
    if (part.kind === "code") {
      const body = text.indexOf("\n", part.start) + 1;
      const from = text.lastIndexOf("\n", Math.max(0, at - CODE_LOOK)) + 1;
      // The fence's line, so what follows is seen as code.
      return body > 0 && from > body ? { base: from, lead: text.slice(part.start, body) } : { base: part.start, lead: "" };
    }
    let p = part.pieces.length - 1;
    while (p > 0 && part.pieces[p]!.start >= at) p--;
    // A table's row is one because of the lines above it.
    if (part.kind === "table" && p > 0) p--;
    return { base: part.pieces[p]!.start, lead: "" };
  }
}
