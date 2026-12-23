// Exact text replacement with a fuzzy fallback. Adapted from pi's edit tool (packages/coding-agent,
// dist/core/tools/edit-diff.js and edit.js of @earendil-works/pi-coding-agent 1.10.0, MIT; see ../../NOTICE):
// the pure text functions, typed; its reading and writing of files and its diffs were left out.

import { normalized } from "./unicode.ts";

export interface Edit { oldText: string; newText: string }
interface Replacement { matchIndex: number; matchLength: number; newText: string }

export const splitBom = (s: string) => (s.startsWith("\uFEFF") ? { bom: "\uFEFF", text: s.slice(1) } : { bom: "", text: s });
export const normalizeToLF = (s: string) => s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

/**
 * Apply replacements matched in `normalizeToLF(original)` to `original` itself. Text outside the replaced ranges
 * keeps its line endings; line breaks in the new text get the ending of the line where the range starts.
 */
export function applyReplacementsToOriginal(original: string, replacements: readonly Replacement[]): string {
  // Only CRLF changes length when normalizing: the LF of the n-th CRLF (at original offset p) is at p - n in the
  // normalized text. Adding the number of CRLFs before a normalized offset gives the original offset.
  let crlfBefore = 0;
  let nextCrlf = original.indexOf("\r\n");
  const toOriginal = (offset: number) => {
    while (nextCrlf !== -1 && nextCrlf - crlfBefore < offset) {
      crlfBefore++;
      nextCrlf = original.indexOf("\r\n", nextCrlf + 2);
    }
    return offset + crlfBefore;
  };
  const parts: string[] = [];
  let endsWithCr = false;
  const push = (part: string) => {
    if (part.length === 0) return;
    // A CR before a seam and an LF after it would merge into one line break.
    if (endsWithCr && part[0] === "\n") parts.push("\n");
    parts.push(part);
    endsWithCr = part[part.length - 1] === "\r";
  };
  let position = 0;
  for (const r of replacements) {
    const start = toOriginal(r.matchIndex);
    push(original.slice(position, start));
    const ending = lineEndingAt(original, start);
    push(ending === "\n" ? r.newText : r.newText.replaceAll("\n", ending));
    position = toOriginal(r.matchIndex + r.matchLength);
  }
  push(original.slice(position));
  return parts.join("");
}

function lineEndingAt(content: string, offset: number): string {
  let lf = content.indexOf("\n", offset);
  if (lf === -1) lf = content.lastIndexOf("\n", offset);
  if (lf === -1) return content.includes("\r") ? "\r" : "\n";
  return content[lf - 1] === "\r" ? "\r\n" : "\n";
}

