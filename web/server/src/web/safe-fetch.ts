// Fetching a page for open_page without reaching anything private.
//
// 1. The URL must be http(s), with no user name or password, on a normal port, and its host can't
//    be a local-looking name (localhost, *.local, *.internal, *.ts.net, single labels, …).
// 2. The host name is resolved here, and every address it resolves to must be public (ip.ts). One
//    private address is enough to refuse: a name that mixes public and private addresses is a trap.
// 3. We connect to the address we checked, not to the name: the request goes to https://<ip>/… with
//    the real name in the Host header and as the TLS server name (SNI), and the certificate is
//    checked against the real name. fetch never resolves the name again, so DNS can't swap in a
//    private address between our check and the connection (DNS rebinding).
// 4. Redirects are followed by hand, at most 5, and every hop goes through steps 1 to 3 again.
// 5. One deadline covers the whole fetch (DNS, connect, redirects, body), and the body is read as a
//    stream and cut at a byte limit (after decompression, so a small gzip bomb can't blow it up).
//
// Bun specifics (checked with probes in the pinned image): node:https's `lookup` option is ignored by
// Bun's fetch, so pinning through the resolver doesn't work; fetching the IP with `tls.serverName`
// does, but Bun then does not check the certificate's name on its own, so `checkServerIdentity` is
// set explicitly (chain validation stays on). Keep-alive is off so a pooled TLS connection to one IP
// is never reused for a different name.
//
// Ideas from pi-web-access 0.49.0 (ssrf-protection.ts), MIT License, Copyright (c) 2025 Nico Bailon;
// see web/server/NOTICE. Its check let fetch resolve the name a second time; this one doesn't.

import { lookup as dnsLookup } from "node:dns/promises";
import { checkServerIdentity } from "node:tls";
import { blockedReason, parseIp } from "./ip.ts";

export type Lookup = (host: string) => Promise<Array<{ address: string; family: number }>>;
export type FetchLike = (url: string, init: RequestInit & { tls?: Record<string, unknown> }) => Promise<Response>;

export interface SafeFetchOptions {
  /** One deadline for the whole fetch, redirects and body included. */
  timeoutMs?: number;
  /** Body limit in bytes (decompressed). Longer bodies are cut and marked `truncated`. */
  maxBytes?: number;
  maxRedirects?: number;
  /** Checked on the final response before the body is read; return an error text to refuse. */
  checkType?: (contentType: string) => string | null;
  accept?: string;
  signal?: AbortSignal;
  /** For tests. */
  lookup?: Lookup;
  fetch?: FetchLike;
}

export interface SafeResponse {
  /** The URL after redirects. */
  url: string;
  status: number;
  contentType: string;
  body: Uint8Array;
  truncated: boolean;
  redirects: number;
}

/** A refusal: the URL or an address isn't allowed. The message is safe to show to the model. */
export class BlockedError extends Error {}
/** The fetch went wrong (timeout, HTTP error, bad TLS, …). The message is safe to show to the model. */
export class FetchFailed extends Error {}

/** Says that it isn't a browser, in the form that robots usually have ("Mozilla/5.0 (compatible; …)"): some sites turn away anything else.
 * The node's fetcher sends the same (node/internal/webfetch/fetcher.go). */
export const USER_AGENT = "Mozilla/5.0 (compatible; HIC-Reader/1.0; self-hosted chat assistant, opens pages for a person)";
const PORTS = new Set(["", "80", "443", "8080", "8443"]);
const LOCAL_SUFFIXES = [
  ".localhost", ".local", ".localdomain", ".internal", ".intranet", ".lan", ".home", ".corp", ".private",
  ".home.arpa", ".ts.net", ".onion", ".test", ".invalid", ".example", ".arpa",
];

