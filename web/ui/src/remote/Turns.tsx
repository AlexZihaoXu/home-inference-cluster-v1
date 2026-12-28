// The conversation: each message and what pi did after it, drawn with the web chat's own parts.

import { Message, MessageActions, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { CopyMessageButton } from "@/components/CopyCode";
import { ImagePreview } from "@/components/ImagePreview";
import { Later } from "@/components/Later";
import { FileChip } from "@/files/FileChip";
import { FileMenu } from "@/files/FileMenu";
import { behind } from "@/lib/behind";
import { hidePartialFence } from "@/lib/partial-fence";
import { needsSeparator, separatorLabel } from "@/lib/time";
import { SMOOTH, type SmoothConfig } from "@/lib/smooth-config";
import { useSmoothText } from "@/lib/use-smooth-text";
import { IN_CHAT, sharpen } from "@/lib/tiny";
import { cn } from "@/lib/utils";
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { picturesOf } from "./pictures";
import { Pictures, PicturesContext, placesOf } from "./SeenPictures";
import { AnsweringContext, Question } from "./Question";
import { apart, type Attached, blocksOf, type Turn } from "./session";
import { FlowStep } from "./FlowSteps";
import { isFlowStep, partsOf } from "./helpers";
import { HasHelpersContext, HelperSteps } from "./HelperSteps";
import { ToolLine } from "./Steps";
import type { NoteItem, TextItem, ThinkingItem, ToolItem, UserItem } from "./types";

/** The last texts of a session are drawn at once when it's opened; those before them a bit later. */
const NEAR = 6;
const COPY = "opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 data-[state=delayed-open]:opacity-100 data-[state=instant-open]:opacity-100 [@media(hover:none)]:opacity-100";

/** Turns before the last few rest once the page was quiet for this long: out of sight they aren't laid out or painted. */
const REST_MS = 2500;
const AWAKE = 3;
function useResting(turns: number, landed: boolean): number {
  const [resting, setResting] = useState(0);
  useEffect(() => {
    if (!landed) return;
    const t = setTimeout(() => setResting(turns - AWAKE), REST_MS);
    return () => clearTimeout(t);
  }, [turns, landed]);
  return resting;
}

/** `landed`: the session has been on the page for a moment, so what is new came just now. `busy`: pi works. Not drawn again when only
 * the server's numbers change, which they do up to 10 times a second. */
export const Turns = memo(function Turns({ turns, landed, busy }: { turns: Turn[]; landed: boolean; busy: boolean }) {
  const resting = useResting(turns.length, landed);
  return turns.map((t, i) => {
    const before = i > 0 ? (turns[i - 1]!.user?.at ?? null) : null;
    const sep = t.user && needsSeparator(before, t.user.at) ? separatorLabel(t.user.at) : null;
    return <TurnView key={t.key} turn={t} sep={sep} far={i < turns.length - NEAR} landed={landed} done={!busy || i < turns.length - 1} rests={i < resting} />;
  });
});

const TurnView = memo(function TurnView({ turn, sep, far, landed, done, rests }: { turn: Turn; sep: string | null; far: boolean; landed: boolean; done: boolean; rests: boolean }) {
  const { user } = turn;
  const helpers = useContext(HasHelpersContext);
  const { rest, after } = useMemo(() => apart(turn.rest), [turn.rest]);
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
  const step = (s: ToolItem | ThinkingItem) => (s.kind === "thinking" ? <Thinking key={s.id} item={s} landed={landed} flows={flows} /> : (
    <Appears key={s.id} on={landed}>
      {(fresh) => (
        <>
          {helpers && isFlowStep(s) ? <FlowStep item={s} fresh={fresh} /> : <ToolLine item={s} fresh={fresh} />}
          {/* What pi looked at, small and under the step that did. */}
          {!!s.images && <Pictures places={placesOf([s])} small />}
        </>
      )}
    </Appears>
  ));
  const answer = done && until < 0 && last?.kind === "text" && !last.open && last.text.trim() ? last.text : null;
  return (
    <div className="remote-turn" data-rests={rests || undefined}>
      {sep && <div className="py-3 text-center text-13 text-muted-foreground">{sep}</div>}
      {user && <UserMessage item={user} />}
      {blocks.length > 0 && (
        <Message from="assistant" className="gap-0 pt-1 pb-3">
          <MessageContent className="gap-3.5">
            {blocks.map((b, i) =>
              "steps" in b ? (
                <div key={b.key} className="flex min-w-0 flex-col gap-0.5">
                  {partsOf(b.steps, helpers).map((p) => ("asked" in p ? <Appears key={p.key} on={landed}>{(fresh) => <HelperSteps items={p.asked} fresh={fresh} />}</Appears> : step(p.step)))}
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
      {until < 0 && after.length > 0 && <div className="pb-3">{after.map((n) => <Appears key={n.id} on={landed}>{() => <Note item={n} />}</Appears>)}</div>}
    </div>
  );
});

/** Fades in what came just now; what was there is simply there. */
function Appears({ on, children }: { on: boolean; children: (fresh: boolean) => React.ReactNode }) {
  const fresh = useFresh(on);
  return <div className={cn("min-w-0", fresh && "remote-in")}>{children(fresh)}</div>;
}

const Cut = ({ className }: { className?: string }) => <p className={cn("text-13 leading-5 text-muted-foreground", className)}>Too long to show all of it here. The rest is in pi.</p>;

/** `images`: how many pi has. Those that were sent from here are shown as they are; others (`item`) are asked for. `files`: the names of others, with what stands below. */
/** Above a message to a helper that the user didn't write. */
export const ByAgent = ({ m: { who, asks } }: { m: Pick<UserItem, "who" | "asks"> }) => <p className="px-1 text-right text-13 leading-5 text-muted-foreground">{`${who ?? "Main agent"}${asks ? " asks" : ""}`}</p>;

export function Bubble({ item, text, images = 0, pictures = [], files = [], cut, className }: {
  item?: string;
  text: string;
  images?: number;
  pictures?: readonly Attached[];
  files?: ReadonlyArray<{ name: string; line: string }>;
  cut?: boolean;
  className?: string;
}) {
  const [at, setAt] = useState<number | null>(null);
  const asks = useContext(PicturesContext) !== null && item !== undefined;
  return (
    <>
      {pictures.length > 0 ? (
        <div className={cn("flex flex-wrap justify-end gap-2", className)}>
          {pictures.map((p, i) => (
            <FileMenu key={p.key} about={{ kind: "picture", src: p.picture! }} open={false} onOpen={() => setAt(i)}>
              <button type="button" aria-label="Show the image large" onClick={() => setAt(i)} className="has-menu rounded-2xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:ring-[3px] data-[state=open]:ring-ring/50">
                <img src={p.picture} alt={p.name} onLoad={(e) => sharpen(e.currentTarget, IN_CHAT)} className="max-h-56 max-w-[min(18rem,70vw)] rounded-2xl border object-cover" />
              </button>
            </FileMenu>
          ))}
          <ImagePreview images={pictures.map((p) => ({ src: p.picture!, alt: p.name }))} at={at} onAt={setAt} />
        </div>
      ) : (
        images > 0 && (asks ? <Pictures places={placesOf([{ id: item, images }])} className="remote-pictures-end" /> : <p className="px-1 text-13 text-muted-foreground">{images === 1 ? "1 image, only seen in pi" : `${images} images, only seen in pi`}</p>)
      )}
      {files.length > 0 && (
        <div className={cn("flex flex-wrap justify-end gap-2", className)}>
          {files.map((f, i) => <FileChip key={i} path={f.name} size={0} line={f.line} />)}
        </div>
      )}
      {text && (
        <MessageContent className={className}>
          <div className="break-words whitespace-pre-wrap">{text}</div>
        </MessageContent>
      )}
      {cut && <Cut className="px-1" />}
    </>
  );
}

const UserMessage = memo(function UserMessage({ item }: { item: UserItem }) {
  const { where } = useContext(AnsweringContext);
  const pictures = picturesOf(item);
  // One that the model can't see is with the files, and shown all the same.
  const files = item.files?.filter((name) => !pictures.some((p) => p.name === name)).map((name) => ({ name, line: `Saved on ${where}` }));
  return (
    <Message from="user" className="pt-2 pb-0">
      {item.by && <ByAgent m={item} />}
      <Bubble item={item.id} text={item.text} images={item.images} pictures={pictures} files={files} cut={item.cut} />
      <MessageActions className="min-h-7">{item.text && <CopyMessageButton text={item.text} side="bottom" iconClassName="size-3.5" className={COPY} />}</MessageActions>
    </Message>
  );
});

type Flows = (id: string, on: boolean) => void;
/** How text flows in here. */
export const PaceContext = createContext(SMOOTH as SmoothConfig);
/** An item's text as it's revealed. One that came just now flows in from its first letter, also when it came whole. */
function useFlow(item: TextItem | ThinkingItem, fresh: boolean, flows: Flows) {
  const [begun, setBegun] = useState(!fresh);
  const { text, clock, revealing } = useSmoothText(begun ? item.text : "", !begun || !!item.open, false, Infinity, useContext(PaceContext));
  useLayoutEffect(() => setBegun(true), []);
  const on = revealing || (!begun && item.text !== "");
  useLayoutEffect(() => {
    flows(item.id, on);
    return () => flows(item.id, false);
  }, [flows, item.id, on]);
  const fade = useMemo(() => (clock ? { clock, offset: 0 } : null), [clock]);
  return { text, fade, on: on || !!item.open };
}

/** What appears now came just now. Not on a page that catches up: there it's simply there. */
const useFresh = (landed: boolean) => useState(() => landed && !behind())[0];

function Text({ item, far, landed, flows }: { item: TextItem; far: boolean; landed: boolean; flows: Flows }) {
  const fresh = useFresh(landed);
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
      {item.cut && !on && <Cut className="mt-2" />}
    </div>
  );
});

const Thinking = memo(function Thinking({ item, landed, flows }: { item: ThinkingItem; landed: boolean; flows: Flows }) {
  const fresh = useFresh(landed);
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
  if (item.sort === "error") return <p className="text-15 leading-6 break-words whitespace-pre-wrap text-destructive">{item.text}</p>;
  return <p className="py-1 text-center text-13 leading-5 text-pretty text-muted-foreground">{item.text}</p>;
}
