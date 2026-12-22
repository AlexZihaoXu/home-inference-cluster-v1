// Source chips (INF-1 r11, r12), like ChatGPT's. The model cites by source number ("[S3]", lib/citations); each
// run of markers shows as a small pill with the site's name ("OpenAI +1"). Hovering, clicking or tapping the
// chip opens a card listing its pages (site, title, date, snippet); a page in the card opens straight in a new
// tab, since the card already shows where it goes. Normal links stay links (except an older reply's site-name
// links, see lib/citations).
//
// The sources come through SourcesContext (per reply, by URL) and SourceIdsContext (by number), so a text part
// rendered anywhere (widgets too) works.

import type { Source } from "@/lib/api";
import { linkGroupSources, markerSources } from "@/lib/citations";
import { hostOf, plainSnippet, siteLetter, siteName, sourceIndex } from "@/lib/sites";
import { cn } from "@/lib/utils";
import { HoverCard } from "radix-ui";
import { createContext, type ReactNode, useContext, useRef, useState } from "react";
import { ScrollFade } from "./ScrollFade";

/** The reply's sources by URL (see sourceKey). Kept stable for other renderers (widgets). */
export type SourceMap = ReadonlyMap<string, Source>;
export const SourcesContext = createContext<SourceMap | null>(null);
export const sourceKey = (url: string) => url.replace(/#.*$/, "").replace(/\/$/, "");

// One finder per source map: exact match first, then host + path (lib/sites sourceIndex).
const finders = new WeakMap<SourceMap, (href: string | undefined | null) => Source | null>();
function finderFor(map: SourceMap) {
  let f = finders.get(map);
  if (!f) finders.set(map, (f = sourceIndex(map.values())));
  return f;
}

export function useSource(href: string | undefined): Source | null {
  const map = useContext(SourcesContext);
  return map && href ? finderFor(map)(href) : null;
}

// Hosts whose icon didn't load in this tab: show the letter at once next time.
const noIcon = new Set<string>();

/** A site's round mark: its icon (/api/site-icon) once loaded, a grey letter until then or without one. */
export function SiteIcon({ url, name, className }: { url: string; name?: string; className?: string }) {
  const host = hostOf(url);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(() => !host || noIcon.has(host));
  return (
    <span aria-hidden className={cn("site-mark", loaded && "site-mark-icon", className)}>
      {!loaded && siteLetter(name ?? siteName(url))}
      {!failed && (
        <img
          src={`/api/site-icon?host=${encodeURIComponent(host)}`}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            // A 1×1 or empty image isn't an icon.
            if ((e.currentTarget.naturalWidth || 0) < 8) {
              noIcon.add(host);
              setFailed(true);
            } else setLoaded(true);
          }}
          onError={() => {
            noIcon.add(host);
            setFailed(true);
          }}
        />
      )}
    </span>
  );
}
/** The older name, kept for callers. */
export const SiteLetter = SiteIcon;

const dateOf = (iso: string | null | undefined) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
};

/** A chip for one or more sources ("OpenAI +1"). `source` and `label` are the r11 form. */
export function SourceChip({ sources, source, label }: { sources?: Source[]; source?: Source; label?: string }) {
  const list = sources ?? (source ? [source] : []);
  const [open, setOpen] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  if (list.length === 0) return null;
  const first = list[0]!;
  const name = siteName(first.url, { title: first.title, text: label });
  const more = list.length - 1;
  return (
    <HoverCard.Root open={open} onOpenChange={setOpen} openDelay={200} closeDelay={150}>
      <HoverCard.Trigger asChild>
        <button
          type="button"
          data-source-chip=""
          className="source-chip"
          aria-label={`Sources: ${list.map((s) => siteName(s.url, { title: s.title })).join(", ")}`}
          aria-expanded={open}
          onClick={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            setOpen(true);
            // From the keyboard, go on into the card's first page.
            window.setTimeout(() => card.current?.querySelector<HTMLAnchorElement>("a")?.focus(), 50);
          }}
        >
          <SiteIcon url={first.url} name={name} />
          <span className="truncate">{name}</span>
          {more > 0 && <span className="source-chip-more">+{more}</span>}
        </button>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          ref={card}
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          onEscapeKeyDown={() => setOpen(false)}
          className="source-card z-50 w-[min(24rem,calc(100vw-2rem))] rounded-xl border bg-popover text-popover-foreground shadow-lg outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <ScrollFade from="from-popover" className="max-h-[min(26rem,60dvh)]">
            <ul className="divide-y px-3.5">
              {list.map((s) => {
                const n = siteName(s.url, { title: s.title });
                const date = dateOf(s.published);
                return (
                  <li key={s.url} className="py-3">
                    <a href={s.url} target="_blank" rel="noopener noreferrer" className="group/src block rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                      <span className="flex items-center gap-2 text-[12px] text-muted-foreground">
                        <SiteIcon url={s.url} name={n} />
                        <span className="truncate">{n}</span>
                      </span>
                      <span className="mt-1.5 line-clamp-2 text-[13px] leading-snug font-semibold group-hover/src:underline">{s.title || hostOf(s.url)}</span>
                      {(date || s.snippet) && (
                        <span className="mt-1 line-clamp-3 text-[12px] leading-[18px] text-muted-foreground">
                          {[date, s.snippet && plainSnippet(s.snippet)].filter(Boolean).join(" — ")}
                        </span>
                      )}
                    </a>
                  </li>
                );
              })}
            </ul>
          </ScrollFade>
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };

/** Source numbers ("S3") → sources, for the model's citation markers: this reply's own first, then earlier ones in the chat. */
export type SourceIds = (id: string) => Source | null | undefined;
export const SourceIdsContext = createContext<SourceIds | null>(null);

/** Whether a reply's sources carry numbers (replies since r12): then a normal link never becomes a chip. */
const numbered = new WeakMap<SourceMap, boolean>();
function hasIds(map: SourceMap): boolean {
  let v = numbered.get(map);
  if (v === undefined) {
    v = [...map.values()].some((s) => !!s.id);
    numbered.set(map, v);
  }
  return v;
}

/**
 * A <source-group> from lib/citations citeMarkers. data-ids: the model's markers, one chip for the known ones
 * (nothing for unknown ones). data-links: an older reply's site-name links, one chip if they're all sources,
 * else the links as written.
 */
export function SourceGroup({ node, children, ...rest }: { node?: HastNode; children?: ReactNode; "data-ids"?: string; "data-links"?: string; "data-start"?: string }) {
  const map = useContext(SourcesContext);
  const byId = useContext(SourceIdsContext);
  const start = rest["data-start"] !== undefined ? "" : undefined;
  if (rest["data-ids"] !== undefined) {
    const list = byId ? markerSources(rest["data-ids"].split(","), byId) : [];
    if (list.length === 0) return null;
    return (
      <span className="source-group" data-start={start}>
        <SourceChip sources={list} />
      </span>
    );
  }
  const list = map && !hasIds(map) ? linkGroupSources(node?.children ?? [], finderFor(map)) : null;
  if (!list) return <>{children}</>;
  return (
    <span className="source-group" data-start={start}>
      <SourceChip sources={list} />
    </span>
  );
}

/** The text of a link's children. */
export function textOfChildren(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(textOfChildren).join("");
  if (children && typeof children === "object" && "props" in children) return textOfChildren((children as { props: { children?: ReactNode } }).props.children);
  return "";
}
