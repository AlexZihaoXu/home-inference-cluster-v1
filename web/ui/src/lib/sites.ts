// Sites and sources for the source chips (INF-1 r12). No React here, so it can be tested with bun test.
// - siteName: a site's short name ("Wikipedia", "GitHub", "OpenAI"), not its host.
// - registrable: the part of a host that names the site ("en.wikipedia.org" → "wikipedia.org").
// - sourceIndex: finds the source a link in an answer points at: exact first, then the same host and path
//   when that names exactly one source (answers often drop a tracking query such as "?source=newscura").

import type { Source } from "./api";

/** Query parameters that only track where a click came from. Ignored when comparing links (display only). */
const TRACKING = /^(utm_[a-z_]+|source|ref|ref_src|ref_url|email_hash|gclid|gclsrc|dclid|fbclid|msclkid|mc_cid|mc_eid|igshid|si|spm|cmpid|ocid|_rsc|_ga|_gl|yclid|twclid|share|sharesource|output|amp)$/i;

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

/** A link without its #fragment, tracking parameters, "www." and trailing slash: for comparing links. */
export function linkId(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url.trim();
  }
  const keep = [...u.searchParams].filter(([k]) => !TRACKING.test(k));
  keep.sort(([a], [b]) => a.localeCompare(b));
  const q = keep.length ? `?${new URLSearchParams(keep).toString()}` : "";
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  return `${host}${u.pathname.replace(/\/+$/, "") || ""}${q}`;
}

/** Host and path only. */
const pathId = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url.trim();
  }
};

/** Find a link's source. Exact (tracking parameters aside) first, then host + path when exactly one page has it. */
export function sourceIndex(sources: Iterable<Source>): (href: string | undefined | null) => Source | null {
  const exact = new Map<string, Source>();
  const byPath = new Map<string, Source[]>();
  for (const s of sources) {
    const id = linkId(s.url);
    if (exact.has(id)) continue; // the same page twice (different tracking queries)
    exact.set(id, s);
    const p = pathId(s.url);
    byPath.set(p, [...(byPath.get(p) ?? []), s]);
  }
  return (href) => {
    if (!href || !/^https?:\/\//i.test(href)) return null;
    const hit = exact.get(linkId(href));
    if (hit) return hit;
    const same = byPath.get(pathId(href));
    return same && same.length === 1 ? same[0]! : null;
  };
}

// Second-level labels under a country code that aren't the site's name ("bbc.co.uk", "abc.net.au").
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "ac", "edu", "ne", "or", "go", "gv", "mil", "nic"]);

/** The registrable part of a host: "en.wikipedia.org" → "wikipedia.org", "www.bbc.co.uk" → "bbc.co.uk". */
export function registrable(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const tld = labels[labels.length - 1]!;
  const second = labels[labels.length - 2]!;
  const n = tld.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-n).join(".");
}

/** Names of common sites, by registrable domain, or by full host where a subdomain is its own site. */
/** Common sites by host (or registrable domain): their short names. */
export const NAMES_TABLE: Readonly<Record<string, string>> = {
  "wikipedia.org": "Wikipedia", "wikimedia.org": "Wikimedia", "wiktionary.org": "Wiktionary",
  "github.com": "GitHub", "github.io": "GitHub Pages", "gitlab.com": "GitLab", "githubusercontent.com": "GitHub",
  "npr.org": "NPR", "developer.mozilla.org": "MDN", "mozilla.org": "Mozilla",
  "openai.com": "OpenAI", "help.openai.com": "OpenAI Help", "chatgpt.com": "ChatGPT", "learn.chatgpt.com": "ChatGPT Learn",
  "anthropic.com": "Anthropic", "claude.ai": "Claude",
  "apple.com": "Apple", "microsoft.com": "Microsoft", "learn.microsoft.com": "Microsoft Learn", "google.com": "Google",
  "blog.google": "Google", "developers.google.com": "Google Developers", "support.google.com": "Google Help",
  "amazon.com": "Amazon", "amazon.ca": "Amazon", "aws.amazon.com": "AWS", "meta.com": "Meta", "nvidia.com": "NVIDIA",
  "amd.com": "AMD", "intel.com": "Intel", "samsung.com": "Samsung",
  "youtube.com": "YouTube", "youtu.be": "YouTube", "reddit.com": "Reddit", "x.com": "X", "twitter.com": "X",
  "facebook.com": "Facebook", "instagram.com": "Instagram", "linkedin.com": "LinkedIn", "medium.com": "Medium",
  "substack.com": "Substack", "stackoverflow.com": "Stack Overflow", "stackexchange.com": "Stack Exchange",
  "news.ycombinator.com": "Hacker News", "ycombinator.com": "Y Combinator",
  "huggingface.co": "Hugging Face", "arxiv.org": "arXiv", "nature.com": "Nature", "sciencedirect.com": "ScienceDirect",
  "nytimes.com": "The New York Times", "washingtonpost.com": "The Washington Post", "wsj.com": "WSJ",
  "theguardian.com": "The Guardian", "bbc.com": "BBC", "bbc.co.uk": "BBC", "cnn.com": "CNN", "reuters.com": "Reuters",
  "apnews.com": "AP News", "bloomberg.com": "Bloomberg", "cnbc.com": "CNBC", "ft.com": "Financial Times",
  "economist.com": "The Economist", "cbc.ca": "CBC", "theglobeandmail.com": "The Globe and Mail", "thestar.com": "Toronto Star",
  "theverge.com": "The Verge", "arstechnica.com": "Ars Technica", "wired.com": "WIRED", "techcrunch.com": "TechCrunch",
  "engadget.com": "Engadget", "zdnet.com": "ZDNET", "cnet.com": "CNET", "tomshardware.com": "Tom's Hardware",
  "anandtech.com": "AnandTech", "techpowerup.com": "TechPowerUp", "tweaktown.com": "TweakTown", "9to5mac.com": "9to5Mac",
  "macrumors.com": "MacRumors", "theregister.com": "The Register", "phoronix.com": "Phoronix", "servethehome.com": "ServeTheHome",
  "pcpartpicker.com": "PCPartPicker", "newegg.com": "Newegg", "newegg.ca": "Newegg", "bestbuy.com": "Best Buy",
  "bestbuy.ca": "Best Buy", "canadacomputers.com": "Canada Computers", "memoryexpress.com": "Memory Express",
  "crucial.com": "Crucial", "kingston.com": "Kingston",
  "npmjs.com": "npm", "pypi.org": "PyPI", "python.org": "Python", "docs.python.org": "Python docs", "rust-lang.org": "Rust",
  "go.dev": "Go", "nodejs.org": "Node.js", "bun.sh": "Bun", "bun.com": "Bun", "react.dev": "React", "vercel.com": "Vercel",
  "readthedocs.io": "Read the Docs", "docker.com": "Docker", "kubernetes.io": "Kubernetes", "cloudflare.com": "Cloudflare",
  "weather.gc.ca": "Environment Canada", "canada.ca": "Government of Canada", "ontario.ca": "Ontario", "toronto.ca": "City of Toronto",
  "imdb.com": "IMDb", "espn.com": "ESPN", "investopedia.com": "Investopedia", "britannica.com": "Britannica",
};

