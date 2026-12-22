// Citations in answers (INF-1 r12). No React here, so it can be tested with bun test.
//
// The model cites with its own marker, by source number: "[S3]", or several: "[S3, S5]", "[S3;S5]", "[S3][S5]".
// The server numbers every search result and opened page ("S1", "S2", …, unique within the chat path; its
// reference parser is citedIds in web/server/src/web/source-ids.ts, and this one agrees on what counts:
// not before "(", not in code).
// - citeMarkers (a rehype step, after sanitize and harden) turns each run of markers that stand together into
//   an empty <source-group data-ids="S3,S5">, which SourceChip's SourceGroup shows as one chip ("OpenAI +1").
//   Never inside code, math or a link ("[S3](…)" stays a link). Unknown ids are dropped when it renders.
// - A normal Markdown link is never replaced: it keeps its words and looks like a link, also when it points
//   at a source. The one exception is an older reply (its sources have no ids): there a run of links whose
//   text is only the site's own name or host ("[NPR](…)", "[openai.com](…)") still becomes one chip
//   (<source-group data-links>, decided when it renders, since only then the sources are known).
// - fenceMarkers: a marker written right after a closing fence ("```[S7]") moves to its own line; otherwise
//   that line isn't a closing fence and the code block would swallow the rest of the answer.
// - markersToLinks: the markers as Markdown links ("([OpenAI](https://…))"), for copying a message.
// - markerHold: for smooth streaming, where a run of markers that's still arriving starts.

import type { Source } from "./api";
import { hostOf, NAMES_TABLE, registrable, siteName } from "./sites";

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };

// ---------------------------------------------------------------------------------------------------
// Markers

const ID = String.raw`S\d{1,6}`;
/** One marker: "[S3]", "[S3, S5]", "[S3;S5]"; not "[S3](…)", which is a link. */
const MARKER_SRC = String.raw`\[${ID}(?:\s*[,;]\s*${ID})*\](?!\()`;
/** Markers that stand together: "[S3][S5]", "[S3], [S5]". */
const RUN_SRC = String.raw`${MARKER_SRC}(?:[ \t]*[,;]?[ \t]*${MARKER_SRC})*`;
const RUN = new RegExp(RUN_SRC, "g");
/** A run in parentheses: "([S3])". */
const RUN_IN_PARENS = new RegExp(String.raw`\([ \t]*(${RUN_SRC})[ \t]*\)`, "g");
const IDS = new RegExp(ID, "g");

export interface MarkerRun {
  start: number;
  end: number;
  ids: string[];
}

/** The runs of markers in a text, in order (parentheses right around a run belong to it). */
export function findMarkers(text: string): MarkerRun[] {
  if (!text.includes("[S")) return [];
  const runs: MarkerRun[] = [];
  for (const m of text.matchAll(RUN_IN_PARENS)) {
    runs.push({ start: m.index, end: m.index + m[0].length, ids: [...new Set(m[1]!.match(IDS) ?? [])] });
  }
  for (const m of text.matchAll(RUN)) {
    if (runs.some((r) => m.index >= r.start && m.index < r.end)) continue;
    runs.push({ start: m.index, end: m.index + m[0].length, ids: [...new Set(m[0].match(IDS) ?? [])] });
  }
  return runs.sort((a, b) => a.start - b.start);
}

const SKIP_TAGS = new Set(["a", "code", "pre", "kbd", "samp", "math", "svg", "script", "style", "textarea", "source-group"]);
const classOf = (n: HastNode): string[] => {
  const c = n.properties?.className;
  return Array.isArray(c) ? (c as string[]) : typeof c === "string" ? c.split(" ") : [];
};
/** Formulas, rendered (KaTeX) or not yet (the parser's math nodes). */
const isMath = (n: HastNode) => classOf(n).some((c) => c === "katex" || c === "katex-display" || c.startsWith("math"));

/** The rehype step: markers in text → <source-group data-ids>; older replies' site-name links → <source-group data-links>. */
export function citeMarkers() {
  const walk = (parent: HastNode) => {
    const kids = parent.children;
    if (!kids) return;
    // Neighbouring text nodes as one, so a marker split over two isn't missed.
    const merged: HastNode[] = [];
    for (const k of kids) {
      const last = merged[merged.length - 1];
      if (k.type === "text" && last?.type === "text") merged[merged.length - 1] = { type: "text", value: (last.value ?? "") + (k.value ?? "") };
      else merged.push(k);
    }
    const out: HastNode[] = [];
    for (const n of merged) {
      if (n.type === "text") {
        out.push(...splitMarkers(n.value ?? "", out.length === 0 || /\n\s*$/.test(textOf(out[out.length - 1]!)) || out[out.length - 1]!.tagName === "br"));
        continue;
      }
      if (n.type === "element" && !SKIP_TAGS.has(n.tagName ?? "") && !isMath(n)) walk(n);
      out.push(n);
    }
    parent.children = groupSiteLinks(out);
  };
  return (tree: HastNode) => walk(tree);
}

