// web_search's providers: free search services that officially take requests without an account, each called as
// plain JSON-RPC over HTTPS on its MCP endpoint (no MCP SDK, no session). In order (app.ts, fallback.ts):
// Parallel, Keenable, then Exa, whose keyless allowance is small. With an Exa key, Exa comes first.
//
// Requests and reply parsing follow pi-web-access 0.49.0 (exa.ts: callExaMcp and parseMcpResults;
// parallel-mcp.ts: callParallelMcp and getResults), MIT License, Copyright (c) 2025 Nico Bailon; see
// web/server/NOTICE. Left out: its "pi-web-access" identification (we are not pi-web-access), config files,
// filters and the other tools. Added: timeouts, caps on results and text, and typed errors for the model.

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

/** Keep the node fetcher's POST allowlist (node/internal/webfetch/service.go) in step with these. */
export const PARALLEL_MCP_URL = "https://mcp.parallel.ai/mcp";
export const KEENABLE_MCP_URL = "https://api.keenable.ai/mcp";
export const EXA_MCP_URL = "https://mcp.exa.ai/mcp";
/** Sent on this server's own connection; through a node, the node sends its own. */
export const SEARCH_USER_AGENT = "inference-v1-web/0.1 (web_search tool; self-hosted chat assistant)";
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

/** The text blocks of Exa ("Title: …\nURL: …\nPublished: …\nHighlights:\n…") and Keenable ("…\nSnippets:\n…"), one
 * block per result. */
export function parseTextBlocks(text: string, max: number): SearchResult[] {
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
      const hl = /\n(?:Highlights|Snippets):\s*\n/.exec(block);
      if (hl) {
        content = block.slice(hl.index + hl[0].length);
        contentStart = hl.index;
      }
    }
    // Metadata from the header only, so a "Published:" line inside the page text isn't taken.
    const header = block.slice(0, contentStart);
    const published = /^Published: (.+)/m.exec(header)?.[1]?.trim() ?? null;
    out.push(result(title, url, published, content.replace(/\n---\s*$/, "")));
    if (out.length >= max) break;
  }
  return out;
}

function result(title: string, url: string, published: string | null, text: string): SearchResult {
  const flat = text.replace(/\s+/g, " ").trim();
  return {
    title: title.replace(/\s+/g, " ").trim().slice(0, 200) || url.slice(0, 200),
    url: url.slice(0, 2000),
    published: published && published !== "N/A" ? published.slice(0, 40) : null,
    snippet: flat.length > SNIPPET_CHARS ? `${flat.slice(0, SNIPPET_CHARS)}…` : flat,
  };
}

/** Parallel's JSON: {results: [{url, title, publish_date, excerpts: […]}]}. */
export function parseParallelJson(text: string, max: number): SearchResult[] {
  let list: unknown;
  try {
    list = (JSON.parse(text) as { results?: unknown } | null)?.results;
  } catch {
    // handled below
  }
  if (!Array.isArray(list)) throw new SearchError("failed", "Parallel sent results in an unknown format");
  const out: SearchResult[] = [];
  for (const r of list as Array<Record<string, unknown> | null>) {
    if (typeof r?.url !== "string" || !/^https?:\/\//i.test(r.url)) continue;
    const excerpts = Array.isArray(r.excerpts) ? r.excerpts.filter((e) => typeof e === "string") : [];
    out.push(result(typeof r.title === "string" ? r.title : "", r.url, typeof r.publish_date === "string" ? r.publish_date : null, excerpts.join(" ")));
    if (out.length >= max) break;
  }
  return out;
}

/** The text of a tool result from a raw reply body ("" when it has none). Throws SearchError on errors and on
 * rate limits, which these services send in different ways: a flag (Exa) or an error text (Keenable), both with
 * HTTP 200. */
export function parseToolReply(body: string, service: string): string {
  const fail = (msg: string) =>
    /rate.?limit|too many requests|retry after/i.test(msg)
      ? new SearchError("rate_limited", `${service} is rate-limited right now`)
      : new SearchError("failed", `${service} reported an error: ${msg.trim().slice(0, 200)}`);
  const rpc = parseRpcBody(body);
  if (!rpc) throw new SearchError("failed", `${service} sent an empty or unreadable reply`);
  if (rpc.error) throw fail(String(rpc.error.message ?? "unknown"));
  if (rpc.result?._meta?.["ai.exa/rateLimited"] === true) throw new SearchError("rate_limited", `${service} is rate-limited right now`);
  const text = rpc.result?.content?.find((c) => c.type === "text" && typeof c.text === "string" && c.text.trim())?.text as string | undefined;
  if (rpc.result?.isError) throw fail(text ?? "unknown");
  return text ?? "";
}

export interface McpSearchOptions {
  url?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** One tools/call to a search service's MCP endpoint: the text of its result. Throws SearchError. */
export async function callMcpTool(
  service: string, url: string, params: { name: string; arguments: Record<string, unknown> },
  opt: { signal?: AbortSignal; timeoutMs?: number; fetch?: typeof fetch } = {},
): Promise<string> {
  const timeoutMs = opt.timeoutMs ?? 12_000;
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = opt.signal ? AbortSignal.any([opt.signal, deadline]) : deadline;
  let res: Response;
  let body: string;
  try {
    res = await (opt.fetch ?? fetch)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "User-Agent": SEARCH_USER_AGENT },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
      redirect: "error",
      signal,
    });
    body = await readText(res, MAX_BODY);
  } catch (err) {
    if (opt.signal?.aborted) throw new SearchError("failed", "cancelled");
    if (deadline.aborted) throw new SearchError("timeout", `${service} timed out after ${Math.round(timeoutMs / 1000)} s`);
    throw new SearchError("failed", `could not reach ${service}: ${(err as Error).message?.slice(0, 200) ?? String(err)}`);
  }
  if (res.status === 429) throw new SearchError("rate_limited", `${service} is rate-limited right now (HTTP 429)`);
  if (!res.ok) throw new SearchError("failed", `${service} answered HTTP ${res.status}`);
  return parseToolReply(body, service);
}