/** Letters and digits only, lower case: for comparing names with hosts ("Hugging Face" ~ "huggingface.co"). */
const squash = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

/** Does this text name the site at `host` ("NPR" for npr.org, "Hugging Face" for huggingface.co, "MDN")? */
export function namesSite(text: string, host: string): boolean {
  const t = text.trim();
  if (!t || t.length > 32 || t.split(/\s+/).length > 4) return false;
  const known = NAMES_TABLE[host] ?? NAMES_TABLE[host.replace(/^www\./, "")] ?? NAMES_TABLE[registrable(host)];
  if (known && squash(known) === squash(t)) return true;
  const st = squash(t);
  if (st.length < 2) return false;
  if (st === squash(host) || st === squash(registrable(host))) return true; // "vdf.ai"
  const main = registrable(host).split(".")[0]!;
  // The name is the site's main label, maybe with "The" or a short suffix ("The Verge", "Apple Newsroom").
  const bare = squash(t.replace(/^the\s+/i, ""));
  return main.length >= 2 && (bare === main || (bare.startsWith(main) && bare.length - main.length <= 10));
}

/** The site's name from a page title's last part ("… | OpenAI Help Center", "… - Apple"), if it names the site. */
function nameFromTitle(title: string | undefined, host: string): string | null {
  if (!title) return null;
  const m = /\s[|–—-]\s([^|–—-]{2,40})$/.exec(title.trim());
  const tail = m?.[1]?.trim();
  return tail && namesSite(tail, host) ? tail : null;
}

/**
 * A site's short name: the table of common sites, else the site's name at the end of the page's title,
 * else the link's text when it names the site, else the registrable domain ("tweaktown.com").
 */
export function siteName(url: string, hint: { title?: string; text?: string } = {}): string {
  const host = hostOf(url);
  if (!host) return url;
  const bare = host.replace(/^www\./, "");
  const known = NAMES_TABLE[bare] ?? NAMES_TABLE[registrable(bare)];
  if (known) return known;
  const fromTitle = nameFromTitle(hint.title, bare);
  if (fromTitle) return fromTitle;
  if (hint.text && namesSite(hint.text, bare)) return hint.text.trim();
  return registrable(bare);
}

/** The letter for a site's round mark: the first letter of its name ("W" for Wikipedia, not "E" for en.). */
export function siteLetter(name: string): string {
  const m = /[\p{L}\p{N}]/u.exec(name.replace(/^the\s+/i, ""));
  return (m?.[0] ?? "?").toUpperCase();
}

/** A search snippet as plain text for the source card: no Markdown emphasis, headings, code ticks or table rules. */
export function plainSnippet(s: string): string {
  return s
    .replace(/\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?/g, " ") // a table's separator row
    .replace(/(^|\n)\s{0,3}#{1,6}\s+/g, "$1")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/(^|\s)[*•-]\s+/g, "$1") // list bullets, also run into one line
    .replace(/\s*\|\s*(\|\s*)+/g, " | ")
    .replace(/\s+/g, " ")
    .trim();
}