function splitMarkers(text: string, atLineStart: boolean): HastNode[] {
  const runs = findMarkers(text);
  if (runs.length === 0) return [{ type: "text", value: text }];
  const out: HastNode[] = [];
  let at = 0;
  for (const r of runs) {
    // The chip keeps its own gap: no space before it ("streams [S3]." → "streams" + chip + ".").
    const raw = text.slice(at, r.start);
    const before = raw.replace(/[ \t]+$/, "");
    if (before) out.push({ type: "text", value: before });
    const start = (at === 0 && atLineStart && before === "") || /\n$/.test(before);
    out.push({ type: "element", tagName: "source-group", properties: { dataIds: r.ids.join(","), ...(start ? { dataStart: "" } : {}) }, children: [] });
    at = r.end;
  }
  if (at < text.length) out.push({ type: "text", value: text.slice(at) });
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Older replies: links whose text is only the site's name

const squash = (s: string) => s.toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, "");

/** The link's text is just the site's own name or host: "NPR", "The Verge", "openai.com", "en.wikipedia.org". */
export function isSiteLabel(text: string, href: string): boolean {
  const host = hostOf(href);
  const t = squash(text.trim());
  if (!host || t.length < 2 || text.length > 40) return false;
  const bare = host.replace(/^www\./, "");
  const reg = registrable(host);
  const names = [NAMES_TABLE[host], NAMES_TABLE[bare], NAMES_TABLE[reg], siteName(href), bare, reg, reg.split(".")[0]];
  return names.some((n) => !!n && squash(n) === t);
}

const SEP = /^\s*(,|·|•|\||;|and|&)?\s*$/i;
const textOf = (n: HastNode): string => (n.type === "text" ? (n.value ?? "") : (n.children ?? []).map(textOf).join(""));
const hrefOf = (n: HastNode) => String(n.properties?.href ?? "");
const isLink = (n: HastNode | undefined): boolean => !!n && n.type === "element" && n.tagName === "a";
const siteLink = (n: HastNode | undefined): boolean => isLink(n) && isSiteLabel(textOf(n!), hrefOf(n!));

/** Runs of site-name links (maybe in parentheses) → <source-group data-links> holding them as written. */
function groupSiteLinks(kids: HastNode[]): HastNode[] {
  if (!kids.some(siteLink)) return kids;
  const out = [...kids];
  for (let i = 0; i < out.length; i++) {
    if (!isLink(out[i])) continue;
    // The run of links standing together; it counts only if every one is a site-name link.
    let end = i;
    while (isLink(out[end + 2]) && out[end + 1]?.type === "text" && SEP.test(out[end + 1]!.value ?? "")) end += 2;
    let all = true;
    for (let k = i; k <= end; k += 2) all &&= siteLink(out[k]);
    if (!all) {
      i = end;
      continue;
    }
    const before = out[i - 1];
    const after = out[end + 1];
    const head: HastNode[] = [];
    const tail: HastNode[] = [];
    // "([NPR](…), [AP](…))": the parentheses go with the run.
    if (before?.type === "text" && /\(\s*$/.test(before.value ?? "") && after?.type === "text" && /^\s*\)/.test(after.value ?? "")) {
      const b = before.value!;
      const a = after.value!;
      const cut = b.lastIndexOf("(");
      const close = a.indexOf(")") + 1;
      head.push({ type: "text", value: b.slice(cut) });
      tail.push({ type: "text", value: a.slice(0, close) });
      out[i - 1] = { type: "text", value: b.slice(0, cut) };
      out[end + 1] = { type: "text", value: a.slice(close) };
    }
    const pre = out.slice(0, i).map(textOf).join("");
    out.splice(i, end - i + 1, {
      type: "element",
      tagName: "source-group",
      properties: { dataLinks: "", ...(pre.trim() === "" || /\n\s*$/.test(pre) ? { dataStart: "" } : {}) },
      children: [...head, ...out.slice(i, end + 1), ...tail],
    });
  }
  return out.filter((k) => !(k.type === "text" && k.value === ""));
}

/** The sources of a <source-group data-links> when it shows as a chip: every link is to a known source. */
export function linkGroupSources(children: HastNode[], find: (href: string) => Source | null): Source[] | null {
  const links = children.filter((c) => c.type === "element" && c.tagName === "a");
  if (links.length === 0) return null;
  const found = links.map((l) => find(hrefOf(l)));
  if (found.some((s) => !s)) return null;
  return uniq(found as Source[]);
}

/** The known sources of a run of markers, in order; unknown ids are left out. */
export function markerSources(ids: string[], byId: (id: string) => Source | null | undefined): Source[] {
  return uniq(ids.map((id) => byId(id) ?? null).filter((s): s is Source => !!s));
}

