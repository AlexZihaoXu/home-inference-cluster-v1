// Source numbers ("S3"). Every search result and opened page gets one, unique within the chat path, and the model
// cites by it: "[S3]". So a citation is something the model marks on purpose, a normal Markdown link stays a normal
// link, and no URL has to be written out (or invented). The same page keeps its number when it turns up again.

import type { StoredSteps, UiSource } from "../steps.ts";
import { linkKey } from "./links.ts";

/** A page's identity for numbering: without tracking parameters, which differ between searches. */
const TRACKING = /^(utm_\w+|source|ref|ref_src|fbclid|gclid|email_hash|_rsc|searchResultPosition|check)$/i;
export function sourceKey(url: string): string | null {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
    return linkKey(u.href);
  } catch {
    return null;
  }
}

export class SourceIds {
  private readonly ids = new Map<string, string>();
  private last = 0;

  /** Take over the numbers given in earlier replies of the chat. */
  addSteps(s: StoredSteps | null) {
    for (const r of s?.turns.flatMap((t) => t.results) ?? []) {
      if (r.view?.kind === "search") for (const x of r.view.results) this.keep(x.url, x.id);
      if (r.view?.kind === "page") {
        this.keep(r.view.url, r.view.id);
        if (r.view.finalUrl) this.keep(r.view.finalUrl, r.view.id);
      }
    }
  }

  private keep(url: string, id: string | undefined) {
    const n = /^S(\d{1,6})$/.exec(id ?? "")?.[1];
    if (!n) return;
    this.last = Math.max(this.last, Number(n));
    const k = sourceKey(url);
    if (k && !this.ids.has(k)) this.ids.set(k, id!);
  }

  /** The number of a page; `also`: another address of the same page (after a redirect). */
  idFor(url: string, also?: string): string {
    const keys = [url, also].map((u) => (u ? sourceKey(u) : null)).filter((k): k is string => k !== null);
    const id = keys.map((k) => this.ids.get(k)).find((x) => x !== undefined) ?? `S${++this.last}`;
    for (const k of keys) if (!this.ids.has(k)) this.ids.set(k, id);
    return id;
  }
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The text without its code blocks (a fence, up to a line that starts with the same one, or to the end). */
function withoutBlocks(text: string): string {
  const out: string[] = [];
  let fence = "";
  const lines = text.split("\n");
  for (const [i, line] of lines.entries()) {
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (!mark?.startsWith(fence)) continue;
      out.push(line.slice(line.indexOf(mark) + mark.length));
      fence = "";
    } else if (mark && i < lines.length - 1) fence = mark;
    else out.push(line);
  }
  return out.join("\n");
}

/** The text without inline code: from some backticks to the next ones of the same number. Looks at each run once, where a
 * regex would search the rest of the text again for each run that has no partner. */
function withoutInlineCode(text: string): string {
  const runs = [...text.matchAll(/`+/g)].map((m) => ({ at: m.index, end: m.index + m[0].length, partner: -1 }));
  const later = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i]!;
    r.partner = later.get(r.end - r.at) ?? -1;
    later.set(r.end - r.at, i);
  }
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < runs.length; i++) {
    const { at, partner } = runs[i]!;
    if (partner === -1) continue;
    out.push(text.slice(from, at));
    from = runs[partner]!.end;
    i = partner;
  }
  out.push(text.slice(from));
  return out.join(" ");
}

/** The source numbers cited in an answer ("[S2]", "[S2, S5]"), in order, without code blocks and inline code. */
export function citedIds(text: string): string[] {
  const out = new Set<string>();
  for (const m of withoutInlineCode(withoutBlocks(text)).matchAll(/\[(S\d{1,6}(?:\s*[,;]\s*S\d{1,6})*)\](?!\()/g)) for (const id of m[1]!.split(/\s*[,;]\s*/)) out.add(id);
  return [...out];
}

/** Everything with a number in a reply's results, by number: also for later replies that cite it again. */
export function numberedSources(s: StoredSteps | null): Map<string, UiSource> {
  const out = new Map<string, UiSource>();
  const put = (id: string | undefined, x: UiSource) => {
    if (!id) return;
    const old = out.get(id);
    out.set(id, { ...x, ...(old ? { published: old.published ?? x.published, snippet: old.snippet ?? x.snippet } : {}), id });
  };
  for (const r of s?.turns.flatMap((t) => t.results) ?? []) {
    if (!r.view || r.isError) continue;
    if (r.view.kind === "search") for (const x of r.view.results) put(x.id, { title: x.title, url: x.url, ...(x.published ? { published: x.published } : {}), ...(x.snippet ? { snippet: x.snippet } : {}) });
    else if (r.view.kind === "page") put(r.view.id, { title: r.view.title || r.view.finalUrl || r.view.url, url: r.view.finalUrl ?? r.view.url });
  }
  for (const [id, x] of out) out.set(id, JSON.parse(JSON.stringify(x)) as UiSource); // drops undefined fields
  return out;
}
