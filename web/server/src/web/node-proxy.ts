// Sending the web tools' HTTP requests through a node's web proxy (POST /v1/web/fetch, docs/node-api.md §12),
// so websites see the node's connection instead of this server's.
//
// The logic stays here: search parsing, page extraction and the allowed-links rule don't change. The node makes
// the request and enforces its own address rules (the same list as ip.ts); open_page still checks the URL here
// first and the final URL afterwards (defence in depth). When a proxy node fails or none is available, the request
// goes out through this server's own connection, as before. A refusal by the node's address rules is final: it is
// not retried here.

import { BlockedError, checkUrl, FetchFailed, safeFetch, type SafeFetchOptions, type SafeResponse } from "./safe-fetch.ts";

export interface ProxyNode {
  /** For logs: the node's host. */
  name: string;
  url: string;
  key: string;
}

export interface ProxyRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

export interface ProxyResult {
  status: number;
  url: string;
  contentType: string;
  body: Uint8Array;
  truncated: boolean;
  redirects: number;
  /** The node that made the request. */
  via: string;
}

/** The node's address rules refused the request (or a redirect). Final: no fallback. */
export class ProxyBlocked extends Error {}
/** No proxy could make the request (none available, or it failed). The caller uses its own connection. */
export class ProxyUnavailable extends Error {}

interface NodeState {
  downUntil: number;
  /** When the node's capability was last checked, and the answer. */
  probedAt: number;
  capable: boolean;
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface NodeWebProxyOptions {
  fetch?: FetchFn;
  now?: () => number;
  /** How long a failed node is skipped. */
  downMs?: number;
  /** How often a node's capability (GET /v1/node/info) is checked again. */
  probeMs?: number;
  log?: (line: string) => void;
}

/** The nodes the web tools may use, in turn: each request goes to the next one, or to the one after it when that fails. */
export class NodeWebProxy {
  private readonly states = new WeakMap<ProxyNode, NodeState>();
  private turn = 0;
  /** `nodes`: the ones there are now. The same node must be the same object, as long as nothing about it changes. */
  constructor(
    private readonly nodes: () => ProxyNode[],
    private readonly opt: NodeWebProxyOptions = {},
  ) {}

  /** There is a node to try. */
  get any(): boolean {
    return this.nodes().length > 0;
  }

  private state(n: ProxyNode): NodeState {
    let s = this.states.get(n);
    if (!s) this.states.set(n, (s = { downUntil: 0, probedAt: -Infinity, capable: false }));
    return s;
  }

  private now(): number {
    return (this.opt.now ?? Date.now)();
  }
  private log(line: string): void {
    (this.opt.log ?? ((l: string) => console.log(l)))(line);
  }
  private get doFetch(): FetchFn {
    return this.opt.fetch ?? ((u, i) => fetch(u, i));
  }

  private markDown(n: ProxyNode, why: string, ms = this.opt.downMs ?? 60_000): void {
    const s = this.state(n);
    if (s.downUntil <= this.now()) this.log(`web proxy: ${n.name} skipped for ${Math.round(ms / 1000)} s (${why})`);
    s.downUntil = this.now() + ms;
  }

  /** GET /v1/node/info: does the node offer the web proxy? Cached for probeMs. */
  private async capable(n: ProxyNode, signal?: AbortSignal): Promise<boolean> {
    const s = this.state(n);
    if (this.now() - s.probedAt < (this.opt.probeMs ?? 5 * 60_000)) return s.capable;
    const t = AbortSignal.timeout(3000);
    const res = await this.doFetch(`${n.url}/v1/node/info`, {
      headers: { Authorization: `Bearer ${n.key}` },
      redirect: "manual",
      signal: signal ? AbortSignal.any([signal, t]) : t,
    });
    const info = (await res.json().catch(() => null)) as { capabilities?: { web_fetch?: unknown } } | null;
    s.probedAt = this.now();
    s.capable = res.ok && info?.capabilities?.web_fetch === true;
    return s.capable;
  }

