// The web tools through a node's web proxy (POST /v1/web/fetch): picking a node, falling back to this server's own
// connection, refusals that must not fall back, the search providers' fetch and the page reader. The node is a fake.

import { describe, expect, test } from "bun:test";
import { parseConfig } from "../src/config.ts";
import { NodeWebProxy, ProxyBlocked, ProxyUnavailable, proxiedFetch, type ProxyNode } from "../src/web/node-proxy.ts";
import { BlockedError, FetchFailed, type FetchLike, type Lookup } from "../src/web/safe-fetch.ts";
import { ExaProvider, ParallelProvider } from "../src/web/search.ts";
import { SafePageReader } from "../src/web/tools.ts";

type Reply = { status: number; body: unknown };
type Handler = (req: { path: string; body: any; auth: string | null }) => Reply | Promise<Reply>;

/** Fake nodes by base URL; records every call. */
function fakeNodes(nodes: Record<string, Handler>) {
  const calls: Array<{ node: string; path: string; body: any }> = [];
  const f = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const base = `${u.protocol}//${u.host}`;
    const h = nodes[base];
    if (!h) throw new TypeError(`fetch failed: connection refused (${base})`);
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ node: base, path: u.pathname, body });
    const r = await h({ path: u.pathname, body, auth: new Headers(init.headers).get("authorization") });
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  };
  return { f, calls };
}

const info = (webFetch: boolean): Reply => ({ status: 200, body: { object: "node.info", capabilities: { chat: true, web_fetch: webFetch } } });
const page = (req: any, html = "<html><head><title>T</title></head><body><article><p>Hello from the node proxy, with enough text to read.</p></article></body></html>", ct = "text/html; charset=utf-8", status = 200, url?: string): Reply => ({
  status: 200,
  body: { object: "web.fetch", status, url: url ?? req.url, content_type: ct, body_base64: Buffer.from(html).toString("base64"), bytes: html.length, truncated: false, redirects: 0, ms: 3 },
});
const err = (status: number, code: string, message: string): Reply => ({ status, body: { error: { code, message, type: "x", request_id: "r" } } });

/** A node that offers the proxy and answers fetches with `onFetch`. */
const node = (onFetch: (body: any) => Reply | Promise<Reply>, webFetch = true): Handler => ({ path, body }) =>
  path === "/v1/node/info" ? info(webFetch) : path === "/v1/web/fetch" ? onFetch(body) : { status: 404, body: {} };

const N = (host: string): ProxyNode => ({ name: host, url: `http://${host}`, key: "k".repeat(40) });
const quiet = { log: () => {} };
const all = (nodes: ProxyNode[]) => () => nodes;

describe("node web proxy", () => {
  test("uses the first node that offers the proxy; sends the key; checks capability once", async () => {
    const { f, calls } = fakeNodes({
      "http://a:8090": node(() => page({}), false),
      "http://b:8090": ({ path, body, auth }) => {
        expect(auth).toBe(`Bearer ${"k".repeat(40)}`);
        return path === "/v1/node/info" ? info(true) : page(body);
      },
    });
    const p = new NodeWebProxy(all([N("a:8090"), N("b:8090")]), { fetch: f, ...quiet });
    const r = await p.fetch({ url: "https://example.com/x", maxBytes: 1000, timeoutMs: 5000 });
    expect(r.via).toBe("b:8090");
    expect(r.status).toBe(200);
    expect(new TextDecoder().decode(r.body)).toContain("Hello from the node proxy");
    await p.fetch({ url: "https://example.com/y" });
    expect(calls.filter((c) => c.path === "/v1/node/info").map((c) => c.node)).toEqual(["http://a:8090", "http://b:8090"]);
    const sent = calls.find((c) => c.path === "/v1/web/fetch")!.body;
    expect(sent).toEqual({ url: "https://example.com/x", method: "GET", max_bytes: 1000, timeout_ms: 5000 });
  });

  test("a failing node is skipped for a while and the next one is used; none left: unavailable", async () => {
    let t = 0;
    let aDown = true;
    const { f, calls } = fakeNodes({
      "http://a:8090": node((b) => (aDown ? err(503, "web_unavailable", "the web fetcher is not running on this node") : page(b))),
      "http://b:8090": node((b) => page(b)),
    });
    const p = new NodeWebProxy(all([N("a:8090"), N("b:8090")]), { fetch: f, now: () => t, downMs: 60_000, ...quiet });
    expect((await p.fetch({ url: "https://example.com/" })).via).toBe("b:8090");
    aDown = false;
    t = 30_000;
    expect((await p.fetch({ url: "https://example.com/" })).via).toBe("b:8090"); // a still skipped
    t = 61_000;
    expect((await p.fetch({ url: "https://example.com/" })).via).toBe("a:8090");
    expect(calls.filter((c) => c.node === "http://a:8090" && c.path === "/v1/web/fetch")).toHaveLength(2);

    const none = new NodeWebProxy(all([N("gone:8090")]), { fetch: f, ...quiet });
    await expect(none.fetch({ url: "https://example.com/" })).rejects.toThrow(ProxyUnavailable);
    await expect(new NodeWebProxy(all([]), quiet).fetch({ url: "https://example.com/" })).rejects.toThrow(ProxyUnavailable);
  });

  test("the nodes take turns, and what changes counts at once", async () => {
    const { f } = fakeNodes(Object.fromEntries(["a", "b", "c"].map((h) => [`http://${h}:8090`, node((b) => page(b))])));
    let nodes = [N("a:8090"), N("b:8090"), N("c:8090")];
    const p = new NodeWebProxy(() => nodes, { fetch: f, ...quiet });
    const via = async () => (await p.fetch({ url: "https://example.com/" })).via;
    expect([await via(), await via(), await via(), await via()]).toEqual(["a:8090", "b:8090", "c:8090", "a:8090"]);
    nodes = [nodes[2]!];
    expect([await via(), await via()]).toEqual(["c:8090", "c:8090"]);
    nodes = [];
    expect(p.any).toBe(false);
  });

  test("a refusal by the node's address rules is final; a site failure is unavailable without skipping the node", async () => {
    const { f } = fakeNodes({
      "http://a:8090": node((b) =>
        b.url.includes("rebind")
          ? err(403, "blocked", "rebind.example.com resolves to an address that is not allowed (private)")
          : err(502, "fetch_failed", "could not fetch from dead.example.com: connection refused"),
      ),
      "http://b:8090": node((b) => page(b)),
    });
    const p = new NodeWebProxy(all([N("a:8090")]), { fetch: f, ...quiet });
    await expect(p.fetch({ url: "https://rebind.example.com/" })).rejects.toThrow(ProxyBlocked);
    await expect(p.fetch({ url: "https://dead.example.com/" })).rejects.toThrow(ProxyUnavailable);
    // Node a was not skipped: the next request goes to it again.
    await expect(p.fetch({ url: "https://rebind.example.com/" })).rejects.toThrow(/not allowed/);
  });
});

