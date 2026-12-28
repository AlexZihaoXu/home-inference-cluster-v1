// What one helper does, live, with the same parts as the conversation. There is nothing to answer here; what one writes to it: TellBox.tsx.

import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { SourcesContext } from "@/components/SourceChip";
import { ONCE_A_SECOND } from "@/lib/smooth-config";
import { cn } from "@/lib/utils";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "@/state";
import { remote } from "./calls";
import { hears, type Tells, unreadOf, writing } from "./helpers";
import { HasHelpersContext } from "./HelperSteps";
import { AnsweringContext } from "./Question";
import { runs } from "./running";
import { PicturesContext } from "./SeenPictures";
import { AtTheEnd, SentMessage } from "./SentMessage";
import { type Sent, type Turn, turnsOf } from "./session";
import { Thinks } from "./Thinks";
import { PaceContext, Turns } from "./Turns";
import type { PlacedHelper } from "./types";
import { useHelper } from "./use-helper";
import { useTold } from "./use-sent";
import { sourcesOf } from "./web-items";

const READ_ONLY = { answer: null, where: "the computer" };

/** `tells`: helpers.ts. `off`: nothing can be asked of pi just now. `small`: in the strip, which says already what it was asked. */
export function HelperView({ id, h, tells, off, small }: { id: string; h: PlacedHelper; tells: Tells; off: boolean; small?: boolean }) {
  const { notify } = useApp();
  const { steps, trouble } = useHelper(id, h.id, !off);
  const items = steps?.items ?? null;
  const on = h.state === "running";
  const { read, unread } = useMemo(() => { const u = unreadOf(items ?? []); return on ? { ...u, read: writing(u.read) } : u; }, [items, on]);
  const { told, keyOf } = useTold(id, h.id, items);
  const before = useRef<Turn[]>([]);
  const turns = useMemo(() => (before.current = turnsOf(read.slice(small && read[0]?.kind === "user" ? 1 : 0), before.current)), [read, small]);
  const sources = useMemo(() => sourcesOf(items ?? []), [items]);
  const works = h.state === "running" || h.state === "stopping";
  // It opens at its end; later the view glides there.
  const [landed, setLanded] = useState(false);
  const there = items !== null;
  useEffect(() => {
    if (!there) return;
    const t = setTimeout(() => setLanded(true), 600);
    return () => clearTimeout(t);
  }, [there]);
  const interrupt = tells === "all" && !off && on && hears(h, tells) ? () => remote.interruptHelper(id, h.id).then(() => {}, (err: Error) => { notify(err.message); throw err; }) : null;
  const waits: Sent[] = [...unread.map((m): Sent => ({ key: keyOf(m.id), text: m.text, cut: m.cut, state: "there", after: null, ...(m.by ? { by: m.by, who: m.who, asks: m.asks } : {}) })), ...told];
  if (!items?.length && !told.length) {
    const words = trouble ?? (h.state === "waiting" ? "It begins once another subagent is done. How many work at once can be changed in pi: /hic subagents" : items && !runs(h) ? "It has done nothing." : null);
    if (words) return <p role="status" className={cn("remote-in py-3 text-13 leading-5 text-muted-foreground", small ? "px-3.5" : "px-[18px]")}>{words}</p>;
    return <p className={cn("remote-late flex py-4", small ? "px-3.5" : "px-[18px]")} role="status" aria-label="Loading"><span className="pending-dot" aria-hidden /></p>;
  }
  return (
    <Conversation resize={landed ? "smooth" : "instant"} className="helper-view remote-in h-full" data-still={off || !works || undefined} aria-label="What the subagent does">
      {/* (Its scroll area keeps 10 px at both sides for the bar.) */}
      <ConversationContent scrollClassName="thin-scroll" className={cn("w-full gap-0", small ? "px-1 pt-1.5 pb-1.5" : "px-3.5 pt-3 pb-6 sm:px-2")}>
        {/* On a phone the lists leave it out. */}
        {!small && h.model && <p className="pb-3 text-center text-13 text-muted-foreground sm:hidden">{h.model}{h.level && ` (${h.level})`}</p>}
        {steps?.cut && <p className="pb-3 text-center text-13 text-muted-foreground">Only the newest steps are shown.</p>}
        <HasHelpersContext.Provider value={false}>
          <PicturesContext.Provider value={null}>
            <AnsweringContext.Provider value={READ_ONLY}>
              <SourcesContext.Provider value={sources}>
                <PaceContext.Provider value={ONCE_A_SECOND}>
                  <Turns turns={turns} landed={landed} busy={works} />
                </PaceContext.Provider>
              </SourcesContext.Provider>
            </AnsweringContext.Provider>
          </PicturesContext.Provider>
        </HasHelpersContext.Provider>
        {works && !off && <Thinks items={read} />}
        {waits.length > 0 && (
          <AtTheEnd end={small ? "0.375rem" : "1.5rem"}>
            {waits.map((m, i) => (
              <SentMessage key={m.key} m={m} waits={!runs(h) ? "over" : h.state === "waiting" ? "turn" : "step"} onInterrupt={i === waits.length - 1 ? interrupt : null} />
            ))}
          </AtTheEnd>
        )}
      </ConversationContent>
      <ConversationScrollButton />
    </Conversation>
  );
}
