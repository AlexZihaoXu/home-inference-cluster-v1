// web_search's providers. Exa's MCP endpoint (keyless, or with an account key), called as plain JSON-RPC
// over HTTPS (no MCP SDK, no session); when it is rate-limited or fails, DuckDuckGo's HTML page (ddg.ts,
// FallbackSearchProvider). Other providers can be added behind the same SearchProvider interface.
//
// The request and the reply parsing follow pi-web-access 0.49.0 (exa.ts: callExaMcp and
// parseMcpResults), MIT License, Copyright (c) 2025 Nico Bailon; see web/server/NOTICE. Left out: the
// "x-exa-source: pi-web-access" header (we are not pi-web-access), API keys, config files and the
// other tools. Added: a timeout, caps on results and text, and typed errors for the model.

export interface SearchResult {
  title: string;
  url: string;
  /** As the provider gives it ("2026-12-01T…"), or null. */
  published: string | null;
  /** A short extract, whitespace collapsed. */
  snippet: string;
}

export interface SearchProvider {
  readonly name: string;
  /** Throws SearchError. */
  search(query: string, opts: { signal?: AbortSignal; numResults: number }): Promise<SearchResult[]>;
}

export class SearchError extends Error {
  constructor(
    readonly kind: "rate_limited" | "failed" | "timeout",
    message: string,
  ) {
    super(message);
  }
}

export const EXA_MCP_URL = "https://mcp.exa.ai/mcp";
const SNIPPET_CHARS = 500;
const MAX_BODY = 512 * 1024;

interface RpcReply {
  result?: {
    content?: Array<{ type?: string; text?: unknown }>;
    isError?: boolean;
    _meta?: Record<string, unknown>;
  };
  error?: { code?: unknown; message?: unknown };
}

/** The JSON-RPC reply from a JSON or SSE body ("event: message\ndata: {…}"). */
export function parseRpcBody(body: string): RpcReply | null {
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    try {
      const v = JSON.parse(payload) as RpcReply;
      if (v && (v.result || v.error)) return v;
    } catch {
      // not JSON: skip
    }
  }
  try {
    const v = JSON.parse(body) as RpcReply;
    if (v && (v.result || v.error)) return v;
  } catch {
    // not JSON
  }
  return null;
}

