// The conversation: each message and what pi did after it, drawn with the web chat's own parts.

import { Message, MessageActions, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { CopyMessageButton } from "@/components/CopyCode";
import { Later } from "@/components/Later";
import { hidePartialFence } from "@/lib/partial-fence";
import { needsSeparator, separatorLabel } from "@/lib/time";
import { useSmoothText } from "@/lib/use-smooth-text";
import { cn } from "@/lib/utils";
import { memo, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { Question } from "./Question";
import { blocksOf, type Turn } from "./session";
import { ToolLine } from "./Steps";
import type { NoteItem, TextItem, ThinkingItem, UserItem } from "./types";

/** The last texts of a session are drawn at once when it's opened; those before them a bit later. */
const NEAR = 6;
const COPY = "opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 data-[state=delayed-open]:opacity-100 data-[state=instant-open]:opacity-100 [@media(hover:none)]:opacity-100";

/** `landed`: the session has been on the page for a moment, so what is new came just now. `busy`: pi works. */
export function Turns({ turns, landed, busy }: { turns: Turn[]; landed: boolean; busy: boolean }) {
  return turns.map((t, i) => {
    const before = i > 0 ? (turns[i - 1]!.user?.at ?? null) : null;
    const sep = t.user && needsSeparator(before, t.user.at) ? separatorLabel(t.user.at) : null;
    return <TurnView key={t.key} turn={t} sep={sep} far={i < turns.length - NEAR} landed={landed} done={!busy || i < turns.length - 1} />;
  });
}

const TurnView = memo(function TurnView({ turn, sep, far, landed, done }: { turn: Turn; sep: string | null; far: boolean; landed: boolean; done: boolean }) {
  const { user, rest } = turn;
  // Whether a text is still flowing in: what comes after it waits for that, which is a moment at most.
  const [flowing, setFlowing] = useState<ReadonlySet<string>>(() => new Set());
  const flows = useCallback((id: string, on: boolean) => {
    setFlowing((old) => {
      if (old.has(id) === on) return old;
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const until = flowing.size ? rest.findIndex((x) => flowing.has(x.id)) : -1;
  const blocks = useMemo(() => blocksOf(until < 0 ? rest : rest.slice(0, until + 1)), [rest, until]);
  const last = rest[rest.length - 1];
  const answer = done && until < 0 && last?.kind === "text" && !last.open && last.text.trim() ? last.text : null;
  return (
    <>
      {sep && <div className="py-3 text-center text-[13px] text-muted-foreground">{sep}</div>}
      {user && <UserMessage item={user} />}
      {blocks.length > 0 && (
        <Message from="assistant" className="gap-0 pt-1 pb-3">
          <MessageContent className="gap-3.5">
            {blocks.map((b, i) =>
              "steps" in b ? (
                <div key={b.key} className="flex min-w-0 flex-col gap-0.5">
                  {b.steps.map((s) => (s.kind === "thinking" ? <Thinking key={s.id} item={s} landed={landed} flows={flows} /> : <Appears key={s.id} on={landed}>{(fresh) => <ToolLine item={s} fresh={fresh} />}</Appears>))}
                </div>
              ) : b.item.kind === "text" ? (
                <Text key={b.key} item={b.item} far={(far || i < blocks.length - NEAR * 2) && !landed} landed={landed} flows={flows} />
              ) : b.item.kind === "question" ? (
                <Appears key={b.key} on={landed}>{() => <Question item={b.item as Extract<typeof b.item, { kind: "question" }>} />}</Appears>
              ) : b.item.kind === "note" ? (
                <Note key={b.key} item={b.item} />
              ) : null,
            )}
          </MessageContent>
          {/* Its room is there from the start of the answer on, so nothing moves when pi is done. */}
          {last?.kind === "text" && (
            <MessageActions className="mt-1.5 -ml-1.5 min-h-7">{answer !== null && <CopyMessageButton text={answer} className="remote-in" />}</MessageActions>
          )}
        </Message>
      )}
    </>
  );
});

/** Fades in what came just now; what was there is simply there. */
function Appears({ on, children }: { on: boolean; children: (fresh: boolean) => React.ReactNode }) {
  const [fresh] = useState(on);
  return <div className={cn("min-w-0", fresh && "remote-in")}>{children(fresh)}</div>;
}

export function Bubble({ text, images = 0, className }: { text: string; images?: number; className?: string }) {
  return (
    <>
      {images > 0 && <p className="px-1 text-[13px] text-muted-foreground">{images === 1 ? "1 image, only seen in pi" : `${images} images, only seen in pi`}</p>}
      {text && (
        <MessageContent className={className}>
          <div className="break-words whitespace-pre-wrap">{text}</div>
        </MessageContent>
      )}
    </>
  );
}

const UserMessage = memo(function UserMessage({ item }: { item: UserItem }) {
  return (
    <Message from="user" className="pt-2 pb-0">
      <Bubble text={item.text} images={item.images} />
      <MessageActions className="min-h-7">{item.text && <CopyMessageButton text={item.text} side="bottom" iconClassName="size-3.5" className={COPY} />}</MessageActions>
    </Message>
  );
});

type Flows = (id: string, on: boolean) => void;
/** An item's text as it's revealed. One that came just now flows in from its first letter, also when it came whole. */
function useFlow(item: TextItem | ThinkingItem, fresh: boolean, flows: Flows) {
  const [begun, setBegun] = useState(!fresh);
  const { text, clock, revealing } = useSmoothText(begun ? item.text : "", !begun || !!item.open);
  useLayoutEffect(() => setBegun(true), []);
  const on = revealing || (!begun && item.text !== "");
  useLayoutEffect(() => {
    flows(item.id, on);
    return () => flows(item.id, false);
  }, [flows, item.id, on]);
  const fade = useMemo(() => (clock ? { clock, offset: 0 } : null), [clock]);
  return { text, fade, on: on || !!item.open };
}

function Text({ item, far, landed, flows }: { item: TextItem; far: boolean; landed: boolean; flows: Flows }) {
  const [fresh] = useState(landed);
  return (
    <Later far={far} text={item.text}>
      <Written item={item} fresh={fresh} flows={flows} />
    </Later>
  );
}

const Written = memo(function Written({ item, fresh, flows }: { item: TextItem; fresh: boolean; flows: Flows }) {
  const { text, fade, on } = useFlow(item, fresh, flows);
  if (!text.trim()) return null;
  return (
    <div className="remote-text min-w-0">
      <MessageResponse from="end" isAnimating={on} fade={fade}>
        {on ? hidePartialFence(text) : text}
      </MessageResponse>
    </div>
  );
});

const Thinking = memo(function Thinking({ item, landed, flows }: { item: ThinkingItem; landed: boolean; flows: Flows }) {
  const [fresh] = useState(landed);
  const { text, fade, on } = useFlow(item, fresh, flows);
  if (!item.text.trim() && !item.open) return null;
  return (
    <Reasoning isStreaming={on} durationMs={item.ms ?? null} defaultOpen={on}>
      <ReasoningTrigger />
      <ReasoningContent fade={fade}>{text}</ReasoningContent>
    </Reasoning>
  );
});

function Note({ item }: { item: NoteItem }) {
  if (item.sort === "error") return <p className="text-[15px] leading-6 break-words whitespace-pre-wrap text-destructive">{item.text}</p>;
  return <p className="py-1 text-center text-[13px] leading-5 text-pretty text-muted-foreground">{item.text}</p>;
}
