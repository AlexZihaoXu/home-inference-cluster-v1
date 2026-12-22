// Source chips (INF-1 r11), like ChatGPT's: a link in an answer that points at one of the reply's sources
// shows as a small pill with the site's name after the sentence, table or list it backs. Hovering opens a
// card with the page's title, date and snippet; a click goes through the link dialog like any link.
// The sources come through SourcesContext (per reply), so a text part rendered anywhere (widgets too) works.

import { type Source } from "@/lib/api";
import { hostOf } from "@/lib/steps";
import { cn } from "@/lib/utils";
import { HoverCard } from "radix-ui";
import { createContext, type ReactNode, useContext } from "react";
import { openLinkDialog } from "./LinkDialog";

/** The reply's sources by URL (without the #fragment). */
export type SourceMap = ReadonlyMap<string, Source>;
export const SourcesContext = createContext<SourceMap | null>(null);
export const sourceKey = (url: string) => url.replace(/#.*$/, "").replace(/\/$/, "");

export function useSource(href: string | undefined): Source | null {
  const map = useContext(SourcesContext);
  if (!map || !href) return null;
  return map.get(sourceKey(href)) ?? null;
}

/** A round letter for a site (site icons come later). */
export function SiteLetter({ url, className }: { url: string; className?: string }) {
  const letter = (hostOf(url).replace(/^www\./, "")[0] ?? "?").toUpperCase();
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-primary text-[8.5px] leading-none font-semibold text-primary-foreground",
        className,
      )}
    >
      {letter}
    </span>
  );
}

const dateOf = (iso: string | null | undefined) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
};

export function SourceChip({ source, label }: { source: Source; label: string }) {
  const host = hostOf(source.url).replace(/^www\./, "");
  const name = label.trim() && label.trim().length <= 24 ? label.trim() : host;
  const date = dateOf(source.published);
  return (
    <HoverCard.Root openDelay={200} closeDelay={120}>
      <HoverCard.Trigger asChild>
        <button
          type="button"
          data-source-chip=""
          className="source-chip"
          aria-label={`Source: ${source.title || host}`}
          onClick={() => openLinkDialog(source.url)}
        >
          <SiteLetter url={source.url} />
          <span className="truncate">{name}</span>
        </button>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 w-[min(20rem,calc(100vw-2rem))] rounded-xl border bg-popover p-3 text-popover-foreground shadow-lg outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
            <SiteLetter url={source.url} />
            <span className="truncate">{host}</span>
          </div>
          <p className="mt-1.5 line-clamp-2 text-[13px] leading-snug font-semibold">{source.title || host}</p>
          {(date || source.snippet) && (
            <p className="mt-1 line-clamp-3 text-[12px] leading-[18px] text-muted-foreground">
              {[date, source.snippet].filter(Boolean).join(" — ")}
            </p>
          )}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}

/** The text of a link's children (the chip's label). */
export function textOfChildren(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(textOfChildren).join("");
  if (children && typeof children === "object" && "props" in children) return textOfChildren((children as { props: { children?: ReactNode } }).props.children);
  return "";
}
