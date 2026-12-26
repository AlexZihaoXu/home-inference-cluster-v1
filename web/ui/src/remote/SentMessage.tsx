// A message that pi or one of its helpers hasn't read yet, at the end of the conversation.

import { Message, MessageActions } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { fileSize } from "@/files/model";
import { cn } from "@/lib/utils";
import { RotateCwIcon, SkipForwardIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { Sent } from "./session";
import { Bubble, ByAgent } from "./Turns";

/** What has to happen before it's read. `over`: that won't happen any more. */
type Until = "room" | "step" | "turn" | "over";
const WAITS: Record<Until, string> = { room: "pi reads it once it has made room", step: "Waiting for this step to end", turn: "Waiting for its turn", over: "It ended before it read this" };

/** Under a message that waits: for what, and on the last one a button to have it read now. Without a mouse that is always there. */
function Waits({ on, onInterrupt }: { on: Until; onInterrupt: (() => Promise<void>) | null }) {
  const [asked, setAsked] = useState(false);
  // By then pi has read it, or goes on with one that came before it.
  if (asked) return <span className="shimmer-text">Interrupting</span>;
  return (
    <>
      {on === "step" && onInterrupt && (
        <Button
          variant="ghost" size="sm" title="Stop this step, so that it's read now"
          className="h-7 rounded-full px-2.5 text-[13px] text-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
          onClick={() => (setAsked(true), void onInterrupt().then(() => setTimeout(() => setAsked(false), 3000), () => setAsked(false)))}
        >
          <SkipForwardIcon className="!size-3.5" aria-hidden />
          Interrupt
        </Button>
      )}
      <span className="remote-in">{WAITS[on]}</span>
    </>
  );
}

/** A message, until pi or a helper has read it. `waits`: for what until then. Without the rest nothing can be done with it. */
export function SentMessage({ m, waits, onInterrupt = null, again = null, onDrop }: { m: Sent; waits: Until | null; onInterrupt?: (() => Promise<void>) | null; again?: (() => void) | null; onDrop?: () => void }) {
  return (
    <Message from="user" className="remote-in pt-2 pb-0">
      {m.by && <ByAgent />}
      <Bubble
        text={m.text} cut={m.cut} pictures={m.files?.filter((f) => f.picture)} files={m.files?.filter((f) => !f.picture).map((f) => ({ name: f.name, line: f.size ? fileSize(f.size) : "Attached" }))}
        className={cn("transition-opacity duration-300", (m.state === "sending" || m.state === "failed") && "opacity-60")}
      />
      {/* As high as the row under a message that arrived. */}
      <MessageActions className="min-h-7 max-w-full justify-end px-1 text-[13px] leading-5 text-muted-foreground">
        {m.state === "failed" ? (
          <>
            <span className="min-w-0 text-destructive" role="alert">{m.why}</span>
            {again && (
              <Button variant="ghost" size="sm" className="h-7 rounded-full px-2.5 text-[13px] text-foreground" onClick={again}>
                <RotateCwIcon className="!size-3.5" aria-hidden />
                Send again
              </Button>
            )}
            <Button variant="ghost" size="icon-sm" className="size-7 rounded-full text-muted-foreground" aria-label="Take it away" onClick={onDrop}>
              <XIcon className="!size-3.5" aria-hidden />
            </Button>
          </>
        ) : m.state === "sending" && m.files ? (
          <span className="remote-late tabular-nums" role="status">{(m.part ?? 0) < 1 ? `Sending, ${Math.floor((m.part ?? 0) * 100)}%` : "pi is fetching the files"}</span>
        ) : (
          m.state === "there" && waits && <Waits on={waits} onInterrupt={onInterrupt} />
        )}
      </MessageActions>
    </Message>
  );
}
