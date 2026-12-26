// Copied from vercel/ai-elements@3f8282d packages/elements/src/message.tsx
// (registry sha256 db7d416e1515b8e3…, Apache-2.0, see ./LICENSE).
// Changes (safety review F2/F4): Streamdown from "streamdown/core" (no raw HTML), only the code plugin,
// hardened rehype plugins (no remote images, http(s)/mailto links only), link-safety dialog on, and no
// copy/download controls. MessageAction, the MessageBranch* parts (our versions come from the server)
// and MessageToolbar were removed; the `ai` UIMessage type is replaced by a local role type.
// INF-1 smooth streaming: MessageResponse takes a `fade` source and renders blocks through FadeBlock.
// Long texts: MessageResponse cuts the text into parts itself (lib/split) and draws them with ../Segments.
// INF-1 r9: math. Formulas are rewritten into one form (lib/math normalizeMath, in ../Segments); the parser and
// KaTeX load on demand (lib/math-loader) and render through lib/rehype-math.
// INF-1 r10: our own copy button on code blocks (works on plain HTTP; inline code gets the floating one
// in ../CopyCode), inline code is focusable, and our own link dialog (../LinkDialog). Code blocks are ../CodeView.

import { MarkdownCode } from "@/components/CodeView";
import type { FadeSource } from "@/components/FadeBlock";
import { LinkDialogRequest } from "@/components/LinkDialog";
import { Segments, SegmentsContext, type SegmentsValue } from "@/components/Segments";
import { SourceGroup } from "@/components/SourceChip";
import { citeMarkers } from "@/lib/citations";
import { codePlugin as code } from "@/lib/code-plugin";
import { Fill } from "@/lib/fill";
import { mathRenderer, subscribeMath } from "@/lib/math-loader";
import { useBox } from "@/lib/box";
import { Splitter } from "@/lib/split";
import { tableCells } from "@/lib/table-cells";
import { cn } from "@/lib/utils";
import type { ComponentProps, HTMLAttributes } from "react";
import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { defaultRehypePlugins, Streamdown } from "streamdown/core";

export type MessageRole = "user" | "assistant";

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: MessageRole;
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      "group flex w-full flex-col gap-2",
      from === "user" ? "is-user ml-auto items-end" : "is-assistant",
      className,
    )}
    {...props}
  />
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({ children, className, ...props }: MessageContentProps) => (
  <div
    className={cn(
      "flex min-w-0 max-w-full flex-col gap-2 text-content",
      "group-[.is-user]:w-fit group-[.is-user]:max-w-[min(70ch,85%)] group-[.is-user]:rounded-[23px] group-[.is-user]:bg-bubble group-[.is-user]:px-4 group-[.is-user]:py-[10px] group-[.is-user]:leading-(--answer-leading) group-[.is-user]:text-foreground",
      "group-[.is-assistant]:w-full group-[.is-assistant]:text-foreground",
      className,
    )}
    {...props}
  >
    {children}
  </div>
);

export type MessageActionsProps = ComponentProps<"div">;

export const MessageActions = ({ className, children, ...props }: MessageActionsProps) => (
  <div className={cn("flex items-center gap-1", className)} {...props}>
    {children}
  </div>
);

// --- Hardened Markdown (safety review F2) ---

const hardenEntry = defaultRehypePlugins.harden;
const hardenFn = Array.isArray(hardenEntry) ? hardenEntry[0] : hardenEntry;

/** sanitize (GitHub schema) → harden with: no images from model output, only http(s)/mailto links. */
export const hardenedRehypePlugins = [
  ...Object.entries(defaultRehypePlugins)
    .filter(([name]) => name !== "harden")
    .map(([, plugin]) => plugin),
  [
    hardenFn,
    {
      // No image matches an empty list: every image is replaced by "[Image blocked]".
      allowedImagePrefixes: [],
      // "*" = any host. rehype-harden refuses protocol-only prefixes such as "https://" (fail-closed:
      // every link was blocked) and would need a defaultOrigin for them. http(s) are always allowed;
      // javascript:, data:, vbscript:, file:, tel: … are blocked; mailto is added here. Checked against
      // rehype-harden itself (INF-1 log, 2026-12-21).
      allowedLinkPrefixes: ["*"],
      allowedProtocols: ["mailto"],
      allowDataImages: false,
    },
  ],
  tableCells,
  citeMarkers,
] as ComponentProps<typeof Streamdown>["rehypePlugins"];