/** Exa's text block ("Title: …\nURL: …\nPublished: …\nHighlights:\n…", one block per result). */
export function parseExaText(text: string, max: number): SearchResult[] {
  const out: SearchResult[] = [];
  for (const block of text.split(/(?=^Title: )/m)) {
    if (!block.trim()) continue;
    const title = /^Title: (.+)/m.exec(block)?.[1]?.trim() ?? "";
    const url = /^URL: (.+)/m.exec(block)?.[1]?.trim() ?? "";
    if (!/^https?:\/\//i.test(url)) continue;
    let content = "";
    let contentStart = block.length;
    const textStart = block.indexOf("\nText: ");
    if (textStart >= 0) {
      content = block.slice(textStart + 7);
      contentStart = textStart;
    } else {
      const hl = /\nHighlights:\s*\n/.exec(block);
      if (hl) {
        content = block.slice(hl.index + hl[0].length);
        contentStart = hl.index;
      }
    }
    // Metadata from the header only, so a "Published:" line inside the page text isn't taken.
    const header = block.slice(0, contentStart);
    const published = /^Published: (.+)/m.exec(header)?.[1]?.trim() ?? null;
    const flat = content.replace(/\n---\s*$/, "").replace(/\s+/g, " ").trim();
    out.push({
      title: title.slice(0, 200) || url,
      url: url.slice(0, 2000),
      published: published && published !== "N/A" ? published.slice(0, 40) : null,
      snippet: flat.length > SNIPPET_CHARS ? `${flat.slice(0, SNIPPET_CHARS)}…` : flat,
    });
    if (out.length >= max) break;
  }
  return out;
}

/** The results from a raw reply body. Throws SearchError on errors and on the rate-limit flag. */
export function parseExaReply(body: string, max: number): SearchResult[] {
  const rpc = parseRpcBody(body);
  if (!rpc) throw new SearchError("failed", "the search service sent an empty or unreadable reply");
  if (rpc.error) throw new SearchError("failed", `the search service reported an error: ${String(rpc.error.message ?? "unknown").slice(0, 200)}`);
  // The free endpoint answers a rate limit with HTTP 200 and this flag, not with a 429.
  if (rpc.result?._meta?.["ai.exa/rateLimited"] === true) {
    throw new SearchError("rate_limited", "the free search service is rate-limited right now");
  }
  const text = rpc.result?.content?.find((c) => c.type === "text" && typeof c.text === "string" && c.text.trim())?.text as string | undefined;
  if (rpc.result?.isError) throw new SearchError("failed", `the search service reported an error: ${(text ?? "unknown").trim().slice(0, 200)}`);
  if (!text) return [];
  return parseExaText(text, max);
}

/** Exa search through its MCP endpoint. Without `apiKey` it uses the shared keyless allowance, which is often
 * rate-limited; with a (free) account key it uses that account's allowance. Exa documents the key as the
 * `exaApiKey` URL parameter; it is redacted from every error message. */
export class ExaKeylessProvider implements SearchProvider {
  readonly name: string;
  constructor(
    private readonly opt: { url?: string; timeoutMs?: number; fetch?: typeof fetch; apiKey?: string } = {},
  ) {
    this.name = opt.apiKey ? "exa" : "exa-keyless";
  }

  private redact(text: string): string {
    const k = this.opt.apiKey;
    return k ? text.split(k).join("[key]").split(encodeURIComponent(k)).join("[key]") : text;
  }

  async search(query: string, o: { signal?: AbortSignal; numResults: number }): Promise<SearchResult[]> {
    try {
      return await this.searchInner(query, o);
    } catch (err) {
      if (err instanceof SearchError) throw new SearchError(err.kind, this.redact(err.message));
      throw new SearchError("failed", this.redact(String((err as Error)?.message ?? err)));
    }
  }

  private async searchInner(query: string, o: { signal?: AbortSignal; numResults: number }): Promise<SearchResult[]> {
    const timeoutMs = this.opt.timeoutMs ?? 20_000;
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = o.signal ? AbortSignal.any([o.signal, deadline]) : deadline;
    const doFetch = this.opt.fetch ?? fetch;
    let res: Response;
    let body: string;
    try {
      const keyParam = this.opt.apiKey ? `&exaApiKey=${encodeURIComponent(this.opt.apiKey)}` : "";
      res = await doFetch(`${this.opt.url ?? EXA_MCP_URL}?tools=web_search_exa${keyParam}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "web_search_exa", arguments: { query, numResults: o.numResults } },
        }),
        signal,
      });
      body = await readText(res, MAX_BODY);
    } catch (err) {
      if (deadline.aborted) throw new SearchError("timeout", `the search timed out after ${Math.round(timeoutMs / 1000)} s`);
      if (o.signal?.aborted) throw new SearchError("failed", "cancelled");
      throw new SearchError("failed", `could not reach the search service: ${(err as Error).message?.slice(0, 200) ?? String(err)}`);
    }
    if (res.status === 429) throw new SearchError("rate_limited", "the free search service is rate-limited right now (HTTP 429)");
    if (!res.ok) throw new SearchError("failed", `the search service answered HTTP ${res.status}`);
    return parseExaReply(body, o.numResults);
  }
}

async function readText(res: Response, max: number): Promise<string> {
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

/** A provider with canned answers, for the screenshot setup (no internet) and tests. */
export class StubSearchProvider implements SearchProvider {
  readonly name = "stub";
  /** `delayMs`: a pause like a real search, so the UI's "Searching…" state can be seen. */
  constructor(private readonly delayMs = 0) {}
  async search(query: string, o: { numResults: number }): Promise<SearchResult[]> {
    if (this.delayMs) await Bun.sleep(this.delayMs);
    const q = query.slice(0, 60);
    const all: SearchResult[] = [
      { title: `${q}: overview and latest news`, url: "https://en.wikipedia.org/wiki/Special:Search", published: "2026-12-18T00:00:00.000Z", snippet: `Stub result for "${q}". In stub mode no request leaves the server.` },
      { title: `What changed this week: ${q}`, url: "https://www.example.org/news/stub-article", published: "2026-12-20T00:00:00.000Z", snippet: "A second stub result with a short extract, so the step lists two sources." },
      { title: "Reference documentation", url: "https://developer.mozilla.org/en-US/docs/Web/HTTP", published: null, snippet: "Third stub result." },
    ];
    return all.slice(0, o.numResults);
  }
}