/** A search service called through its MCP endpoint. */
abstract class McpSearchProvider implements SearchProvider {
  abstract readonly name: string;
  protected abstract readonly service: string;
  constructor(protected readonly opt: McpSearchOptions = {}) {}

  protected abstract endpoint(): string;
  protected abstract call(query: string, numResults: number): { name: string; arguments: Record<string, unknown> };
  protected abstract parse(text: string, max: number): SearchResult[];
  /** Hides secrets in error messages. */
  protected redact(text: string): string {
    return text;
  }

  async search(query: string, o: { signal?: AbortSignal; numResults: number }): Promise<SearchResult[]> {
    try {
      return await this.request(query, o);
    } catch (err) {
      if (err instanceof SearchError) throw new SearchError(err.kind, this.redact(err.message));
      throw new SearchError("failed", this.redact(String((err as Error)?.message ?? err)));
    }
  }

  private async request(query: string, o: { signal?: AbortSignal; numResults: number }): Promise<SearchResult[]> {
    const text = await callMcpTool(this.service, this.endpoint(), this.call(query, o.numResults), { ...this.opt, signal: o.signal });
    return text ? this.parse(text, o.numResults) : [];
  }
}

/** Parallel Search: free without an account "for hobby use and personal agents" (parallel.ai/blog/free-web-search-mcp). */
export class ParallelProvider extends McpSearchProvider {
  readonly name = "parallel";
  protected readonly service = "Parallel";
  protected endpoint() {
    return this.opt.url ?? PARALLEL_MCP_URL;
  }
  protected call(query: string) {
    return { name: "web_search", arguments: { objective: query, search_queries: [query] } };
  }
  protected parse(text: string, max: number) {
    return parseParallelJson(text, max);
  }
}

/** Keenable: keyless calls are limited per IP address and hour (docs.keenable.ai/rate-limits). */
export class KeenableProvider extends McpSearchProvider {
  readonly name = "keenable";
  protected readonly service = "Keenable";
  protected endpoint() {
    return this.opt.url ?? KEENABLE_MCP_URL;
  }
  protected call(query: string) {
    return { name: "search_web_pages", arguments: { query } };
  }
  protected parse(text: string, max: number) {
    return parseTextBlocks(text, max);
  }
}

/** Exa. Without `apiKey` it uses the shared keyless allowance, which is often used up; with a (free) account key it
 * uses that account's allowance. Exa documents the key as the `exaApiKey` URL parameter; it is redacted from every
 * error message. */
export class ExaProvider extends McpSearchProvider {
  readonly name: string;
  protected readonly service = "Exa";
  constructor(protected override readonly opt: McpSearchOptions & { apiKey?: string } = {}) {
    super(opt);
    this.name = opt.apiKey ? "exa" : "exa-keyless";
  }
  protected override redact(text: string): string {
    const k = this.opt.apiKey;
    return k ? text.split(k).join("[key]").split(encodeURIComponent(k)).join("[key]") : text;
  }
  protected endpoint() {
    const key = this.opt.apiKey ? `&exaApiKey=${encodeURIComponent(this.opt.apiKey)}` : "";
    return `${this.opt.url ?? EXA_MCP_URL}?tools=web_search_exa${key}`;
  }
  protected call(query: string, numResults: number) {
    return { name: "web_search_exa", arguments: { query, objective: query, numResults } };
  }
  protected parse(text: string, max: number) {
    return parseTextBlocks(text, max);
  }
}

export async function readText(res: Response, max: number): Promise<string> {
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
