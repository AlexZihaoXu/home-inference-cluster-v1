// The picture search behind <photos>: Parallel's image_search, the same keyless service as web_search (web/search.ts).
// It gets the query and nothing else, and the order of what it finds is mostly kept.

import { callMcpTool, PARALLEL_MCP_URL, SearchError } from "../web/search.ts";
import { checkUrl } from "../web/safe-fetch.ts";

export interface FoundImage {
  /** The picture's address, only ever used by this server. */
  url: string;
  title: string;
  /** The page it's on. */
  page: string;
}

export interface ImageSearch {
  /** Throws SearchError. */
  search(query: string, signal?: AbortSignal): Promise<FoundImage[]>;
}

export class ParallelImageSearch implements ImageSearch {
  constructor(private readonly opt: { url?: string; timeoutMs?: number; fetch?: typeof fetch } = {}) {}
  async search(query: string, signal?: AbortSignal): Promise<FoundImage[]> {
    const text = await callMcpTool(
      "Parallel", this.opt.url ?? PARALLEL_MCP_URL,
      { name: "image_search", arguments: { objective: query, search_queries: [query], mode: "fast" } },
      { timeoutMs: 6000, ...this.opt, signal },
    );
    return text ? parseImages(text) : [];
  }
}

const clean = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\s]+/g, " ").trim();
const webUrl = (v: unknown): string | null => {
  if (typeof v !== "string" || v.length > 2000) return null;
  try {
    return checkUrl(v).href;
  } catch {
    return null;
  }
};

/** Parallel's JSON: {results: [{title, image_url, source_page_url, width, height}]}. Leaves out what has no title or no
 * usable address. */
export function parseImages(text: string): FoundImage[] {
  let list: unknown;
  try {
    list = (JSON.parse(text) as { results?: unknown } | null)?.results;
  } catch {
    // handled below
  }
  if (!Array.isArray(list)) throw new SearchError("failed", "Parallel sent pictures in an unknown format");
  const out: FoundImage[] = [];
  for (const r of (list as Array<Record<string, unknown> | null>).slice(0, 30)) {
    const [url, page] = [webUrl(r?.image_url), webUrl(r?.source_page_url)];
    const title = typeof r?.title === "string" ? clean(r.title.slice(0, 1000)).slice(0, 200) : "";
    if (url && page && title && !/\.svgz?$/i.test(new URL(url).pathname)) out.push({ url, page, title });
  }
  return out;
}

/** Sites whose pictures carry a watermark, are drawn or often made by AI, and sites of small ads and reposts: only when
 * there's nothing else. */
const LAST = /(^|\.)(alamy|shutterstock|istockphoto|gettyimages|dreamstime|depositphotos|123rf|vectorstock|bigstockphoto|agefotostock|vecteezy|freepik|magnific|pngtree|deviantart|artstation|carousell|karousell|ebay|ebayimg|etsy|etsystatic|aliexpress|alicdn|pinterest|pinimg|facebook|fbcdn|fbsbx|instagram|cdninstagram|tiktok|reddit|redd|quora)\.[a-z.]+$|^stock\.adobe\.com$|(^|\.)ftcdn\.net$/i;

/** Titles that say it: made by AI, so it may show the thing wrong, or a drawing to buy. */
const MADE = /\b(ai[- ]generated|generative ai|photo-?realistic|midjourney|stable diffusion|dall-?e|vectors?|clip ?art|colou?ring pages?)\b/i;

const words = (s: string) => (s.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !/^(and|the|for|with|from)$/.test(w));

/** The candidates in groups, the ones to try first at the front; a later group only counts when the ones before gave
 * nothing at all: fewer good pictures are better than a full row. Late are pictures from the sites and with the titles
 * above, and last those whose title says nothing of what was asked for. The same picture or title comes once, and a
 * second one from the same page after the other pages. `shown`: addresses of pictures to leave out. */
export function rankImages(query: string, found: FoundImage[], shown: ReadonlySet<string> = new Set()): FoundImage[][] {
  const want = new Set(words(query).map((w) => w.slice(0, 5)));
  const seen = new Set<string>();
  const groups: FoundImage[][] = [[], [], []];
  const again: FoundImage[] = [];
  for (const f of found) {
    const keys = [f.url.replace(/\?.*$/, ""), f.title.toLowerCase()];
    if (shown.has(f.url) || keys.some((k) => seen.has(k))) continue;
    for (const k of keys) seen.add(k);
    const fits = want.size === 0 || words(f.title).some((w) => want.has(w.slice(0, 5)));
    const late = (MADE.test(f.title) && !MADE.test(query)) || [f.url, f.page].some((u) => LAST.test(new URL(u).hostname));
    const group = groups[!fits ? 2 : late ? 1 : 0]!;
    if (group === groups[0] && group.some((g) => g.page === f.page)) again.push(f);
    else group.push(f);
  }
  groups[0]!.push(...again);
  return groups.filter((g) => g.length > 0);
}
