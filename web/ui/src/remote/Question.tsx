// A question of pi, or of a package in it, that waits for an answer: on the computer, or here.

import { ANSWERED, AnsweredWith, Choices, QuestionCard } from "@/components/QuestionCard";
import { createContext, useContext, useState } from "react";
import type { QuestionItem } from "./types";

export interface Answering {
  /** Null: not from here, now. */
  answer: ((item: string, a: { choice: number } | { text: string }) => Promise<void>) | null;
  /** The computer's name. */
  where: string;
}
export const AnsweringContext = createContext<Answering>({ answer: null, where: "" });

export function Question({ item }: { item: QuestionItem }) {
  const { answer, where } = useContext(AnsweringContext);
  const [busy, setBusy] = useState<number | "text" | null>(null);
  const over = item.by != null || item.answer != null;

  const give = (what: number | "text", a: { choice: number } | { text: string }) => {
    if (!answer) return;
    setBusy(what);
    // It stays as it is until the item says that it was answered; if that never comes, one can try again.
    answer(item.id, a).then(() => setTimeout(() => setBusy(null), 4000), () => setBusy(null));
  };

  return (
    <QuestionCard open={!over} title={item.title} text={item.text}>
      {over ? (
        <p className={ANSWERED}>
          {item.answer ? (
            <AnsweredWith after={<span className="ml-2 text-13">{item.by === "hic" ? "answered here" : `answered on ${where}`}</span>}>{item.answer}</AnsweredWith>
          ) : (
            `Closed ${item.by === "hic" ? "here" : `on ${where}`} without an answer`
          )}
        </p>
      ) : item.there ? (
        <p className="mt-3 text-13 leading-5 text-muted-foreground first:mt-0">Part of this is only shown on {where}. Answer it there.</p>
      ) : (
        <>
          <Choices options={item.options ?? []} words={item.input === true} off={!answer || busy !== null} busy={busy} onChoice={(i) => give(i, { choice: i })} onWords={(text) => give("text", { text })} />
          {!answer && <p className="mt-3 text-13 leading-5 text-muted-foreground">Answer it on {where}.</p>}
        </>
      )}
    </QuestionCard>
  );
}