const plainPlugins = { code };
// With math once KaTeX and the math parser are loaded (lib/math-loader, lib/katex-render).
let mathPlugins: { code: typeof code; math: NonNullable<ReturnType<typeof mathRenderer>>["mathPlugin"] } | null = null;
const currentPlugins = () => {
  const r = mathRenderer();
  if (!r) return plainPlugins;
  mathPlugins ??= { code, math: r.mathPlugin };
  return mathPlugins;
};
export interface MessageResponseProps {
  className?: string;
  children: string;
  /** It's still being written. */
  isAnimating?: boolean;
  /** Fade in the newest letters (smooth streaming); null for text that doesn't animate. */
  fade?: FadeSource | null;
  /** Where the reader starts: a long text is drawn from there (lib/fill). */
  from?: "start" | "end";
}

// Our dialog, shown by one LinkDialogHost (App) so it outlives the link (LinkDialog).
const linkSafety = { enabled: true, renderModal: (p: ComponentProps<typeof LinkDialogRequest>) => <LinkDialogRequest {...p} /> };

// Citations: the model's markers ("[S3]", lib/citations citeMarkers), shown as source chips (SourceChip).
const markdownComponents = { code: MarkdownCode, "source-group": SourceGroup } as ComponentProps<typeof Streamdown>["components"];

// Streamdown gets its settings, not the text: Segments draws that, from the context.
const oneBlock = () => ["-"];

export const MessageResponse = memo(
  ({ className, fade = null, isAnimating = false, from = "start", children }: MessageResponseProps) => {
    const splitter = useRef<Splitter | null>(null);
    splitter.current ??= new Splitter();
    const cut = splitter.current;
    const groups = useMemo(() => cut.update(children, !!fade), [cut, children]); // eslint-disable-line react-hooks/exhaustive-deps
    const [fill] = useState(() => Fill.of(children, from));
    const plugins = useSyncExternalStore(subscribeMath, currentPlugins);
    const clock = fade?.clock ?? null;
    const offset = fade?.offset ?? 0;
    const page = useRef<HTMLDivElement>(null);
    const value = useMemo<SegmentsValue>(
      () => ({ groups, definitions: cut.definitions, clock, offset, live: isAnimating, math: plugins !== plainPlugins, fill, page }),
      [groups, cut, clock, offset, isAnimating, plugins, fill],
    );
    const box = useBox(value);
    useLayoutEffect(() => {
      const md = page.current?.firstElementChild;
      if (!fill || !(md instanceof HTMLElement)) return;
      fill.begin(md, groups);
      return () => fill.end();
    }, [fill]); // eslint-disable-line react-hooks/exhaustive-deps
    // The wrapper and provider are always there, so a reply that stops animating isn't remounted. The wrapper takes
    // no box (display: contents).
    return (
      <div ref={page} className="contents">
        <SegmentsContext.Provider value={box}>
          <Streamdown
            className={cn("markdown size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}
            plugins={plugins}
            rehypePlugins={hardenedRehypePlugins}
            controls={false}
            linkSafety={linkSafety}
            components={markdownComponents}
            parseIncompleteMarkdown={false}
            parseMarkdownIntoBlocksFn={oneBlock}
            BlockComponent={Segments}
          >
            -
          </Streamdown>
        </SegmentsContext.Provider>
      </div>
    );
  },
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children &&
    nextProps.isAnimating === prevProps.isAnimating &&
    prevProps.fade?.clock === nextProps.fade?.clock &&
    prevProps.fade?.offset === nextProps.fade?.offset,
);

MessageResponse.displayName = "MessageResponse";
