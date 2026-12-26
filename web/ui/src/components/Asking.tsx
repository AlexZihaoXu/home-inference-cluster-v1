// The model asks the person something (INF-38): a question with choices, or where they are. It ended the reply, so the card is
// under its text, and what is answered goes as the next message. That one isn't drawn by itself: the card says what it was.

import type { AnswerInfo, AskView, ChatMessage, GivenAnswer } from "@/lib/api";
import { type Problem, problemHere, PROBLEMS, whereAmI } from "@/lib/location";
import { cn } from "@/lib/utils";
import { LoaderCircleIcon, MapPinIcon, MapPinOffIcon, MessageCircleQuestionMarkIcon, PencilIcon, type LucideIcon } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useId, useRef, useState } from "react";
import { ANSWERED, AnsweredWith, Choices, OwnWords, QuestionCard } from "./QuestionCard";
import { Toggle } from "./Toggle";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FOLD, ROW, RowChevron } from "./WebSteps";

export interface Asking {
  /** The location goes without a tap in this chat: rounded, or exact. */
  allowed: "near" | "exact" | null;
  /** Sends an answer to this reply. `other`: another version of the one there is. False: it didn't work, and that was said. */
  give: (reply: ChatMessage, answer: GivenAnswer, text: string, other: boolean) => Promise<boolean>;
  askAgain: () => void;
}
export const AskingContext = createContext<Asking>({ allowed: null, give: async () => false, askAgain: () => {} });

const SHARE = "Share your location?";

/** The message after a reply, if it answers that reply's question. */
export const answerTo = (step: string | undefined, next: ChatMessage | null): AnswerInfo | null => (next?.answer && next.answer.step === step ? next.answer : null);

export function Asked({ reply, step, view, next, seen, disabled, versions }: {
  reply: ChatMessage;
  step: string;
  view: AskView;
  /** The message after it. */
  next: ChatMessage | null;
  /** The page saw how it was asked. */
  seen: boolean;
  disabled: boolean;
  /** The versions of the answer. */
  versions: ReactNode;
}) {
  const [again, setAgain] = useState(false);
  const answer = answerTo(step, next);
  useEffect(() => setAgain(false), [next?.id]);
  const place = view.about === "location";
  if (next && !answer) {
    return (
      <Line Icon={place ? MapPinOffIcon : MessageCircleQuestionMarkIcon} label={place ? "Location not shared" : <>Not answered: {view.question}</>}>
        {place ? view.reason : <>{view.question} <span className="text-muted-foreground">({view.choices?.join(", ")})</span></>}
      </Line>
    );
  }
  if (!answer || again) {
    const p = { reply, step, view, other: again, disabled, onCancel: again ? () => setAgain(false) : null };
    return <div className={cn(seen && !again && "file-in")}>{place ? <LocationCard {...p} seen={seen} /> : <ChoiceCard {...p} />}</div>;
  }
  const actions = (
    <span className="-my-0.5 ml-auto flex shrink-0 items-center">
      <Button variant="ghost" size="icon-sm" aria-label="Answer again" disabled={disabled} onClick={() => setAgain(true)} className="size-7 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
        <PencilIcon className="size-3.5" />
      </Button>
      {versions}
    </span>
  );
  if (!place) return <QuestionCard open={false} title={view.question}><div className={ANSWERED}><AnsweredWith>{next!.content}</AnsweredWith>{actions}</div></QuestionCard>;
  return (
    <Line
      Icon={answer.kind === "no" ? MapPinOffIcon : MapPinIcon} actions={actions}
      label={answer.kind === "place" ? `Shared your location: ${answer.near}` : answer.kind === "town" ? `You wrote: ${next!.content}` : "Location not shared"}
      after={answer.always && <Allowed />}
    >
      {next!.content}
    </Line>
  );
}

function Allowed() {
  const { allowed, askAgain } = useContext(AskingContext);
  return allowed && <p className="text-12 leading-l18">Always shared in this chat. <button type="button" onClick={askAgain} className="text-link underline-offset-2 hover:underline">Ask again</button></p>;
}

