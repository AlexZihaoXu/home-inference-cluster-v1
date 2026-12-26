// Copied from vercel/ai-elements@3f8282d packages/elements/src/conversation.tsx
// (registry sha256 ac2589ea88b2a231…, Apache-2.0, see ./LICENSE).
// Changes: import paths; ConversationEmptyState, ConversationDownload and the `ai` UIMessage type removed;
// the scroll button restyled; `initial` scroll is instant, and so is the one of a page that is behind (lib/behind.ts); soft fades at the top and bottom edge (EdgeFades);
// it never moves sideways, what is wider scrolls in its own box; at its end it stays there when its box gets smaller or larger (StaysAtEnd).

import { Button } from "@/components/ui/button";
import { useBehind } from "@/lib/behind";
import { cn } from "@/lib/utils";
import { ArrowDownIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { useCallback, useEffect, useRef } from "react";
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom";

export type ConversationProps = ComponentProps<typeof StickToBottom>;

export const Conversation = ({ className, children, resize = "smooth", ...props }: ConversationProps) => (
  <StickToBottom
    className={cn("relative flex-1 overflow-y-hidden", className)}
    initial="instant"
    role="log"
    {...props}
    resize={useBehind() ? "instant" : resize}
  >
    {(context) => (
      <>
        {typeof children === "function" ? children(context) : children}
        <EdgeFades />
        <StaysAtEnd />
      </>
    )}
  </StickToBottom>
);

/** Whoever is at the end stays there when the view gets lower or higher: with what unfolds below it, or a phone's keyboard. The library only
 * looks at how high the content is, and a view that gets higher would count as scrolled up, so what comes next wouldn't be seen. */
function StaysAtEnd() {
  const { scrollRef, state } = useStickToBottomContext();
  useEffect(() => {
    if (!scrollRef.current) return;
    const size = new ResizeObserver(() => {
      if (!state.isAtBottom) return;
      state.scrollTop = state.calculatedTargetScrollTop;
      // So the library doesn't look at the scroll event of it, which comes in this frame or the next one.
      state.resizeDifference ||= 1;
      requestAnimationFrame(() => setTimeout(() => {
        if (state.resizeDifference === 1) state.resizeDifference = 0;
      }, 1));
    });
    size.observe(scrollRef.current);
    return () => size.disconnect();
  }, [scrollRef, state]);
  return null;
}

/** Pixels of hidden text over which a fade comes in fully, so it never pops in or out. */
const FADE_IN_PX = 32;

/** Text fades out at the edges of the scroll area instead of being cut off, only where there is more to scroll to.
 * Set directly on scroll, without rendering. They stop short of the scrollbar (right-3). */
function EdgeFades() {
  const { scrollRef, contentRef } = useStickToBottomContext();
  const top = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const above = el.scrollTop;
      const below = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (top.current) top.current.style.opacity = String(Math.min(1, Math.max(0, above / FADE_IN_PX)));
      if (bottom.current) bottom.current.style.opacity = String(Math.min(1, Math.max(0, below / FADE_IN_PX)));
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const size = new ResizeObserver(update);
    size.observe(el);
    if (contentRef.current) size.observe(contentRef.current);
    return () => {
      el.removeEventListener("scroll", update);
      size.disconnect();
    };
  }, [scrollRef, contentRef]);
  return (
    <>
      <div ref={top} aria-hidden style={{ opacity: 0 }} className="pointer-events-none absolute top-0 right-3 left-0 h-10 bg-linear-to-b from-background to-transparent" />
      <div ref={bottom} aria-hidden style={{ opacity: 0 }} className="pointer-events-none absolute right-3 bottom-0 left-0 h-14 bg-linear-to-t from-background to-transparent" />
    </>
  );
}

export type ConversationContentProps = ComponentProps<typeof StickToBottom.Content>;

export const ConversationContent = ({ className, scrollClassName, ...props }: ConversationContentProps) => (
  <StickToBottom.Content className={cn("flex flex-col gap-8 p-4", className)} scrollClassName={cn("overflow-x-hidden overflow-y-auto", scrollClassName)} {...props} />
);

export type ConversationScrollButtonProps = ComponentProps<typeof Button>;

export const ConversationScrollButton = ({ className, ...props }: ConversationScrollButtonProps) => {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();

  const handleScrollToBottom = useCallback(() => {
    scrollToBottom();
  }, [scrollToBottom]);

  return (
    !isAtBottom && (
      <Button
        className={cn(
          "absolute bottom-4 left-[50%] z-10 translate-x-[-50%] rounded-full bg-background shadow-md hover:bg-muted",
          className,
        )}
        onClick={handleScrollToBottom}
        size="icon"
        type="button"
        variant="outline"
        aria-label="Scroll to the bottom"
        {...props}
      >
        <ArrowDownIcon className="size-4" />
      </Button>
    )
  );
};