describe("search providers through the proxy", () => {
  test("Exa's POST goes through the node with its body and headers; the reply is parsed as before", async () => {
    const exaReply = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Title: Bun\nURL: https://bun.sh/\nPublished: 2026-12-01\nHighlights:\nFast runtime." }] } });
    const { f, calls } = fakeNodes({ "http://a:8090": node((b) => page(b, exaReply, "application/json")) });
    const direct: typeof fetch = (async () => {
      throw new Error("direct should not be used");
    }) as any;
    const exa = new ExaProvider({ fetch: proxiedFetch(new NodeWebProxy(all([N("a:8090")]), { fetch: f, ...quiet }), direct) });
    const results = await exa.search("bun", { numResults: 3 });
    expect(results[0]!.url).toBe("https://bun.sh/");
    const sent = calls.find((c) => c.path === "/v1/web/fetch")!.body;
    expect(sent.method).toBe("POST");
    expect(sent.url).toBe("https://mcp.exa.ai/mcp?tools=web_search_exa");
    expect(JSON.parse(sent.body).params.arguments).toEqual({ query: "bun", objective: "bun", numResults: 3 });
    expect(sent.headers["content-type"]).toBe("application/json");
    expect(sent.max_redirects).toBe(0);
    expect(sent.headers["user-agent"]).toBeUndefined();
  });

  test("falls back to the server's own connection when the proxy is unavailable", async () => {
    const { f } = fakeNodes({ "http://a:8090": node(() => err(503, "web_unavailable", "down")) });
    let directCalls = 0;
    const direct = (async (url: string, init: RequestInit) => {
      directCalls++;
      expect(init.redirect).toBe("error");
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: '{"results":[]}' }] } }));
    }) as any;
    const p = new ParallelProvider({ fetch: proxiedFetch(new NodeWebProxy(all([N("a:8090")]), { fetch: f, ...quiet }), direct) });
    expect(await p.search("x", { numResults: 3 })).toEqual([]);
    expect(directCalls).toBe(1);
  });

  test("a refusal from the node is not retried from here", async () => {
    const { f } = fakeNodes({ "http://a:8090": node(() => err(403, "blocked", "POST is only allowed to this node's allowlist")) });
    let directCalls = 0;
    const direct = (async () => {
      directCalls++;
      return new Response("{}");
    }) as any;
    const exa = new ExaProvider({ fetch: proxiedFetch(new NodeWebProxy(all([N("a:8090")]), { fetch: f, ...quiet }), direct) });
    await expect(exa.search("x", { numResults: 3 })).rejects.toThrow(/refused/);
    expect(directCalls).toBe(0);
  });
});

