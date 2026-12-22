import { describe, expect, test } from "bun:test";
import { decodeDdgUrl, DuckDuckGoProvider, FallbackSearchProvider, parseDdgHtml } from "../src/web/ddg.ts";
import { SearchError, type SearchProvider, type SearchResult } from "../src/web/search.ts";

const PAGE = `<html><body>
<div class="result results_links result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=x">Ad title</a></div>
<div class="result results_links"><h2><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Foven-sh%2Fbun%2Freleases&amp;rut=abc">Releases · oven-sh/bun</a></h2>
<a class="result__snippet">Bun   v1.4 is out.</a></div>
<div class="result"><a class="result__a" href="//duckduckgo.com/y.js?u3=tracked">Tracked ad without the ad class</a></div>
<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=javascript%3Aalert(1)">Bad scheme</a></div>
<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbun.sh%2F">Bun</a><a class="result__snippet">Fast runtime</a></div>
<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbun.sh%2F">Bun again</a></div>
</body></html>`;

const ok = (html: string, status = 200) => (async () => new Response(html, { status, headers: { "content-type": "text/html" } })) as unknown as typeof fetch;

describe("DuckDuckGo fallback", () => {
  test("link decoding: targets, ads and bad schemes", () => {
    expect(decodeDdgUrl("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&rut=x")).toBe("https://example.com/a?b=1");
    expect(decodeDdgUrl("https://duckduckgo.com/y.js?ad_domain=x")).toBeNull();
    expect(decodeDdgUrl("//duckduckgo.com/l/?uddg=javascript%3Aalert(1)")).toBeNull();
    expect(decodeDdgUrl("//duckduckgo.com/l/?uddg=file%3A%2F%2F%2Fetc%2Fpasswd")).toBeNull();
  });

  test("parsing: skips ads, bad links and duplicates; caps results", () => {
    const r = parseDdgHtml(PAGE, 200, 5);
    expect(r.map((x) => x.url)).toEqual(["https://github.com/oven-sh/bun/releases", "https://bun.sh/"]);
    expect(r[0]).toEqual({ title: "Releases · oven-sh/bun", url: "https://github.com/oven-sh/bun/releases", published: null, snippet: "Bun v1.4 is out." });
    expect(parseDdgHtml(PAGE, 200, 1)).toHaveLength(1);
  });

  test("parsing: bot check, no results, unreadable page", () => {
    expect(() => parseDdgHtml("<div class='anomaly-modal__box'></div>", 200, 5)).toThrow(SearchError);
    expect(() => parseDdgHtml("<p>x</p>", 202, 5)).toThrow(/bot check/);
    expect(parseDdgHtml("<div class='no-results'>No results.</div>", 200, 5)).toEqual([]);
    expect(() => parseDdgHtml("<html>changed layout</html>", 200, 5)).toThrow(/readable/);
  });

  test("provider: honest User-Agent, query in the URL, no redirects", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const p = new DuckDuckGoProvider({
      spacingMs: 0,
      fetch: (async (url: string, init: RequestInit) => {
        seen = { url, init };
        return new Response(PAGE);
      }) as unknown as typeof fetch,
    });
    const r = await p.search("bun latest release", { numResults: 5 });
    expect(r).toHaveLength(2);
    expect(seen!.url).toBe("https://html.duckduckgo.com/html/?q=bun+latest+release");
    const h = new Headers(seen!.init.headers);
    expect(h.get("user-agent")).toContain("inference-v1-web");
    expect(h.get("user-agent")).not.toContain("Mozilla");
    expect(seen!.init.redirect).toBe("error");
  });

  test("provider: a bot check pauses it; HTTP errors fail", async () => {
    let t = 1_000_000;
    let calls = 0;
    const p = new DuckDuckGoProvider({
      spacingMs: 0,
      cooldownMs: 60_000,
      now: () => t,
      fetch: (async () => {
        calls++;
        return new Response("<div id='challenge-form'></div>", { status: 202 });
      }) as unknown as typeof fetch,
    });
    await expect(p.search("q", { numResults: 5 })).rejects.toMatchObject({ kind: "rate_limited" });
    await expect(p.search("q", { numResults: 5 })).rejects.toMatchObject({ kind: "rate_limited" });
    expect(calls).toBe(1);
    t += 61_000;
    await expect(p.search("q", { numResults: 5 })).rejects.toMatchObject({ kind: "rate_limited" });
    expect(calls).toBe(2);
    const broken = new DuckDuckGoProvider({ spacingMs: 0, fetch: ok("oops", 500) });
    await expect(broken.search("q", { numResults: 5 })).rejects.toMatchObject({ kind: "failed" });
  });

  test("provider: requests are spaced out", async () => {
    const p = new DuckDuckGoProvider({ spacingMs: 150, fetch: ok(PAGE) });
    const t0 = Date.now();
    await Promise.all([p.search("a", { numResults: 5 }), p.search("b", { numResults: 5 })]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140);
  });
});

class Fake implements SearchProvider {
  calls = 0;
  constructor(readonly name: string, private readonly answer: () => SearchResult[]) {}
  async search(): Promise<SearchResult[]> {
    this.calls++;
    return this.answer();
  }
}
const one: SearchResult[] = [{ title: "t", url: "https://e.com/", published: null, snippet: "" }];

describe("fallback chain", () => {
  test("uses the first provider that answers; empty is an answer", async () => {
    const a = new Fake("a", () => []);
    const b = new Fake("b", () => one);
    const f = new FallbackSearchProvider([a, b]);
    expect(await f.search("q", { numResults: 5 })).toEqual([]);
    expect(b.calls).toBe(0);
    expect(f.lastUsed).toBe("a");
  });

  test("falls back on rate limit and skips the limited provider for a while", async () => {
    let t = 0;
    const why: string[] = [];
    const a = new Fake("exa", () => { throw new SearchError("rate_limited", "limited"); });
    const b = new Fake("duckduckgo", () => one);
    const f = new FallbackSearchProvider([a, b], { skipMs: 1000, now: () => t, onFallback: (x, y) => why.push(`${x}->${y}`) });
    expect(await f.search("q", { numResults: 5 })).toEqual(one);
    expect(f.lastUsed).toBe("duckduckgo");
    expect(why).toEqual(["exa->duckduckgo"]);
    await f.search("q", { numResults: 5 });
    expect(a.calls).toBe(1);
    t = 1001;
    await f.search("q", { numResults: 5 });
    expect(a.calls).toBe(2);
  });

  test("falls back on other errors too; reports rate_limited only when all were limited", async () => {
    const failing = new Fake("a", () => { throw new SearchError("failed", "down"); });
    const limited = new Fake("b", () => { throw new SearchError("rate_limited", "busy"); });
    await expect(new FallbackSearchProvider([failing, limited]).search("q", { numResults: 5 })).rejects.toMatchObject({ kind: "failed" });
    const l1 = new Fake("a", () => { throw new SearchError("rate_limited", "x"); });
    const l2 = new Fake("b", () => { throw new SearchError("rate_limited", "y"); });
    await expect(new FallbackSearchProvider([l1, l2]).search("q", { numResults: 5 })).rejects.toMatchObject({ kind: "rate_limited" });
  });
});
