// A page whose site turns our own reader away, read through one of the search services instead (search.ts: the same ones, also
// without an account): they answer with their own copy of it, so it may be older than the page. The service learns which page is
// read, so that is only for pages it could have found itself: those of search results, never a link of the person's (tools.ts).
// Neither the address nor an error that may hold it goes to the log.

import { capMarkdown } from "./extract.ts";
import { callMcpTool, EXA_MCP_URL, KEENABLE_MCP_URL, PARALLEL_MCP_URL, SearchError } from "./search.ts";

export interface PageCopy {
  title: string;
  markdown: string;
  /** Of what the service sent. */
  fullChars: number;
  cut: boolean;
  /** The service: "Keenable". */
  from: string;
  /** The day the copy was made, if the service says it. */
  made: string | null;
}

export interface CopyReader {
  /** Null: none of them has it. */
  read(url: string, signal?: AbortSignal): Promise<PageCopy | null>;
}

interface Options { fetch?: typeof fetch; exaKey?: string; timeoutMs?: number; now?: () => number; log?: (line: string) => void }
interface Got { title: string; text: string; cut?: boolean; made?: string | null }
interface Service { name: string; url: string; call: (url: string) => { name: string; arguments: Record<string, unknown> }; parse: (reply: string) => Got | null }

/** A little more than is shown, so that it's seen when a page is longer. */
const ASK_CHARS = 21_000;
/** Shorter than this it's "Access denied" or an empty frame, not the page. */
const LEAST_CHARS = 200;
const TIMEOUT_MS = 20_000;
/** A service that has had enough requests is left alone for so long. */
const REST_MS = 5 * 60_000;

/** Lines such as "Title: …" up to the first empty line after them, and what follows. */
function headed(reply: string): { head: string; text: string } | null {
  const at = reply.search(/^(?:Title: |# )/m);
  if (at < 0) return null;
  const end = reply.indexOf("\n\n", at);
  return end < 0 ? null : { head: reply.slice(at, end), text: reply.slice(end + 2) };
}

export function parseKeenable(reply: string): Got | null {
  const h = headed(reply);
  return h && { title: /^Title: (.*)/m.exec(h.head)?.[1] ?? "", text: h.text, cut: /^Truncated: (?:true|yes)/im.test(h.head) };
}
export function parseExa(reply: string): Got | null {
  const h = headed(reply);
  return h && { title: /^# (.*)/m.exec(h.head)?.[1] ?? "", text: h.text };
}
export function parseParallel(reply: string): Got | null {
  let r: Record<string, unknown> | undefined;
  try {
    r = (JSON.parse(reply) as { results?: Array<Record<string, unknown>> } | null)?.results?.[0];
  } catch {
    return null;
  }
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  return r && s(r.full_content) ? { title: s(r.title), text: s(r.full_content), made: /^\d{4}-\d\d-\d\d/.exec(s(r.acquired_at))?.[0] ?? null } : null;
}

/** Asks one service after the other. Keenable first: it had the most pages when we tried them, and searches go to Parallel first. */
export class PageCopies implements CopyReader {
  private readonly rests = new Map<string, number>();
  private readonly services: Service[];
  constructor(private readonly opt: Options = {}) {
    const key = opt.exaKey ? `&exaApiKey=${encodeURIComponent(opt.exaKey)}` : "";
    this.services = [
      { name: "Keenable", url: KEENABLE_MCP_URL, call: (u) => ({ name: "fetch_page_content", arguments: { urls: [u], max_chars: ASK_CHARS } }), parse: parseKeenable },
      { name: "Parallel", url: PARALLEL_MCP_URL, call: (u) => ({ name: "web_fetch", arguments: { urls: [u], objective: "Read the whole page", full_content: true } }), parse: parseParallel },
      { name: "Exa", url: `${EXA_MCP_URL}?tools=web_fetch_exa${key}`, call: (u) => ({ name: "web_fetch_exa", arguments: { urls: [u], maxCharacters: ASK_CHARS } }), parse: parseExa },
    ];
  }

  async read(url: string, signal?: AbortSignal): Promise<PageCopy | null> {
    const now = this.opt.now ?? Date.now;
    for (const s of this.services) {
      if (signal?.aborted) return null;
      if ((this.rests.get(s.name) ?? 0) > now()) continue;
      let why = "nothing to read";
      try {
        const got = s.parse(await callMcpTool(s.name, s.url, s.call(url), { signal, timeoutMs: this.opt.timeoutMs ?? TIMEOUT_MS, fetch: this.opt.fetch }));
        const text = got?.text.trim() ?? "";
        if (got && text.length >= LEAST_CHARS) {
          const page = capMarkdown(got.title.replace(/\s+/g, " ").trim().slice(0, 300), text);
          return { ...page, cut: page.cut || !!got.cut, from: s.name, made: got.made ?? null };
        }
      } catch (err) {
        const kind = err instanceof SearchError ? err.kind : "failed";
        if (kind === "rate_limited") this.rests.set(s.name, now() + REST_MS);
        why = kind.replace("_", "-");
      }
      if (!signal?.aborted) (this.opt.log ?? console.log)(`open_page: no copy from ${s.name} (${why})`);
    }
    return null;
  }
}
