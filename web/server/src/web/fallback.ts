// The order of web_search's providers: the first one that answers wins (our own code).

import { SearchError, type SearchProvider, type SearchResult } from "./search.ts";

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
        if (e.kind === "rate_limited") this.skipUntil.set(p, now + (this.opt.skipMs ?? 5 * 60_000));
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