/** One quiet line that opens to what was asked or sent, word for word. */
function Line({ Icon, label, actions, after, children }: { Icon: LucideIcon; label: ReactNode; actions?: ReactNode; after?: ReactNode; children: ReactNode }) {
  return (
    <Collapsible className="not-prose min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        <CollapsibleTrigger className={ROW}>
          <Icon className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{label}</span>
          <RowChevron />
        </CollapsibleTrigger>
        {actions}
      </div>
      <CollapsibleContent className={FOLD}>
        <div className="pt-1 pb-1">
          <div className="ml-[7px] space-y-1.5 border-l-2 border-border pl-4 text-13 text-muted-foreground">
            <p className="break-words whitespace-pre-wrap text-foreground">{children}</p>
            {after}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

interface CardProps { reply: ChatMessage; step: string; view: AskView; other: boolean; disabled: boolean; onCancel: (() => void) | null }

const Cancel = ({ onClick, off }: { onClick: () => void; off: boolean }) => (
  <Button variant="ghost" disabled={off} onClick={onClick} className="mt-3 -ml-3 h-8 rounded-full px-3 text-muted-foreground">Cancel</Button>
);

function ChoiceCard({ reply, step, view, other, disabled, onCancel }: CardProps) {
  const { give } = useContext(AskingContext);
  const [busy, setBusy] = useState<number | "text" | null>(null);
  const send = async (what: number | "text", text = "") => {
    setBusy(what);
    await give(reply, what === "text" ? { step } : { step, choice: what }, text, other);
    setBusy(null);
  };
  const off = disabled || busy !== null;
  return (
    <QuestionCard open title={view.question}>
      <Choices options={view.choices ?? []} words off={off} busy={busy} onChoice={(i) => void send(i)} onWords={(text) => void send("text", text)} />
      {onCancel && <Cancel onClick={onCancel} off={off} />}
    </QuestionCard>
  );
}

function LocationCard({ reply, step, view, other, disabled, onCancel, seen }: CardProps & { seen: boolean }) {
  const { allowed, give } = useContext(AskingContext);
  const [exact, setExact] = useState(false);
  const [busy, setBusy] = useState<"once" | "always" | "chat" | "no" | "town" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(() => problemHere());
  const id = useId();
  // Whoever has left the chat meanwhile doesn't share anything.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);

  const send = async (how: "no" | "town", text = "") => {
    setBusy(how);
    await give(reply, how === "no" ? { step, no: true } : { step }, text, other);
    setBusy(null);
  };
  const share = async (by: "once" | "always" | "chat") => {
    setBusy(by);
    setProblem(null);
    try {
      const location = await whereAmI(by === "chat" ? allowed === "exact" : exact);
      if (here.current) await give(reply, { step, location, by }, "", other);
    } catch (err) {
      setProblem(err as Problem);
    }
    setBusy(null);
  };

  // Always in this chat: the page that saw the question answers it, once it's looked at. One opened later leaves it to a tap.
  const tried = useRef(false);
  const alone = seen && !other && !!allowed && !disabled && !problem;
  useEffect(() => {
    if (!alone) return;
    const go = () => {
      if (tried.current || document.visibilityState !== "visible") return;
      tried.current = true;
      void share("chat");
    };
    document.addEventListener("visibilitychange", go);
    go();
    return () => document.removeEventListener("visibilitychange", go);
  }, [alone]); // eslint-disable-line react-hooks/exhaustive-deps

  if (busy === "chat" && tried.current && !problem) {
    return <p className={cn(ROW, "hover:text-muted-foreground")}><MapPinIcon className="size-3.5 shrink-0" aria-hidden /><span className="shimmer-text">Sharing your location</span></p>;
  }
  const off = disabled || busy !== null;
  const button = (what: NonNullable<typeof busy>, label: string, onClick: () => void) => (
    <Button variant="outline" disabled={off} onClick={onClick} className="relative rounded-full bg-card px-4 font-medium">
      {/* In the label's place, so that the row stays as it is. */}
      {busy === what && <span className="absolute inset-0 grid place-items-center"><LoaderCircleIcon className="animate-spin" aria-hidden /></span>}
      <span className={cn(busy === what && "opacity-0")}>{label}</span>
    </Button>
  );
  const never = problem === "insecure" || problem === "missing";
  const buttons = (
    <div className="mt-3 flex flex-wrap gap-2">
      {!never && (allowed ? button("chat", "Share", () => void share("chat")) : (
        <>
          {button("once", "Once", () => void share("once"))}
          {button("always", "Always in this chat", () => void share("always"))}
        </>
      ))}
      {button("no", "No", () => void send("no"))}
    </div>
  );
  return (
    <QuestionCard open title={SHARE} text={view.reason}>
      {!never && buttons}
      {problem && <p role="status" className="mt-3 text-13 leading-l19 text-muted-foreground">{PROBLEMS[problem]}</p>}
      {problem && <OwnWords label="Your town" send="Send" off={off} busy={busy === "town"} onSend={(text) => void send("town", text)} />}
      {never && buttons}
      {!problem && !allowed && (
        <div className="mt-4 flex items-center gap-3">
          <Toggle on={exact} onChange={setExact} disabled={off} labelledBy={id} />
          <div className="min-w-0">
            <p id={id} className="text-14 leading-l20">Exact place</p>
            <p className="text-13 leading-l18 text-muted-foreground">{exact ? "To within a few metres." : "Otherwise only the area, about 1 km."}</p>
          </div>
        </div>
      )}
      {!problem && (
        <div className="mt-3 text-12 leading-l18 text-muted-foreground">
          <p>A web search shows it to the search engine.</p>
          <Allowed />
        </div>
      )}
      {onCancel && <Cancel onClick={onCancel} off={off} />}
    </QuestionCard>
  );
}