/** Trailing spaces, smart quotes, dashes and special spaces don't count. */
export function normalizeForFuzzyMatch(text: string): string {
  return normalized(text, "NFKC")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

interface Span { start: number; end: number }
function lineSpans(content: string): Span[] {
  let offset = 0;
  return (content.match(/[^\n]*\n|[^\n]+/g) ?? []).map((line) => {
    const span = { start: offset, end: offset + line.length };
    offset = span.end;
    return span;
  });
}

function lineRange(lines: readonly Span[], r: Replacement): { startLine: number; endLine: number } {
  const end = r.matchIndex + r.matchLength;
  // The lines follow each other without gaps: the first that ends after the start.
  let [startLine, after] = [0, lines.length];
  while (startLine < after) {
    const mid = (startLine + after) >> 1;
    if (lines[mid]!.end > r.matchIndex) after = mid;
    else startLine = mid + 1;
  }
  if (startLine === lines.length) startLine = -1;
  let endLine = startLine;
  while (startLine !== -1 && endLine < lines.length && lines[endLine]!.end < end) endLine++;
  if (startLine === -1 || endLine >= lines.length) throw new Error("Replacement range is outside the base content.");
  return { startLine, endLine: endLine + 1 };
}

/** `replacements`: in their order, not overlapping. */
function applyReplacements(content: string, replacements: readonly Replacement[], offset = 0): string {
  const parts: string[] = [];
  let from = 0;
  for (const r of replacements) {
    const at = r.matchIndex - offset;
    parts.push(content.slice(from, at), r.newText);
    from = at + r.matchLength;
  }
  return [...parts, content.slice(from)].join("");
}

/**
 * Turn replacements matched against `base` (a normalized view) into replacements of `original`: each is widened to
 * the lines it touches, which are rewritten from the base; all other lines keep their original text.
 */
function widenToLines(original: string, base: string, replacements: readonly Replacement[]): Replacement[] {
  const originalLines = lineSpans(original);
  const baseLines = lineSpans(base);
  if (originalLines.length !== baseLines.length) throw new Error("Cannot preserve unchanged lines because the base content has a different line count.");
  const groups: Array<{ startLine: number; endLine: number; replacements: Replacement[] }> = [];
  for (const r of [...replacements].sort((a, b) => a.matchIndex - b.matchIndex)) {
    const range = lineRange(baseLines, r);
    const current = groups[groups.length - 1];
    if (current && range.startLine < current.endLine) {
      current.endLine = Math.max(current.endLine, range.endLine);
      current.replacements.push(r);
    } else groups.push({ ...range, replacements: [r] });
  }
  return groups.map((g) => {
    const from = baseLines[g.startLine]!.start;
    const start = originalLines[g.startLine]!.start;
    return {
      matchIndex: start,
      matchLength: originalLines[g.endLine - 1]!.end - start,
      newText: applyReplacements(base.slice(from, baseLines[g.endLine - 1]!.end), g.replacements, from),
    };
  });
}

/** The text the edits are looked for in. Its fuzzy form takes a while for a large file: made once, not for each edit. */
class Haystack {
  private made: string | null = null;
  constructor(readonly text: string) {}
  get fuzzy(): string {
    return (this.made ??= normalizeForFuzzyMatch(this.text));
  }
}

function find(content: Haystack, oldText: string): { index: number; length: number; fuzzy: boolean } | null {
  const exact = content.text.indexOf(oldText);
  if (exact !== -1) return { index: exact, length: oldText.length, fuzzy: false };
  const fuzzyOld = normalizeForFuzzyMatch(oldText);
  const index = content.fuzzy.indexOf(fuzzyOld);
  return index === -1 ? null : { index, length: fuzzyOld.length, fuzzy: true };
}

/** How often it's there, more than once only when the count is needed for the message. */
function occurrences(content: Haystack, oldText: string): number {
  const old = normalizeForFuzzyMatch(oldText);
  const first = content.fuzzy.indexOf(old);
  return first === -1 || content.fuzzy.indexOf(old, first + (old.length || 1)) === -1 ? 1 : content.fuzzy.split(old).length - 1;
}

/** Each one is looked for in the whole file. */
export const MAX_EDITS = 300;

/**
 * Apply replacements to a file's text. All are matched against the same original; each must be found exactly once
 * and none may overlap. If one needs fuzzy matching, all are matched in normalized text and laid over the original
 * line by line.
 */
export function applyEdits(raw: string, edits: readonly Edit[], path: string): string {
  const { bom, text } = splitBom(raw);
  const content = normalizeToLF(text);
  const list = edits.map((e) => ({ oldText: normalizeToLF(e.oldText), newText: normalizeToLF(e.newText) }));
  const one = list.length === 1;
  if (list.length > MAX_EDITS) throw new Error(`Too many edits at once for ${path}: at most ${MAX_EDITS}. Make the rest in another call, or write the whole file.`);
  list.forEach((e, i) => {
    if (e.oldText.length === 0) throw new Error(one ? `oldText must not be empty in ${path}.` : `edits[${i}].oldText must not be empty in ${path}.`);
  });
  const whole = new Haystack(content);
  const fuzzy = list.some((e) => find(whole, e.oldText)?.fuzzy);
  const base = fuzzy ? whole.fuzzy : content;
  const hay = fuzzy ? new Haystack(base) : whole;
  const matched = list.map((e, i) => {
    const m = find(hay, e.oldText);
    if (!m) {
      throw new Error(one
        ? `Could not find the exact text in ${path}. The old text must match exactly including all whitespace and newlines.`
        : `Could not find edits[${i}] in ${path}. The oldText must match exactly including all whitespace and newlines.`);
    }
    const n = occurrences(hay, e.oldText);
    if (n > 1) {
      throw new Error(one
        ? `Found ${n} occurrences of the text in ${path}. The text must be unique. Please provide more context to make it unique.`
        : `Found ${n} occurrences of edits[${i}] in ${path}. Each oldText must be unique. Please provide more context to make it unique.`);
    }
    return { i, matchIndex: m.index, matchLength: m.length, newText: e.newText };
  });
  matched.sort((a, b) => a.matchIndex - b.matchIndex);
  for (let k = 1; k < matched.length; k++) {
    const [a, b] = [matched[k - 1]!, matched[k]!];
    if (a.matchIndex + a.matchLength > b.matchIndex) throw new Error(`edits[${a.i}] and edits[${b.i}] overlap in ${path}. Merge them into one edit or target disjoint regions.`);
  }
  const replacements = fuzzy ? widenToLines(content, base, matched) : matched;
  const next = applyReplacements(content, replacements);
  if (next === content) {
    throw new Error(one
      ? `No changes made to ${path}. The replacement produced identical content. This might indicate an issue with special characters or the text not existing as expected.`
      : `No changes made to ${path}. The replacements produced identical content.`);
  }
  return bom + (text === content ? next : applyReplacementsToOriginal(text, replacements));
}

const isEdit = (v: unknown): v is Edit => {
  const e = v as Edit | null;
  return !!e && typeof e === "object" && !Array.isArray(v) && typeof e.oldText === "string" && typeof e.newText === "string";
};

/**
 * What models send instead of a list of edits: the list as a JSON string, a single edit, or oldText and newText at
 * the top. The arguments are kept as they came in the chat's history, so this makes a copy.
 */
export function prepareEditArguments(input: unknown): unknown {
  if (!input || typeof input !== "object") return input;
  const args = { ...(input as Record<string, unknown>) };
  if (typeof args.edits === "string") {
    try {
      const parsed: unknown = JSON.parse(args.edits);
      if (Array.isArray(parsed)) args.edits = parsed;
      else if (isEdit(parsed)) args.edits = [parsed];
    } catch {
      // the schema check says what's wrong
    }
  } else if (isEdit(args.edits)) args.edits = [args.edits];
  if (typeof args.oldText !== "string" || typeof args.newText !== "string") return args;
  const { oldText, newText, ...rest } = args;
  return { ...rest, edits: [...(Array.isArray(rest.edits) ? rest.edits : []), { oldText, newText }] };
}