  /** Make one request through a node. Throws ProxyBlocked, ProxyUnavailable, or the caller's abort. */
  async fetch(req: ProxyRequest, signal?: AbortSignal): Promise<ProxyResult> {
    const reasons: string[] = [];
    const all = this.nodes();
    const from = all.length ? this.turn++ % all.length : 0;
    for (const n of [...all.slice(from), ...all.slice(0, from)]) {
      const s = this.state(n);
      if (s.downUntil > this.now()) {
        reasons.push(`${n.name}: skipped after a failure`);
        continue;
      }
      try {
        if (!(await this.capable(n, signal))) {
          reasons.push(`${n.name}: no web proxy`);
          s.downUntil = this.now() + (this.opt.probeMs ?? 5 * 60_000);
          continue;
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        this.markDown(n, `not reachable: ${short(err)}`);
        reasons.push(`${n.name}: not reachable`);
        continue;
      }
      const timeoutMs = req.timeoutMs ?? 15_000;
      const limit = AbortSignal.timeout(timeoutMs + 5000);
      let res: Response;
      let text: string;
      try {
        res = await this.doFetch(`${n.url}/v1/web/fetch`, {
          method: "POST",
          redirect: "manual",
          headers: { Authorization: `Bearer ${n.key}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            url: req.url,
            method: req.method ?? "GET",
            ...(req.headers && Object.keys(req.headers).length ? { headers: req.headers } : {}),
            ...(req.body !== undefined ? { body: req.body } : {}),
            ...(req.maxBytes ? { max_bytes: req.maxBytes } : {}),
            timeout_ms: timeoutMs,
            ...(req.maxRedirects !== undefined ? { max_redirects: req.maxRedirects } : {}),
          }),
          signal: signal ? AbortSignal.any([signal, limit]) : limit,
        });
        text = await res.text();
      } catch (err) {
        if (signal?.aborted) throw err;
        this.markDown(n, limit.aborted ? "no answer in time" : `not reachable: ${short(err)}`);
        reasons.push(`${n.name}: not reachable`);
        continue;
      }
      let data: Record<string, unknown> | null = null;
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // handled below
      }
      if (res.status === 200 && data?.object === "web.fetch" && typeof data.body_base64 === "string") {
        return {
          status: Number(data.status),
          url: String(data.url),
          contentType: String(data.content_type ?? "").toLowerCase(),
          body: new Uint8Array(Buffer.from(data.body_base64, "base64")),
          truncated: data.truncated === true,
          redirects: Number(data.redirects ?? 0),
          via: n.name,
        };
      }
      const e = (data?.error ?? {}) as { code?: string; message?: string };
      const msg = String(e.message ?? `HTTP ${res.status}`).slice(0, 300);
      if (res.status === 403 && e.code === "blocked") throw new ProxyBlocked(msg);
      if (e.code === "fetch_failed" || e.code === "timeout") {
        // The site failed, not the node: don't skip the node; let the caller try its own connection.
        throw new ProxyUnavailable(`${n.name}: ${msg}`);
      }
      // Anything else is the node's problem (no permission, proxy off, busy, fetcher down, …): try the next one.
      this.markDown(n, `${res.status} ${e.code ?? ""} ${msg}`.trim(), res.status === 429 ? 5000 : undefined);
      reasons.push(`${n.name}: ${e.code ?? res.status}`);
    }
    throw new ProxyUnavailable(reasons.length ? reasons.join("; ") : "no proxy nodes");
  }
}

function short(err: unknown): string {
  return String((err as Error)?.message ?? err).split("\n")[0]!.slice(0, 160);
}

/** A fetch() for the search providers: through the proxy when one works, else `direct`. Only the
 * parts the providers use are carried: method, Accept / Accept-Language / Content-Type, a string body, and
 * redirect: "error" (no redirects). The node sends its own User-Agent. */
export function proxiedFetch(proxy: NodeWebProxy, direct: FetchFn = (u, i) => fetch(u, i), opt: { maxBytes?: number; timeoutMs?: number } = {}): typeof fetch {
  const f = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const h = new Headers(init.headers);
    const headers: Record<string, string> = {};
    for (const k of ["accept", "accept-language", "content-type"]) {
      const v = h.get(k);
      if (v) headers[k] = v;
    }
    const method = (init.method ?? "GET").toUpperCase();
    if (proxy.any && (method === "GET" || method === "POST") && (init.body === undefined || init.body === null || typeof init.body === "string")) {
      try {
        const r = await proxy.fetch(
          {
            url,
            method,
            headers,
            body: typeof init.body === "string" ? init.body : undefined,
            maxBytes: opt.maxBytes ?? 1024 * 1024,
            timeoutMs: opt.timeoutMs ?? 20_000,
            maxRedirects: init.redirect === "error" || method === "POST" ? 0 : undefined,
          },
          init.signal ?? undefined,
        );
        const nullBody = r.status === 204 || r.status === 205 || r.status === 304;
        return new Response(nullBody ? null : r.body, { status: r.status, headers: r.contentType ? { "content-type": r.contentType } : {} });
      } catch (err) {
        if (err instanceof ProxyBlocked) throw new Error(`the web proxy refused the request: ${err.message}`);
        if (!(err instanceof ProxyUnavailable)) throw err;
        console.log(`web proxy: ${new URL(url).host} through this server's own connection (${err.message.slice(0, 160)})`);
      }
    }
    return direct(url, init);
  };
  return f as typeof fetch;
}

/** safeFetch's result through the proxy (open_page): the URL is checked here first, the node fetches and checks
 * every address and redirect itself, and the final URL is checked here again. Falls back to safeFetch (this
 * server's own connection, pinned to checked IPs) when no proxy works. */
export async function proxiedSafeFetch(
  proxy: NodeWebProxy | null,
  rawUrl: string,
  opt: SafeFetchOptions & { timeoutMs: number; maxBytes: number },
): Promise<SafeResponse & { via?: string }> {
  if (proxy?.any) {
    const url = checkUrl(rawUrl);
    let r: ProxyResult | null = null;
    try {
      r = await proxy.fetch(
        {
          url: url.href.replace(/#.*$/, ""),
          headers: { accept: opt.accept ?? "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1", "accept-language": "en;q=0.9,*;q=0.5" },
          maxBytes: opt.maxBytes,
          timeoutMs: opt.timeoutMs,
          maxRedirects: opt.maxRedirects ?? 5,
        },
        opt.signal,
      );
    } catch (err) {
      if (err instanceof ProxyBlocked) throw new BlockedError(err.message);
      if (opt.signal?.aborted) throw new FetchFailed("cancelled");
      if (!(err instanceof ProxyUnavailable)) throw err;
      console.log(`web proxy: ${url.host} through this server's own connection (${err.message.slice(0, 160)})`);
    }
    if (r) {
      let final: URL;
      try {
        final = checkUrl(r.url);
      } catch (err) {
        throw new BlockedError(`the page ended at an address that is not allowed: ${(err as Error).message}`);
      }
      if (r.status < 200 || r.status >= 300) throw new FetchFailed(`the site answered HTTP ${r.status}`);
      const refused = opt.checkType?.(r.contentType);
      if (refused) throw new FetchFailed(refused);
      return { url: final.href, status: r.status, contentType: r.contentType, body: r.body, truncated: r.truncated, redirects: r.redirects, via: r.via };
    }
  }
  return safeFetch(rawUrl, opt);
}
