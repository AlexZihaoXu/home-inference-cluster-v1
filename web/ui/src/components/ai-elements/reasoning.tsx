// Copied from vercel/ai-elements@3f8282d packages/elements/src/reasoning.tsx
// (registry sha256 f2047dec91f18c92…, Apache-2.0, see ./LICENSE).
// Changes for INF-1: open while thinking, then collapse at once when the answer starts (no 1 s delay);
// "Thought for N s" from the server's measured time; while thinking the content has a max height and
// sticks to the bottom unless the reader scrolls up (the pattern from assistant-ui's MIT reasoning.tsx),
// gliding to each new line, and new letters fade in (smooth streaming);
// `Shimmer` (motion) replaced by a CSS shimmer; hardened Streamdown from ./message; import paths.
// INF-1 r8: the trigger is a row like the tool steps (same size, height, chevron). While thinking streams, a
// click switches between a short and a tall box instead of closing it; both are never the full text. Only the
// tall one can be scrolled: the short one always shows the newest line. (lib/use-live-fold.ts, lib/use-follow-end.ts)

import { BrainIcon } from "@/components/icons/BrainIcon";
import type { FadeSource } from "@/components/FadeBlock";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { CAP, FOLD, ROW, RowChevron } from "@/components/WebSteps";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { createContext, memo, useContext, useLayoutEffect, useMemo, useRef } from "react";
import { seconds } from "@/lib/timeline";
import { boxLooks, useFollowEnd } from "@/lib/use-follow-end";
import { useLiveFold } from "@/lib/use-live-fold";
import { MessageResponse } from "./message";

interface ReasoningContextValue {
  isStreaming: boolean;
  /** Show the content in its small scrolling box (while streaming, and while folding after it). */
  boxed: boolean;
  /** The reader made the streaming box tall. */
  tall: boolean;
  box: RefObject<HTMLDivElement | null>;
  heightBefore: RefObject<number | null>;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  durationMs: number | null;
}

const ReasoningContext = createContext<ReasoningContextValue | null>(null);

export const useReasoning = () => {
  const context = useContext(ReasoningContext);
  if (!context) {
    throw new Error("Reasoning components must be used within Reasoning");
  }
  return context;
};

export type ReasoningProps = ComponentProps<typeof Collapsible> & {
  /** True while the model is thinking (before the answer starts). */
  isStreaming?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Thinking time measured by the server. */
  durationMs?: number | null;
};

export const Reasoning = memo(
  ({ className, isStreaming = false, open, defaultOpen, onOpenChange, durationMs = null, children, ...props }: ReasoningProps) => {
    const box = useRef<HTMLDivElement>(null);
    /** The box's height before the last switch, where its transition starts. */
    const heightBefore = useRef<number | null>(null);
    // While thinking streams the block never closes, and folds once it ends (the answer started or the run ended).
    const { isOpen, boxed, tall, setIsOpen, onOpenChange: toggle } = useLiveFold(isStreaming, { open, defaultOpen, onOpenChange, beforeSwitch: () => (heightBefore.current = box.current?.offsetHeight ?? null) });

    const contextValue = useMemo(
      () => ({ durationMs, isOpen, isStreaming, boxed, tall, box, heightBefore, setIsOpen }),
      [durationMs, isOpen, isStreaming, setIsOpen, boxed, tall],
    );

    return (
      <ReasoningContext.Provider value={contextValue}>
        <Collapsible className={cn("not-prose min-w-0", className)} onOpenChange={toggle} open={isOpen} {...props}>
          {children}
        </Collapsible>
      </ReasoningContext.Provider>
    );
  },
);

export type ReasoningTriggerProps = ComponentProps<typeof CollapsibleTrigger> & {
  getThinkingMessage?: (isStreaming: boolean, durationMs: number | null) => ReactNode;
};

const defaultGetThinkingMessage = (isStreaming: boolean, durationMs: number | null) => {
  if (isStreaming) return <span className="shimmer-text">Thinking</span>;
  if (durationMs === null) return <span>Thought for a few seconds</span>;
  return <span>Thought for {seconds(durationMs)}</span>;
};

export const ReasoningTrigger = memo(
  ({ className, children, getThinkingMessage = defaultGetThinkingMessage, ...props }: ReasoningTriggerProps) => {
    const { isStreaming, isOpen, tall, durationMs } = useReasoning();
    const expanded = isStreaming ? tall : isOpen;
    return (
      <CollapsibleTrigger className={cn(ROW, className)} {...props} aria-expanded={expanded}>
        {children ?? (
          <>
            <BrainIcon on={isStreaming} className="size-3.5 shrink-0" />
            {getThinkingMessage(isStreaming, durationMs)}
            <RowChevron open={expanded} />
          </>
        )}
      </CollapsibleTrigger>
    );
  },
);

export type ReasoningContentProps = ComponentProps<typeof CollapsibleContent> & {
  children: string;
  /** Fade in the newest letters (smooth streaming). */
  fade?: FadeSource | null;
};

export const ReasoningContent = memo(({ className, children, fade = null, ...props }: ReasoningContentProps) => {
  const { isStreaming, boxed, isOpen, tall, box: scroller, heightBefore } = useReasoning();
  const { onScroll } = useFollowEnd({ box: scroller, heightBefore, boxed, grows: isStreaming, tall, content: children });

  // An opened thought taller than its cap scrolls inside; with nothing focusable in it, it takes focus
  // itself (only then), so the keyboard can scroll it.
  const cap = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = cap.current;
    if (!el || boxed) return;
    const update = () => {
      if (el.scrollHeight > el.clientHeight + 1) el.tabIndex = 0;
      else el.removeAttribute("tabindex");
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [boxed, isOpen]);

  return (
    <CollapsibleContent
      className={cn(
        "text-muted-foreground outline-none",
        FOLD,
        className,
      )}
      {...props}
    >
      <div ref={cap} className={cn("pt-1 pb-2 rounded-md outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/50", !boxed && CAP)}>
        <div
          ref={scroller}
          onScroll={onScroll}
          className={cn("thinking-body ml-[7px] border-l-2 border-border pl-4 text-[0.93em]", boxed && boxLooks(isStreaming, tall))}
        >
          <MessageResponse fade={fade} from={boxed ? "end" : "start"}>{children}</MessageResponse>
        </div>
      </div>
    </CollapsibleContent>
  );
});

Reasoning.displayName = "Reasoning";
ReasoningTrigger.displayName = "ReasoningTrigger";
ReasoningContent.displayName = "ReasoningContent";