/** Parse and check a URL without touching the network. Throws BlockedError. */
export function checkUrl(raw: string | URL): URL {
  let u: URL;
  try {
    u = new URL(String(raw));
  } catch {
    throw new BlockedError("not a valid URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new BlockedError(`only http and https URLs (got ${u.protocol.replace(/:$/, "")})`);
  if (u.username || u.password) throw new BlockedError("URLs with a user name or password are not allowed");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) throw new BlockedError("the URL has no host");
  const ip = parseIp(host);
  if (ip) {
    const why = blockedReason(ip);
    if (why) throw new BlockedError(`address not allowed (${why})`);
  } else {
    if (host === "localhost" || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) throw new BlockedError("local and internal host names are not allowed");
    if (!host.includes(".")) throw new BlockedError("single-label host names are not allowed");
  }
  if (!PORTS.has(u.port)) throw new BlockedError(`port ${u.port} is not allowed (only 80, 443, 8080, 8443)`);
  return u;
}

const defaultLookup: Lookup = (host) => dnsLookup(host, { all: true, verbatim: true });

/** Resolve a host and pick the address to connect to. Every address must be public. */
export async function resolvePublic(host: string, lookup: Lookup = defaultLookup): Promise<string> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (parseIp(bare)) {
    const why = blockedReason(bare);
    if (why) throw new BlockedError(`address not allowed (${why})`);
    return bare;
  }
  let addrs: Array<{ address: string; family: number }>;
  try {
    addrs = await lookup(host);
  } catch (err) {
    throw new FetchFailed(`could not resolve ${host}: ${(err as { code?: string }).code ?? "lookup failed"}`);
  }
  if (addrs.length === 0) throw new FetchFailed(`could not resolve ${host}`);
  for (const a of addrs) {
    const why = blockedReason(a.address);
    if (why) throw new BlockedError(`${host} resolves to an address that is not allowed (${why})`);
  }
  // IPv4 first: the container may have no IPv6 route.
  return (addrs.find((a) => a.family === 4) ?? addrs[0]!).address;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** GET a public http(s) URL safely (see the top of this file). */
export async function safeFetch(rawUrl: string, opt: SafeFetchOptions = {}): Promise<SafeResponse> {
  const timeoutMs = opt.timeoutMs ?? 15_000;
  const maxBytes = opt.maxBytes ?? 2 * 1024 * 1024;
  const maxRedirects = opt.maxRedirects ?? 5;
  const doFetch: FetchLike = opt.fetch ?? ((url, init) => fetch(url, init as RequestInit));
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = opt.signal ? AbortSignal.any([opt.signal, deadline]) : deadline;
  const timedOut = () => new FetchFailed(`timed out after ${Math.round(timeoutMs / 1000)} s`);
  // DNS can't be cancelled; race it against the deadline.
  const raceDeadline = <T>(p: Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(deadline.aborted ? timedOut() : new FetchFailed("cancelled"));
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });

  let url = checkUrl(rawUrl);
  for (let hop = 0; ; hop++) {
    const host = url.hostname.replace(/\.$/, "");
    const ip = await raceDeadline(resolvePublic(host, opt.lookup));
    const pinned = new URL(url.href);
    pinned.hostname = ip.includes(":") ? `[${ip}]` : ip;
    pinned.hash = "";
    const bareHost = host.replace(/^\[|\]$/g, "");
    const isIpHost = parseIp(bareHost) !== null;
    const init: RequestInit & { tls?: Record<string, unknown> } = {
      method: "GET",
      redirect: "manual",
      keepalive: false,
      signal,
      headers: {
        Host: url.host,
        "User-Agent": USER_AGENT,
        Accept: opt.accept ?? "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
        "Accept-Language": "en;q=0.9,*;q=0.5",
        Connection: "close",
      },
    };
    if (url.protocol === "https:") {
      init.tls = {
        rejectUnauthorized: true,
        ...(isIpHost ? {} : { serverName: host }),
        checkServerIdentity: (_name: string, cert: unknown) => checkServerIdentity(bareHost, cert as Parameters<typeof checkServerIdentity>[1]),
      };
    }
    let res: Response;
    try {
      res = await doFetch(pinned.href, init);
    } catch (err) {
      if (deadline.aborted) throw timedOut();
      if (signal.aborted) throw new FetchFailed("cancelled");
      throw new FetchFailed(`could not connect to ${url.host}: ${shortError(err)}`);
    }
    if (REDIRECTS.has(res.status)) {
      await res.body?.cancel().catch(() => {});
      const loc = res.headers.get("location");
      if (!loc) throw new FetchFailed(`HTTP ${res.status} without a Location header`);
      if (hop >= maxRedirects) throw new FetchFailed(`too many redirects (more than ${maxRedirects})`);
      let next: URL;
      try {
        next = new URL(loc, url);
      } catch {
        throw new FetchFailed("the redirect points to an invalid URL");
      }
      try {
        url = checkUrl(next);
      } catch (err) {
        throw new BlockedError(`redirected to ${next.protocol}//${next.host}, which is not allowed: ${(err as Error).message}`);
      }
      continue;
    }
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (res.status < 200 || res.status >= 300) {
      await res.body?.cancel().catch(() => {});
      throw new FetchFailed(`the site answered HTTP ${res.status}`);
    }
    const refused = opt.checkType?.(contentType);
    if (refused) {
      await res.body?.cancel().catch(() => {});
      throw new FetchFailed(refused);
    }
    const { body, truncated } = await readCapped(res, maxBytes, signal, () => (deadline.aborted ? timedOut() : new FetchFailed("cancelled")));
    return { url: url.href, status: res.status, contentType, body, truncated, redirects: hop };
  }
}

/** Read up to `max` bytes of the body; stop (and cancel the rest) past that or when `signal` fires. */
export async function readCapped(
  res: Response, max: number, signal?: AbortSignal, onAbort: () => Error = () => new FetchFailed("cancelled"),
): Promise<{ body: Uint8Array; truncated: boolean }> {
  if (!res.body) return { body: new Uint8Array(0), truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  // Don't rely on the body stream noticing the abort: stop waiting for the next chunk ourselves.
  let stop: (e: Error) => void = () => {};
  const stopped = new Promise<never>((_r, reject) => (stop = reject));
  stopped.catch(() => {});
  const onSignal = () => {
    stop(onAbort());
    reader.cancel().catch(() => {});
  };
  if (signal?.aborted) onSignal();
  signal?.addEventListener("abort", onSignal, { once: true });
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), stopped]);
      if (done) break;
      if (size + value.length > max) {
        chunks.push(value.subarray(0, max - size));
        size = max;
        truncated = true;
        break;
      }
      chunks.push(value);
      size += value.length;
    }
  } catch (err) {
    if (err instanceof FetchFailed) throw err;
    if (signal?.aborted || (err as Error)?.name === "AbortError" || (err as Error)?.name === "TimeoutError") throw onAbort();
    throw new FetchFailed(`reading the page failed: ${shortError(err)}`);
  } finally {
    signal?.removeEventListener("abort", onSignal);
    if (truncated || signal?.aborted) await reader.cancel().catch(() => {});
    else reader.releaseLock();
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return { body: out, truncated };
}

function shortError(err: unknown): string {
  const e = err as { code?: string; message?: string };
  const msg = (e?.message ?? String(err)).split("\n")[0]!.slice(0, 200);
  return e?.code && !msg.includes(e.code) ? `${e.code}: ${msg}` : msg;
}
