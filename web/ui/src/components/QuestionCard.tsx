// The parts of a card with a question: one of pi (remote/Question.tsx), or one of the chat's model (Asking.tsx).

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import "./question.css";

/** With its line breaks, and each line in its own direction. */
const ASIS = "break-words whitespace-pre-wrap [unicode-bidi:plaintext]";
/** Longer ones stand under each other. */
const SHORT = 32;

/** Marks a box that has more above or below what is seen of it. */
function lines(el: HTMLElement | null) {
  if (!el) return;
  const mark = () => {
    el.toggleAttribute("data-above", el.scrollTop > 1);
    el.toggleAttribute("data-below", el.scrollHeight - el.clientHeight - el.scrollTop > 1);
  };
  const sizes = new ResizeObserver(mark);
  for (const e of [el, ...el.children]) sizes.observe(e);
  el.addEventListener("scroll", mark, { passive: true });
  return () => {
    sizes.disconnect();
    el.removeEventListener("scroll", mark);
  };
}

/** `open`: it waits for an answer. */
export function QuestionCard({ open, title, text, className, children }: { open: boolean; title?: string; text?: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn("rounded-2xl border bg-card p-4 transition-colors", open && "border-ring", className)} role="group" aria-label="Question">
      {(title || text) && (
        <div ref={lines} className="question-text thin-scroll">
          {title && <p className={cn("text-15 leading-6 font-semibold", ASIS)}>{title}</p>}
          {text && <p className={cn("text-15 leading-6", ASIS, title && "mt-1 text-muted-foreground")}>{text}</p>}
        </div>
      )}
      {children}
    </div>
  );
}

/** What was answered. */
export function AnsweredWith({ children, after }: { children: ReactNode; after?: ReactNode }) {
  return (
    <>
      <CheckIcon className="mt-1 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">
        <bdi className="whitespace-pre-wrap text-foreground">{children}</bdi>
        {after}
      </span>
    </>
  );
}
export const ANSWERED = "mt-2 flex items-start gap-2 text-14 leading-6 text-muted-foreground";

/** The round field for own words, with its button. */
export function OwnWords({ field, label, send, off, busy, onSend }: { field?: React.RefObject<HTMLInputElement | null>; label: string; send: string; off: boolean; busy: boolean; onSend: (text: string) => void }) {
  const own = useRef<HTMLInputElement>(null);
  const ref = field ?? own;
  return (
    <form
      className="mt-3 flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const text = ref.current?.value ?? "";
        if (text.trim() && !off) onSend(text);
      }}
    >
      <input
        ref={ref}
        disabled={off}
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        className="h-9 min-w-0 flex-1 scroll-my-6 rounded-full border border-input bg-background px-4 text-16 transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 md:text-15"
      />
      <Button type="submit" disabled={off} className="rounded-full px-4">
        {busy && <LoaderCircleIcon className="animate-spin" aria-hidden />}
        {send}
      </Button>
    </form>
  );
}

/** The choices, and own words when they are wanted. `busy`: what was tapped, until it's answered. */
export function Choices({ options, words, off, busy, onChoice, onWords }: {
  options: readonly string[]; words: boolean; off: boolean; busy: number | "text" | null; onChoice: (i: number) => void; onWords: (text: string) => void;
}) {
  const [writing, setWriting] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const stacked = options.length > 5 || options.some((o) => o.length > SHORT || o.includes("\n"));
  return (
    <>
      {options.length > 0 && (
        <div className={cn("mt-3 flex gap-2", stacked ? "flex-col" : "flex-wrap")}>
          {options.map((o, i) => (
            <Button
              key={i}
              variant="outline"
              disabled={off}
              onClick={() => onChoice(i)}
              className={cn("h-auto min-h-9 max-w-full rounded-[18px] bg-card px-4 py-1.5 text-left leading-5 font-medium break-words whitespace-normal", stacked && "justify-start")}
            >
              {busy === i && <LoaderCircleIcon className="animate-spin" aria-hidden />}
              <span className={cn("min-w-0", ASIS)}>{o}</span>
            </Button>
          ))}
          {words && !writing && (
            <Button
              variant="outline"
              disabled={off}
              onClick={() => {
                setWriting(true);
                requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
              }}
              className={cn("rounded-full bg-card px-4 text-muted-foreground", stacked && "justify-start")}
            >
              Something else…
            </Button>
          )}
        </div>
      )}
      {words && (writing || !options.length) && <OwnWords field={field} label="Your answer" send="Answer" off={off} busy={busy === "text"} onSend={onWords} />}
    </>
  );
}
