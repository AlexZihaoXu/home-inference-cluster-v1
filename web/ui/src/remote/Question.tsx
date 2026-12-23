// A question of pi, or of a package in it, that waits for an answer: on the computer, or here.

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import { createContext, useContext, useRef, useState } from "react";
import type { QuestionItem } from "./types";

export interface Answering {
  /** Null: not from here, now. */
  answer: ((item: string, a: { choice: number } | { text: string }) => Promise<void>) | null;
  /** The computer's name. */
  where: string;
  /** Replies aren't allowed yet: they can be. */
  locked: boolean;
}
export const AnsweringContext = createContext<Answering>({ answer: null, where: "", locked: false });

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

export function Question({ item }: { item: QuestionItem }) {
  const { answer, where, locked } = useContext(AnsweringContext);
  const [busy, setBusy] = useState<number | "text" | null>(null);
  const [writing, setWriting] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const options = item.options ?? [];
  const over = item.by != null || item.answer != null;
  const stacked = options.length > 5 || options.some((o) => o.length > SHORT || o.includes("\n"));
  const off = !answer || busy !== null;

  const give = (what: number | "text", a: { choice: number } | { text: string }) => {
    if (!answer) return;
    setBusy(what);
    // It stays as it is until the item says that it was answered; if that never comes, one can try again.
    answer(item.id, a).then(() => setTimeout(() => setBusy(null), 4000), () => setBusy(null));
  };

  return (
    <div className={cn("rounded-2xl border bg-card p-4 transition-colors", !over && "border-ring")} role="group" aria-label="Question">
      {(item.title || item.text) && (
        <div ref={lines} className="remote-asked thin-scroll">
          {item.title && <p className={cn("text-[15px] leading-6 font-semibold", ASIS)}>{item.title}</p>}
          {item.text && <p className={cn("text-[15px] leading-6", ASIS, item.title && "mt-1 text-muted-foreground")}>{item.text}</p>}
        </div>
      )}
      {over ? (
        <p className="mt-2 flex items-start gap-2 text-[14px] leading-6 text-muted-foreground">
          {item.answer ? (
            <>
              <CheckIcon className="mt-1 size-4 shrink-0" aria-hidden />
              <span className="min-w-0 break-words">
                <bdi className="whitespace-pre-wrap text-foreground">{item.answer}</bdi>
                <span className="ml-2 text-[13px]">{item.by === "hic" ? "answered here" : `answered on ${where}`}</span>
              </span>
            </>
          ) : (
            `Closed ${item.by === "hic" ? "here" : `on ${where}`} without an answer`
          )}
        </p>
      ) : item.there ? (
        <p className="mt-3 text-[13px] leading-5 text-muted-foreground first:mt-0">Part of this is only shown on {where}. Answer it there.</p>
      ) : (
        <>
          {options.length > 0 && (
            <div className={cn("mt-3 flex gap-2", stacked ? "flex-col" : "flex-wrap")}>
              {options.map((o, i) => (
                <Button
                  key={i}
                  variant="outline"
                  disabled={off}
                  onClick={() => give(i, { choice: i })}
                  className={cn("h-auto min-h-9 max-w-full rounded-[18px] bg-card px-4 py-1.5 text-left leading-5 font-medium break-words whitespace-normal", stacked && "justify-start")}
                >
                  {busy === i && <LoaderCircleIcon className="animate-spin" aria-hidden />}
                  <span className={cn("min-w-0", ASIS)}>{o}</span>
                </Button>
              ))}
              {item.input && !writing && (
                <Button
                  variant="outline"
                  disabled={off}
                  onClick={() => {
                    setWriting(true);
                    requestAnimationFrame(() => field.current?.focus());
                  }}
                  className={cn("rounded-full bg-card px-4 text-muted-foreground", stacked && "justify-start")}
                >
                  Something else…
                </Button>
              )}
            </div>
          )}
          {item.input && (writing || !options.length) && (
            <form
              className="mt-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const text = field.current?.value ?? "";
                if (text.trim() && !off) give("text", { text });
              }}
            >
              <input
                ref={field}
                disabled={off}
                aria-label="Your answer"
                placeholder="Your answer"
                autoComplete="off"
                className="h-9 min-w-0 flex-1 rounded-full border border-input bg-background px-4 text-[16px] transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 md:text-[15px]"
              />
              <Button type="submit" disabled={off} className="rounded-full px-4">
                {busy === "text" && <LoaderCircleIcon className="animate-spin" aria-hidden />}
                Answer
              </Button>
            </form>
          )}
          {!answer && <p className="mt-3 text-[13px] leading-5 text-muted-foreground">{locked ? `Answer it on ${where}, or allow replies below.` : `Answer it on ${where}.`}</p>}
        </>
      )}
    </div>
  );
}
