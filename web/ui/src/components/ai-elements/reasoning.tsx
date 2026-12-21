// Copied from vercel/ai-elements@3f8282d packages/elements/src/reasoning.tsx
// (registry sha256 f2047dec91f18c92…, Apache-2.0, see ./LICENSE).
// Changes for INF-1: open while thinking, then collapse at once when the answer starts (no 1 s delay);
// "Thought for N s" from the server's measured time; while thinking the content has a max height and
// sticks to the bottom unless the reader scrolls up (the pattern from assistant-ui's MIT reasoning.tsx);
// `Shimmer` (motion) replaced by a CSS shimmer; hardened Streamdown from ./message; import paths.

import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { ChevronDownIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { MessageResponse } from "./message";

interface ReasoningContextValue {
  isStreaming: boolean;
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

    // Open when thinking starts; collapse once it ends (the answer started or the run ended).
    const wasStreaming = useRef(isStreaming);
    useEffect(() => {
      if (isStreaming && !wasStreaming.current) setIsOpen(true);
      if (!isStreaming && wasStreaming.current) setIsOpen(false);
      wasStreaming.current = isStreaming;
    }, [isStreaming, setIsOpen]);

    const contextValue = useMemo(
      () => ({ durationMs, isOpen: !!isOpen, isStreaming, setIsOpen }),
      [durationMs, isOpen, isStreaming, setIsOpen],
    );

    return (
      <ReasoningContext.Provider value={contextValue}>
        <Collapsible className={cn("not-prose mb-3", className)} onOpenChange={setIsOpen} open={!!isOpen} {...props}>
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
  return <span>Thought for {Math.max(1, Math.round(durationMs / 1000))} s</span>;
};

export const ReasoningTrigger = memo(
  ({ className, children, getThinkingMessage = defaultGetThinkingMessage, ...props }: ReasoningTriggerProps) => {
    const { isStreaming, isOpen, durationMs } = useReasoning();
    return (
      <CollapsibleTrigger
        className={cn(
          "flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground",
          className,
        )}
        {...props}
      >
        {children ?? (
          <>
            {getThinkingMessage(isStreaming, durationMs)}
            <ChevronDownIcon className={cn("size-4 transition-transform", isOpen ? "rotate-0" : "-rotate-90")} />
          </>
        )}
      </CollapsibleTrigger>
    );
  },
);

export type ReasoningContentProps = ComponentProps<typeof CollapsibleContent> & {
  children: string;
};

/** Pixels from the bottom that still count as "at the bottom". */
const STICK_SLACK = 24;

export const ReasoningContent = memo(({ className, children, ...props }: ReasoningContentProps) => {
  const { isStreaming } = useReasoning();
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  // Stick to the bottom while thinking streams, unless the reader scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && isStreaming && pinned.current) el.scrollTop = el.scrollHeight;
  }, [children, isStreaming]);

  return (
    <CollapsibleContent
      className={cn(
        "mt-2 text-muted-foreground outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className,
      )}
      {...props}
    >
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_SLACK;
        }}
        className={cn(
          "thinking-body border-l-2 border-border pl-4 text-[0.93em]",
          isStreaming && "thinking-fade max-h-[300px] overflow-y-auto",
        )}
      >
        <MessageResponse>{children}</MessageResponse>
      </div>
    </CollapsibleContent>
  );
});

Reasoning.displayName = "Reasoning";
ReasoningTrigger.displayName = "ReasoningTrigger";
ReasoningContent.displayName = "ReasoningContent";