function uniq(list: Source[]): Source[] {
  const seen = new Set<string>();
  return list.filter((s) => (seen.has(s.url) ? false : (seen.add(s.url), true)));
}

// ---------------------------------------------------------------------------------------------------
// Fences, copying and streaming

/** Code (fenced blocks and `spans`) in a Markdown text: markers there are text. */
export function codeRanges(md: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const b of fenceBlocks(md)) ranges.push([b.start, b.end]);
  const span = /(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;
  for (const m of md.matchAll(span)) {
    if (!ranges.some(([a, b]) => m.index >= a && m.index < b)) ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Fenced code blocks, line by line. `markerAt`: a closing fence with markers after it on the same line
 * ("```[S7]"): where the markers start. That line closes the block here (the model meant it to).
 */
function fenceBlocks(md: string): Array<{ start: number; end: number; markerAt: number | null }> {
  const blocks: Array<{ start: number; end: number; markerAt: number | null }> = [];
  let open: { start: number; ch: string; n: number } | null = null;
  let pos = 0;
  for (const line of md.split("\n")) {
    const lineEnd = pos + line.length;
    if (!open) {
      const m = OPEN_FENCE.exec(line);
      if (m && !(m[1]![0] === "`" && line.slice(m[0].length).includes("`"))) open = { start: pos, ch: m[1]![0]!, n: m[1]!.length };
    } else {
      const close = new RegExp(String.raw`^ {0,3}([${open.ch}]{${open.n},})[ \t]*(${RUN_SRC})?[ \t]*$`).exec(line);
      if (close) {
        const markerAt = close[2] ? pos + line.indexOf(close[2]) : null;
        blocks.push({ start: open.start, end: markerAt ?? lineEnd, markerAt });
        open = null;
      }
    }
    pos = lineEnd + 1;
  }
  if (open) blocks.push({ start: open.start, end: md.length, markerAt: null });
  return blocks;
}

/** A marker right after a closing fence ("```[S7]") on its own line instead. `inserted`: positions of the added "\n" in the result. */
export function fenceMarkers(md: string): { text: string; inserted: number[] } {
  if (!md.includes("[S") || !(md.includes("```") || md.includes("~~~"))) return { text: md, inserted: [] };
  const at = fenceBlocks(md).flatMap((b) => (b.markerAt === null ? [] : [b.markerAt]));
  if (at.length === 0) return { text: md, inserted: [] };
  let text = "";
  let from = 0;
  const inserted: number[] = [];
  for (const p of at) {
    const head = md.slice(from, p).replace(/[ \t]+$/, "");
    text += head;
    inserted.push(text.length);
    text += "\n";
    from = p;
  }
  return { text: text + md.slice(from), inserted };
}

export const mdText = (s: string) => s.replace(/[\\[\]*_`]/g, (c) => `\\${c}`);
export const mdUrl = (u: string) => u.replace(/[()\s<>]/g, (c) => (c === "(" ? "%28" : c === ")" ? "%29" : encodeURIComponent(c)));

/** Markers as Markdown links, for copying: "… streams [S3, S5]." → "… streams ([OpenAI](…), [OpenAI](…))." Unknown ids go. */
export function markersToLinks(md: string, byId: (id: string) => Source | null | undefined): string {
  if (!md.includes("[S")) return md;
  const fixed = fenceMarkers(md).text;
  const runs = findMarkers(fixed);
  if (runs.length === 0) return md;
  const code = codeRanges(fixed);
  let out = "";
  let at = 0;
  for (const r of runs) {
    if (code.some(([a, b]) => r.start >= a && r.start < b)) continue;
    const links = markerSources(r.ids, byId).map((s) => `[${mdText(siteName(s.url, { title: s.title }))}](${mdUrl(s.url)})`);
    const before = fixed.slice(at, r.start).replace(/[ \t]+$/, "");
    const space = before && !before.endsWith("\n") ? " " : "";
    out += links.length ? `${before}${space}(${links.join(", ")})` : before;
    at = r.end;
  }
  return out + fixed.slice(at);
}

const HOLD = new RegExp(String.raw`\(?[ \t]*(?:${MARKER_SRC}[ \t]*[,;]?[ \t]*)*(?:\[(?:S\d{0,6}(?:\s*[,;]\s*(?:S\d{0,6})?)*)?\]?)?$`);

/**
 * Smooth streaming: if `text` (still arriving) ends in a run of markers or the start of one ("[S", "[S3, S",
 * or "[S3]" that a "[S5]" may still follow), where that run starts; else -1. The chip then shows once, whole.
 */
export function markerHold(text: string): number {
  const tail = text.slice(-200);
  const m = HOLD.exec(tail);
  if (!m || !m[0].includes("[")) return -1;
  const lead = m[0].length - m[0].trimStart().length;
  return text.length - tail.length + m.index + lead;
}
