// A keyless fallback for web_search: DuckDuckGo's plain HTML results page (html.duckduckgo.com/html/).
// It is not an official API: it reads the page a browser would get, so it can break when the page changes,
// and DuckDuckGo can answer with a bot check. We identify ourselves honestly (no browser User-Agent), space
// our requests out, and back off for a while after a bot check.
//
// The result parsing follows pi-web-access 0.49.0 (duckduckgo.ts: searchWithDuckDuckGo and decodeResultUrl),
// MIT License, Copyright (c) 2025 Nico Bailon; see web/server/NOTICE. Left out: its browser User-Agent, the
// cooldown state file shared through ~/.pi, domain filters and activity logging. Added: a timeout, a body cap,
// ad filtering by link target, and typed errors.

import { parseHTML } from "linkedom";
import { SearchError, type SearchProvider, type SearchResult } from "./search.ts";

export const DDG_URL = "https://html.duckduckgo.com/html/";
export const DDG_USER_AGENT = "inference-v1-web/0.1 (web_search tool; self-hosted chat assistant)";
const MAX_BODY = 1024 * 1024;
const SNIPPET_CHARS = 500;

/** Turns DuckDuckGo's redirect link ("//duckduckgo.com/l/?uddg=<target>&rut=…") into the target URL. */
export function decodeDdgUrl(href: string): string | null {
  try {
    const link = new URL(href, DDG_URL);
    const target = link.searchParams.get("uddg") ?? link.href;
    const url = new URL(target);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // Ads go through DuckDuckGo's own click tracker, not to a result.
    if (/(^|\.)duckduckgo\.com$/i.test(url.hostname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Parses the results page. Throws SearchError: "rate_limited" for a bot check, "failed" for a page we can't read. */
export function parseDdgHtml(html: string, status: number, max: number): SearchResult[] {
  const { document } = parseHTML(html);
  if (status === 202 || document.querySelector(".anomaly-modal__box, #challenge-form")) {
    throw new SearchError("rate_limited", "DuckDuckGo answered with a bot check");
  }
  const results: SearchResult[] = [];
  let parseable = 0;
  for (const box of document.querySelectorAll(".result")) {
    if (box.classList.contains("result--ad")) continue;
    const a = box.querySelector(".result__a");
    const title = (a?.textContent ?? "").replace(/\s+/g, " ").trim();
    const href = a?.getAttribute("href")?.trim() ?? "";
    const url = href ? decodeDdgUrl(href) : null;
    if (!title || !url) continue;
    parseable++;
    if (results.some((r) => r.url === url)) continue;
    const snippet = (box.querySelector(".result__snippet")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, SNIPPET_CHARS);
    results.push({ title: title.slice(0, 300), url, published: null, snippet });
    if (results.length >= max) break;
  }
  if (parseable === 0 && !document.querySelector(".no-results__message, .no-results")) {
    throw new SearchError("failed", "DuckDuckGo returned a page without readable results");
  }
  return results;
}

export class DuckDuckGoProvider implements SearchProvider {
  readonly name = "duckduckgo";
  private queue: Promise<unknown> = Promise.resolve();
  private lastStart = 0;
  private pausedUntil = 0;

  constructor(
    private readonly opt: {
      url?: string;
      timeoutMs?: number;
      /** Least time between two requests. */
      spacingMs?: number;
      /** Pause after a bot check. */
      cooldownMs?: number;
      fetch?: typeof fetch;
      now?: () => number;
    } = {},
  ) {}

  private now(): number {
    return (this.opt.now ?? Date.now)();
  }

  search(query: string, o: { signal?: AbortSignal; numResults: number }): Promise<SearchResult[]> {
    // One request at a time, spaced out.
    const run = this.queue.then(() => this.searchOne(query, o));
    this.queue = run.catch(() => {});
    return run;
  }

  private async searchOne(query: string, o: { signal?: AbortSignal; numResults: number }): Promise<SearchResult[]> {
    if (this.now() < this.pausedUntil) {
      throw new SearchError("rate_limited", "DuckDuckGo asked us to slow down; the fallback search is paused for a few minutes");
    }
    const wait = this.lastStart + (this.opt.spacingMs ?? 1500) - this.now();
    if (wait > 0) await Bun.sleep(wait);
    this.lastStart = this.now();

    const timeoutMs = this.opt.timeoutMs ?? 15_000;
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = o.signal ? AbortSignal.any([o.signal, deadline]) : deadline;
    const url = new URL(this.opt.url ?? DDG_URL);
    url.searchParams.set("q", query);
    let res: Response;
    let body: string;
    try {
      res = await (this.opt.fetch ?? fetch)(url.href, {
        headers: { Accept: "text/html", "User-Agent": DDG_USER_AGENT },
        redirect: "error",
        signal,
      });
      body = await readCapped(res, MAX_BODY);
    } catch (err) {
      if (deadline.aborted) throw new SearchError("timeout", `the fallback search timed out after ${Math.round(timeoutMs / 1000)} s`);
      if (o.signal?.aborted) throw new SearchError("failed", "cancelled");
      throw new SearchError("failed", `could not reach DuckDuckGo: ${(err as Error)?.message?.slice(0, 200) ?? String(err)}`);
    }
    if (res.status === 429) {
      this.pausedUntil = this.now() + (this.opt.cooldownMs ?? 10 * 60_000);
      throw new SearchError("rate_limited", "DuckDuckGo is rate-limiting us (HTTP 429)");
    }
    if (!res.ok) throw new SearchError("failed", `DuckDuckGo answered HTTP ${res.status}`);
    try {
      return parseDdgHtml(body, res.status, o.numResults);
    } catch (err) {
      if (err instanceof SearchError && err.kind === "rate_limited") this.pausedUntil = this.now() + (this.opt.cooldownMs ?? 10 * 60_000);
      throw err;
    }
  }
}

/** Tries providers in order. A provider that answered "rate_limited" is skipped for `skipMs`, so a refused
 * primary doesn't add its round trip to every search. Returns the first provider's results (even when empty,
 * which is a real answer). Throws the last error when all fail ("rate_limited" only if every one was). */
export class FallbackSearchProvider implements SearchProvider {
  readonly name: string;
  private skipUntil = new Map<SearchProvider, number>();

  constructor(
    private readonly providers: SearchProvider[],
    private readonly opt: { skipMs?: number; now?: () => number; onFallback?: (from: string, to: string, why: string) => void } = {},
  ) {
    this.name = providers.map((p) => p.name).join("+");
  }

  /** Which provider answered the last search (for tests and logs). */
  lastUsed: string | null = null;

  async search(query: string, o: { signal?: AbortSignal; numResults: number }): Promise<SearchResult[]> {
    const now = (this.opt.now ?? Date.now)();
    let last: SearchError | null = null;
    let allLimited = true;
    const live = this.providers.filter((p) => (this.skipUntil.get(p) ?? 0) <= now);
    const order = live.length > 0 ? live : this.providers;
    for (let i = 0; i < order.length; i++) {
      const p = order[i]!;
      try {
        const r = await p.search(query, o);
        this.lastUsed = p.name;
        return r;
      } catch (err) {
        if (o.signal?.aborted) throw err;
        const e = err instanceof SearchError ? err : new SearchError("failed", (err as Error)?.message ?? String(err));
        if (e.kind === "rate_limited") this.skipUntil.set(p, now + (this.opt.skipMs ?? 15 * 60_000));
        else allLimited = false;
        last = e;
        const next = order[i + 1];
        if (next) this.opt.onFallback?.(p.name, next.name, e.message);
      }
    }
    if (!last) throw new SearchError("failed", "no search provider");
    throw allLimited ? last : last.kind === "rate_limited" ? new SearchError("failed", last.message) : last;
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let out = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    out += dec.decode(value, { stream: true });
    if (size > max) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return out + dec.decode();
}