describe("open_page through the proxy", () => {
  const PUBLIC_V4 = "93.184.215.14";
  const lookup: Lookup = async () => [{ address: PUBLIC_V4, family: 4 }];

  test("reads the page through the node; no direct connection", async () => {
    const { f, calls } = fakeNodes({ "http://a:8090": node((b) => page(b, undefined, undefined, 200, "https://example.com/final")) });
    let direct = 0;
    const directFetch: FetchLike = async () => {
      direct++;
      return new Response("x");
    };
    const reader = new SafePageReader({ proxy: new NodeWebProxy(all([N("a:8090")]), { fetch: f, ...quiet }), lookup, fetch: directFetch });
    const r = await reader.read("https://example.com/start#frag");
    expect(r.finalUrl).toBe("https://example.com/final");
    expect(r.markdown).toContain("Hello from the node proxy");
    expect(direct).toBe(0);
    const sent = calls.find((c) => c.path === "/v1/web/fetch")!.body;
    expect(sent.url).toBe("https://example.com/start");
    expect(sent.max_redirects).toBe(5);
    expect(sent.max_bytes).toBe(2 * 1024 * 1024);
  });

  test("the URL is checked here first; the node's refusals and a private final URL are refused", async () => {
    const { f, calls } = fakeNodes({
      "http://a:8090": node((b) =>
        b.url.includes("blocked") ? err(403, "blocked", "redirected to http://127.0.0.1:8090, which is not allowed") : page(b, undefined, undefined, 200, "http://10.0.0.1/"),
      ),
    });
    const reader = new SafePageReader({ proxy: new NodeWebProxy(all([N("a:8090")]), { fetch: f, ...quiet }), lookup });
    await expect(reader.read("http://100.100.1.2:8090/v1/models")).rejects.toThrow(BlockedError);
    expect(calls.filter((c) => c.path === "/v1/web/fetch")).toHaveLength(0); // never sent
    await expect(reader.read("https://blocked.example.com/")).rejects.toThrow(/127.0.0.1:8090/);
    await expect(reader.read("https://odd.example.com/")).rejects.toThrow(/not allowed/);
  });

  test("HTTP errors and unsupported types from the node are reported like the direct path", async () => {
    const { f } = fakeNodes({
      "http://a:8090": node((b) => (b.url.includes("pdf") ? page(b, "%PDF-1.7", "application/pdf") : page(b, "gone", "text/plain", 404))),
    });
    const reader = new SafePageReader({ proxy: new NodeWebProxy(all([N("a:8090")]), { fetch: f, ...quiet }), lookup });
    await expect(reader.read("https://x.example.com/doc.pdf")).rejects.toThrow(/PDF/);
    await expect(reader.read("https://x.example.com/gone")).rejects.toThrow(FetchFailed);
    await expect(reader.read("https://x.example.com/gone")).rejects.toThrow(/HTTP 404/);
  });

  test("falls back to the server's own (pinned) connection when no proxy works", async () => {
    const { f } = fakeNodes({ "http://a:8090": node(() => err(429, "web_busy", "busy")) });
    const seen: string[] = [];
    const directFetch: FetchLike = async (url, init) => {
      seen.push(`${url} host=${new Headers(init.headers).get("host")}`);
      return new Response("<html><head><title>Direct</title></head><body><p>Directly fetched page text.</p></body></html>", { headers: { "content-type": "text/html" } });
    };
    const reader = new SafePageReader({ proxy: new NodeWebProxy(all([N("a:8090")]), { fetch: f, ...quiet }), lookup, fetch: directFetch });
    const r = await reader.read("https://example.com/p");
    expect(r.markdown).toContain("Directly fetched");
    expect(seen).toEqual([`https://${PUBLIC_V4}/p host=example.com`]);
  });
});

describe("config", () => {
  const base = { node: { url: "http://n:8090", key_file: "/k" } };
  const proxies = (raw: Parameters<typeof parseConfig>[0]) => parseConfig(raw, read, readOpt).firstNodes!().webProxy;
  const keys: Record<string, string | undefined> = { "/k": "x".repeat(40), "/web.key": "nk_web_" + "y".repeat(43), "/bad.key": "short" };
  const read = (p: string) => keys[p]!;
  const readOpt = (p: string) => keys[p];

  test("web_proxy nodes with their own key files; a missing key file skips the node", () => {
    expect(proxies({ ...base, web_proxy: { nodes: [{ url: "http://192.0.2.7:8090/", key_file: "/web.key" }, { url: "http://p2:8090", key_file: "/missing.key" }] } })).toEqual([{ url: "http://192.0.2.7:8090", key: "nk_web_" + "y".repeat(43) }]);
    expect(proxies(base)).toEqual([]);
    expect(parseConfig({}, read, readOpt).firstNodes).toBeNull();
  });

  test("bad web_proxy entries are refused", () => {
    expect(() => parseConfig({ ...base, web_proxy: { nodes: [{ url: "ftp://x", key_file: "/web.key" }] } }, read, readOpt)).toThrow(/url/);
    expect(() => parseConfig({ ...base, web_proxy: { nodes: [{ url: "http://x:1" }] } } as any, read, readOpt)).toThrow(/key_file/);
    expect(() => proxies({ ...base, web_proxy: { nodes: [{ url: "http://x:1", key_file: "/bad.key" }] } })).toThrow(/valid key/);
    expect(() => proxies({ ...base, web_proxy: { nodes: [{ url: "http://me:secret@x:1", key_file: "/web.key" }] } })).toThrow(/user name/);
    expect(() => parseConfig({ ...base, web_proxy: { nodes: [], extra: 1 } } as any, read, readOpt)).toThrow(/unknown/);
  });
});
