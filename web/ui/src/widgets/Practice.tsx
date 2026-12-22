// Quizzes and flashcards (INF-5): one question or card at a time; answers are kept across reloads.

import { cn } from "@/lib/utils";
import { CheckIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Run } from "./expr";
import { useAppear, useHost } from "./host";
import type { Json } from "./state";
import { bareOption, nextCard, readCards, readQuiz, rightOption } from "./quiz";
import { children, type ElItem } from "./resolve";

type Draw = (it: ElItem) => ReactNode;
type Words = (md: string) => ReactNode;

export function Quiz({ it, id, at, run, title, words, inside }: { it: ElItem; id: string; at: string; run: Run; title?: string; words: Words; inside: Draw }) {
  const { state, live } = useHost();
  const appear = useAppear();
  const qs = children(it, "question", at, run);
  const st = readQuiz(state.get(id), qs.map((q) => q.p.options!.length));
  const right = qs.map((q) => rightOption(q.p.options!, q.p.answer));
  const good = st.picks.filter((p, i) => p !== null && p === right[i]).length;
  const next = useRef<HTMLButtonElement>(null);
  const [picked, setPicked] = useState(false);
  // From the keyboard: on to the next question without looking for its button.
  useEffect(() => {
    if (picked) next.current?.focus({ preventScroll: true });
    setPicked(false);
  }, [picked]);
  if (!qs.length) return null;
  const save = (v: Partial<typeof st>) => state.set(id, { ...st, ...v } as unknown as Json);
  const over = st.at >= qs.length && !live;
  const n = Math.min(st.at, qs.length - 1);
  const q = qs[n]!;
  const pick = st.picks[n]!;
  const ok = right[n]!;
  const head = (note: string) => (
    <div className="wg-quiz-head">
      {title ? <h4 className="wg-title">{title}</h4> : <span className="wg-label">Quiz</span>}
      <span className="wg-sub tabular-nums shrink-0">{note}</span>
    </div>
  );
  const dots = (
    <div className="wg-quiz-dots" aria-hidden>
      {qs.map((_, i) => <span key={i} data-now={!over && i === n} data-state={st.picks[i] === null ? undefined : st.picks[i] === right[i] ? "good" : "bad"} />)}
    </div>
  );
  if (over) {
    return (
      <div className={cn("wg-quiz", appear)}>
        {head("Done")}
        {dots}
        <div className="wg-quiz-score" role="status">
          <output className="wg-big">{good} of {qs.length} right</output>
          <span className="wg-sub">{good === qs.length ? "Nothing missed." : "Open one you missed to see why."}</span>
        </div>
        {good < qs.length && (
          <ul className="wg-quiz-missed">
            {qs.map((x, i) => st.picks[i] !== right[i] && (
              <li key={x.key}>
                <button type="button" onClick={() => save({ at: i })}>
                  <XIcon className="size-4 shrink-0 wg-bad" aria-label="Missed" />
                  <span className="min-w-0">{words(x.p.ask!)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="wg-ask" onClick={() => state.set(id, undefined)}><RotateCcwIcon className="size-4" aria-hidden />Start again</button>
      </div>
    );
  }
  return (
    <div className={cn("wg-quiz", appear)}>
      {head(`Question ${n + 1} of ${qs.length}`)}
      {qs.length > 1 && dots}
      <div key={n} className="wg-quiz-one">
        <div className="wg-quiz-ask" id={`${id}-q`}>{words(q.p.ask!)}</div>
        <div className="wg-options" role="group" aria-labelledby={`${id}-q`}>
          {q.p.options!.slice(0, 8).map((o, i) => {
            const mark = pick === null ? undefined : i === ok ? "good" : i === pick ? "bad" : "other";
            return (
              <button key={i} type="button" className="wg-option wg-answer" data-mark={mark} aria-pressed={pick === i} disabled={pick !== null} onClick={(e) => { save({ picks: st.picks.map((p, k) => (k === n ? i : p)) }); if (e.detail === 0) setPicked(true); }}>
                <span className="wg-letter" aria-hidden>{mark === "good" ? <CheckIcon className="size-3.5" strokeWidth={3} /> : mark === "bad" ? <XIcon className="size-3.5" strokeWidth={3} /> : "ABCDEFGH"[i]}</span>
                <span className="min-w-0 flex-1">{words(bareOption(o.label))}</span>
                {mark === "good" && <span className="sr-only">(right answer)</span>}
                {mark === "bad" && <span className="sr-only">(your answer, wrong)</span>}
              </button>
            );
          })}
        </div>
        <div aria-live="polite">
          {pick !== null && (
            <div className={cn("wg-callout wg-quiz-why", ok < 0 ? "wg-callout-info" : pick === ok ? "wg-callout-good" : "wg-callout-bad")}>
              {ok >= 0 && <strong>{pick === ok ? "Right." : "Not quite."}</strong>}
              {q.p.why ? words(q.p.why) : inside(q)}
            </div>
          )}
        </div>
      </div>
      <div className="wg-quiz-foot">
        <button type="button" className="wg-tool" disabled={n === 0} onClick={() => save({ at: n - 1 })}>Back</button>
        <button ref={next} type="button" className="wg-tool" disabled={pick === null || (live && n === qs.length - 1)} onClick={() => save({ at: n + 1 })}>{n === qs.length - 1 ? "Result" : "Next"}</button>
      </div>
    </div>
  );
}

export function Flashcards({ it, id, at, run, title, words, inside }: { it: ElItem; id: string; at: string; run: Run; title?: string; words: Words; inside: Draw }) {
  const { state } = useHost();
  const appear = useAppear();
  const cards = children(it, "flashcard", at, run);
  const st = readCards(state.get(id), cards.length);
  const [flipped, setFlipped] = useState(false);
  if (!cards.length) return null;
  const open = st.queue[0];
  const answer = (knew: boolean) => {
    setFlipped(false);
    state.set(id, nextCard(st, knew) as unknown as Json);
  };
  const c = open === undefined ? null : cards[open]!;
  return (
    <div className={cn("wg-quiz", appear)}>
      <div className="wg-quiz-head">
        {title ? <h4 className="wg-title">{title}</h4> : <span className="wg-label">Flashcards</span>}
        <span className="wg-sub tabular-nums shrink-0" aria-live="polite">{st.known.length} of {cards.length} known</span>
      </div>
      <div className="wg-meter wg-cards-meter" aria-hidden><span style={{ width: `${(st.known.length / cards.length) * 100}%`, background: "var(--wg-good-fill)" }} /></div>
      {c ? (
        <>
          <button key={`${open}-${st.known.length}-${st.queue.length}`} type="button" className="wg-flip" data-flipped={flipped} onClick={() => setFlipped((f) => !f)} aria-label={flipped ? "Turn back" : "Turn the card"} aria-describedby={`${id}-side`}>
            <span className="wg-flip-in" id={`${id}-side`}>
              <span className="wg-side" aria-hidden={flipped}>
                {words(c.p.front!)}
                <span className="wg-sub">Tap to turn</span>
              </span>
              <span className="wg-side wg-side-back" aria-hidden={!flipped}>{c.p.back ? words(c.p.back) : inside(c)}</span>
            </span>
          </button>
          <div className="wg-quiz-foot">
            <button type="button" className="wg-tool" onClick={() => answer(false)}><RotateCcwIcon className="size-4" aria-hidden />Again</button>
            <button type="button" className="wg-tool" onClick={() => answer(true)}><CheckIcon className="size-4" aria-hidden />Got it</button>
          </div>
        </>
      ) : (
        <>
          <div className="wg-quiz-score" role="status">
            <output className="wg-big">All {cards.length} known</output>
            <span className="wg-sub">{st.again.length ? `${st.again.length} of them took more than one look.` : "Every one at the first look."}</span>
          </div>
          <button type="button" className="wg-ask" onClick={() => { setFlipped(false); state.set(id, undefined); }}><RotateCcwIcon className="size-4" aria-hidden />Start again</button>
        </>
      )}
    </div>
  );
}
