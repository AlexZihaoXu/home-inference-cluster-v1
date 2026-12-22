// Copied from vercel/ai-elements@3f8282d packages/elements/src/message.tsx
// (registry sha256 db7d416e1515b8e3…, Apache-2.0, see ./LICENSE).
// Changes (safety review F2/F4): Streamdown from "streamdown/core" (no raw HTML), only the code plugin,
// hardened rehype plugins (no remote images, http(s)/mailto links only), link-safety dialog on, and no
// copy/download controls. MessageAction, the MessageBranch* parts (our versions come from the server)
// and MessageToolbar were removed; the `ai` UIMessage type is replaced by a local role type.
// INF-1 smooth streaming: MessageResponse takes a `fade` source and renders blocks through FadeBlock.

import { FadeBlock, FadeContext, type FadeContextValue, type FadeSource } from "@/components/FadeBlock";
import { animateLetters } from "@/lib/smooth";
import { cn } from "@/lib/utils";
import { createCodePlugin } from "@streamdown/code";
import type { ComponentProps, HTMLAttributes } from "react";
import { memo, useLayoutEffect, useMemo, useRef } from "react";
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
      "group-[.is-user]:w-fit group-[.is-user]:max-w-[min(70ch,85%)] group-[.is-user]:rounded-3xl group-[.is-user]:bg-bubble group-[.is-user]:px-4 group-[.is-user]:py-2.5 group-[.is-user]:text-foreground",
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

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };
const textOf = (n: HastNode): string => (n.type === "text" ? (n.value ?? "") : (n.children ?? []).map(textOf).join(""));

/** Short table cells ("Alpha-7B", "2025-03", "KV heads") don't wrap: a squeezed table otherwise breaks
 * them at the hyphen or space. Longer text still wraps; a table too wide for the column scrolls sideways. */
function keepShortCellsWhole() {
  const walk = (n: HastNode) => {
    if ((n.tagName === "td" || n.tagName === "th") && textOf(n).trim().length <= 20) {
      const cls = n.properties?.className;
      n.properties = { ...n.properties, className: [...(Array.isArray(cls) ? cls : cls ? [cls] : []), "cell-nowrap"] };
    }
    n.children?.forEach(walk);
  };
  return (tree: HastNode) => walk(tree);
}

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
  keepShortCellsWhole,
] as ComponentProps<typeof Streamdown>["rehypePlugins"];

// github-light-default for both slots (light only): every code token is >= 4.5:1 on the white code
// background, unlike github-light (#e36209 at 3.5:1). Measured against the theme files (INF-1 log).
const code = createCodePlugin({ themes: ["github-light-default", "github-light-default"] });
const streamdownPlugins = { code };

export type MessageResponseProps = ComponentProps<typeof Streamdown> & {
  /** Fade in the newest letters (smooth streaming); null for text that doesn't animate. */
  fade?: FadeSource | null;
};

const linkSafety = { enabled: true };

export const MessageResponse = memo(
  ({ className, fade = null, ...props }: MessageResponseProps) => {
    // Stable per clock and offset: a new context value would re-render every block.
    const clock = fade?.clock ?? null;
    const offset = fade?.offset ?? 0;
    const value = useMemo<FadeContextValue | null>(() => (clock ? { clock, offset, lengths: [] } : null), [clock, offset]);
    // After each render, start the fade of letters that just got their element.
    const box = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      const md = box.current?.firstElementChild;
      if (clock && md) animateLetters(md, clock);
    });
    // The wrapper, provider and FadeBlock are always there, so a reply that stops animating isn't
    // remounted. The wrapper takes no box (display: contents).
    return (
      <div ref={box} className="contents">
        <FadeContext.Provider value={value}>
          <Streamdown
            className={cn("markdown size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}
            plugins={streamdownPlugins}
            rehypePlugins={hardenedRehypePlugins}
            controls={false}
            linkSafety={linkSafety}
            BlockComponent={FadeBlock}
            {...props}
          />
        </FadeContext.Provider>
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
