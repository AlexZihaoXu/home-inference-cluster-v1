// Site icons for the source chips (INF-1 r12): GET /api/site-icon?host=…
//
// - Only hosts the user has met: a host must appear in the steps (search results, opened pages) of one of the
//   user's own replies. Anything else is refused without a request, so the endpoint can't be used to make
//   this server (or a node) fetch arbitrary hosts.
// - Fetched the same safe way as open_page (proxiedSafeFetch: the node's web proxy when one is configured,
//   else this server's own connection pinned to checked public addresses), with small limits.
// - Raster images only, judged by their bytes (PNG, ICO, GIF, JPEG, WebP); never SVG or HTML. The response
//   carries the sniffed type, never the site's.
// - Icons and failures are remembered in memory (failures for a day), and one host is fetched once at a time.

import { BlockedError, checkUrl } from "./safe-fetch.ts";

export type IconFetch = (url: string) => Promise<{ status: number; body: Uint8Array; truncated: boolean }>;

export interface SiteIcon {
  mime: string;
  body: Uint8Array;
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** The image type from the first bytes, or null (SVG, HTML, text and anything else are not icons here). */
export function sniffIcon(b: Uint8Array): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && ascii(b, 1, 4) === "PNG") return "image/png";
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0 && b[4]! + b[5]! > 0) return "image/x-icon";
  if (ascii(b, 0, 4) === "GIF8") return "image/gif";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "image/webp";
  return null;
}

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "or", "ne", "go", "gob", "nic"]);

/** The part of a host that names the site ("en.wikipedia.org" → "wikipedia.org", "www.bbc.co.uk" → "bbc.co.uk"). */
export function registrableHost(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  const tld = parts[parts.length - 1]!;
  const sld = parts[parts.length - 2]!;
  const n = tld.length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2;
  return parts.slice(-n).join(".");
}

/** A valid public host name (or throws BlockedError): what the browser sends, normalized. */
export function checkHost(raw: string): string {
  const host = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!host || host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) throw new BlockedError("not a host name");
  return checkUrl(`https://${host}/`).hostname;
}

/** Where to look, in order: the host's /favicon.ico, the registrable domain's, then the host's touch icon. */
export function iconCandidates(host: string): string[] {
  const reg = registrableHost(host);
  const out = [`https://${host}/favicon.ico`];
  if (reg !== host) out.push(`https://${reg}/favicon.ico`);
  out.push(`https://${host}/apple-touch-icon.png`);
  return out;
}

export interface SiteIconsOptions {
  fetch: IconFetch;
  now?: () => number;
  /** How long a host without an icon is remembered. */
  failMs?: number;
  /** How many hosts are kept (icons and failures). */
  max?: number;
  /** Fetches at the same time, over all hosts. */
  parallel?: number;
}

type Entry = { icon: SiteIcon | null; at: number };

export class SiteIcons {
  private readonly cache = new Map<string, Entry>();
  private readonly pending = new Map<string, Promise<SiteIcon | null>>();
  private running = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly opt: SiteIconsOptions) {}

  private now() {
    return (this.opt.now ?? Date.now)();
  }

  /** The icon of an already checked host (see checkHost and the host rule above), or null if it has none. */
  async get(host: string): Promise<SiteIcon | null> {
    const hit = this.cache.get(host);
    if (hit && (hit.icon || this.now() - hit.at < (this.opt.failMs ?? 86_400_000))) {
      this.cache.delete(host); // most recently used last
      this.cache.set(host, hit);
      return hit.icon;
    }
    let p = this.pending.get(host);
    if (!p) {
      p = this.load(host).finally(() => this.pending.delete(host));
      this.pending.set(host, p);
    }
    return p;
  }

  private async load(host: string): Promise<SiteIcon | null> {
    let icon: SiteIcon | null = null;
    for (const url of iconCandidates(host)) {
      icon = await this.slot(() => this.try(url));
      if (icon) break;
    }
    this.cache.set(host, { icon, at: this.now() });
    while (this.cache.size > (this.opt.max ?? 500)) this.cache.delete(this.cache.keys().next().value!);
    return icon;
  }

  private async try(url: string): Promise<SiteIcon | null> {
    try {
      const r = await this.opt.fetch(url);
      if (r.status < 200 || r.status >= 300 || r.truncated) return null;
      const mime = sniffIcon(r.body);
      return mime ? { mime, body: r.body } : null;
    } catch {
      return null;
    }
  }

  private async slot<T>(f: () => Promise<T>): Promise<T> {
    if (this.running >= (this.opt.parallel ?? 4)) await new Promise<void>((go) => this.queue.push(go));
    this.running++;
    try {
      return await f();
    } finally {
      this.running--;
      this.queue.shift()?.();
    }
  }
}

/** Whether `host` is the host of one of the http(s) URLs in a text (a reply's stored steps). */
export function mentionsHost(text: string, host: string): boolean {
  for (const m of text.matchAll(/https?:\/\/([^/?#"\s\\:]+)/gi)) if (m[1]!.toLowerCase().replace(/\.$/, "") === host) return true;
  return false;
}
