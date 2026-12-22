// Copied from vercel/ai-elements@3f8282d packages/elements/src/reasoning.tsx
// (registry sha256 f2047dec91f18c92…, Apache-2.0, see ./LICENSE).
// Changes for INF-1: open while thinking, then collapse at once when the answer starts (no 1 s delay);
// "Thought for N s" from the server's measured time; while thinking the content has a max height and
// sticks to the bottom unless the reader scrolls up (the pattern from assistant-ui's MIT reasoning.tsx),
// gliding to each new line, and new letters fade in (smooth streaming);
// `Shimmer` (motion) replaced by a CSS shimmer; hardened Streamdown from ./message; import paths.
// INF-1 r8: the trigger is a row like the tool steps (same size, height, chevron); a block the reader
// opened or closed by hand stays that way (no automatic open or close after that).

import { useControllableState } from "@radix-ui/react-use-controllable-state";
import type { FadeSource } from "@/components/FadeBlock";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { CAP, FOLD, ROW, RowChevron } from "@/components/WebSteps";
import type { ComponentProps, ReactNode } from "react";
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { seconds } from "@/lib/timeline";
import { MessageResponse } from "./message";

interface ReasoningContextValue {
  isStreaming: boolean;
  /** Show the content in its small scrolling box (while streaming, and while folding after it). */
  boxed: boolean;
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
    const [isOpen, setIsOpen] = useControllableState<boolean>({
      defaultProp: defaultOpen ?? isStreaming,
      onChange: onOpenChange,
      prop: open,
    });

    // Open when thinking starts; collapse once it ends (the answer started or the run ended), unless
    // the reader opened or closed it by hand.
    const wasStreaming = useRef(isStreaming);
    const byHand = useRef(false);
    // The box stays while the block folds by itself after streaming, so the fold starts from the box
    // instead of first jumping to the full text; opening it again by hand shows the full text.
    const keepBox = useRef(isStreaming);
    if (isStreaming) keepBox.current = true;
    useEffect(() => {
      if (!byHand.current) {
        if (isStreaming && !wasStreaming.current) setIsOpen(true);
        if (!isStreaming && wasStreaming.current) setIsOpen(false);
      }
      wasStreaming.current = isStreaming;
    }, [isStreaming, setIsOpen]);
    const boxed = isStreaming || (keepBox.current && !byHand.current);
    const toggle = useCallback(
      (o: boolean) => {
        byHand.current = true;
        if (!isStreaming) keepBox.current = false;
        setIsOpen(o);
      },
      [setIsOpen, isStreaming],
    );

    const contextValue = useMemo(
      () => ({ durationMs, isOpen: !!isOpen, isStreaming, boxed, setIsOpen }),
      [durationMs, isOpen, isStreaming, setIsOpen, boxed],
    );

    return (
      <ReasoningContext.Provider value={contextValue}>
        <Collapsible className={cn("not-prose min-w-0", className)} onOpenChange={toggle} open={!!isOpen} {...props}>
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
    const { isStreaming, isOpen, durationMs } = useReasoning();
    return (
      <CollapsibleTrigger className={cn(ROW, className)} {...props}>
        {children ?? (
          <>
            {getThinkingMessage(isStreaming, durationMs)}
            <RowChevron open={isOpen} />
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

/** Pixels from the bottom that still count as "at the bottom". */
const STICK_SLACK = 24;
/** Time constant (ms) of the glide to the bottom when a new line appears. */
const SCROLL_TAU_MS = 70;

export const ReasoningContent = memo(({ className, children, fade = null, ...props }: ReasoningContentProps) => {
  const { isStreaming, boxed, isOpen } = useReasoning();
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  /** scrollTop we set last, to tell our own scroll events from the reader's. */
  const ours = useRef(-1);
  const glide = useRef(0);

  // Stick to the bottom while thinking streams, unless the reader scrolled up. A new line glides into
  // view (exponential ease toward the bottom) instead of jumping by a line height.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !isStreaming || !pinned.current || glide.current) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let last = performance.now();
    const step = (now: number) => {
      glide.current = 0;
      if (!pinned.current) return;
      const bottom = el.scrollHeight - el.clientHeight;
      const gap = bottom - el.scrollTop;
      if (gap <= 0.5 || reduced) {
        el.scrollTop = bottom;
        ours.current = el.scrollTop;
        return;
      }
      const k = 1 - Math.exp(-(now - last) / SCROLL_TAU_MS);
      last = now;
      el.scrollTop += Math.max(1, gap * k);
      ours.current = el.scrollTop;
      glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
  }, [children, isStreaming]);
  useLayoutEffect(() => () => cancelAnimationFrame(glide.current), []);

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
          onScroll={(e) => {
            const el = e.currentTarget;
            if (Math.abs(el.scrollTop - ours.current) < 1) return; // our own glide
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_SLACK;
          }}
          className={cn(
            "thinking-body ml-[7px] border-l-2 border-border pl-4 text-[0.93em]",
            // While streaming: a small box (half the old 300 px) that follows the newest line, with no
            // scrollbar (it still scrolls); the padding keeps that line clear of the bottom fade.
            boxed && "thinking-fade no-scrollbar max-h-[150px] overflow-y-auto pb-1.5",
          )}
        >
          <MessageResponse fade={fade}>{children}</MessageResponse>
        </div>
      </div>
    </CollapsibleContent>
  );
});

Reasoning.displayName = "Reasoning";
ReasoningTrigger.displayName = "ReasoningTrigger";
ReasoningContent.displayName = "ReasoningContent";
