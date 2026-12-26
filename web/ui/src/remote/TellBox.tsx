// The box below an opened helper, to write to it: ReplyBox.tsx in small, without files and commands. Typing somewhere
// else still goes to pi itself.

import { CopyMessageButton } from "@/components/CopyCode";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { ArrowUpIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { draftOf, saveDraft } from "./drafts";
import { MOST, TooLong } from "./ReplyBox";
import { hears, type Tells } from "./helpers";
import { runs } from "./running";
import type { PlacedHelper } from "./types";
import { tell } from "./use-sent";

const MOST_PX = 144;

/** Folds away once the helper can't be written to any more. What was written and not sent stays until the helper is closed. `off`: nothing can be sent just now. */
export function TellBox({ id, h, tells, off }: { id: string; h: PlacedHelper; tells: Tells; off: boolean }) {
  const { notify } = useApp();
  const key = `${id} ${h.id}`;
  const [text, setText] = useState(() => draftOf(key));
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const touch = matchMedia("(hover: none)").matches;
  const reads = hears(h, tells);
  const left = !reads && text !== "";
  const over = text.trim().length - MOST;
  const can = reads && !off && !sending && text.trim() !== "" && over <= 0;

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MOST_PX)}px`;
  }, [text]);
  const ended = useRef(!reads);
  ended.current = !reads;
  useEffect(() => () => void (ended.current && saveDraft(key, "")), [key]);

  const write = (to: string) => {
    saveDraft(key, to);
    setText(to);
  };
  const send = () => {
    if (!can) return;
    const what = text.trim();
    write("");
    setSending(true);
    area.current?.focus({ preventScroll: true });
    tell(id, h.id, what).catch((err: Error) => {
      notify(err.message);
      // Before what was written since.
      write([what, draftOf(key)].filter(Boolean).join("\n"));
    }).finally(() => setSending(false));
  };
  const shown = reads || left;
  return (
    <div className="remote-fold shrink-0" data-folds={!shown || undefined} inert={!shown}>
      <div>
        <div className="px-3 pt-1 pb-[max(0.75rem,var(--home))]">
          {left && <p role="status" className="remote-in px-2 pb-2 text-[13px] leading-5 text-muted-foreground">{h.state === "stopping" ? "This subagent is being stopped" : "This subagent has ended"}, so this can't be sent any more.</p>}
          <div className="flex items-end gap-1 rounded-[25px] border bg-card p-1.5">
            <textarea
              ref={area}
              value={text}
              rows={1}
              readOnly={!reads}
              aria-label="Message for the subagent"
              placeholder={h.state === "waiting" ? "It reads this when it begins" : runs(h) ? "It reads this after its step" : "Ask it more"}
              onChange={(e) => write(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.shiftKey || touch || e.nativeEvent.isComposing) return;
                e.preventDefault();
                send();
              }}
              className="thin-scroll block min-h-8 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-1 text-[14px] leading-6 outline-none placeholder:text-muted-foreground read-only:text-muted-foreground [@media(hover:none)]:text-[16px]"
            />
            {left ? <CopyMessageButton text={text} side="top" className="size-8 rounded-full" /> : (
              <button
                type="button"
                onClick={send}
                disabled={!can}
                aria-label="Send to the subagent"
                className={cn("relative flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-icon transition-opacity hover:opacity-90 [@media(hover:none)]:after:absolute [@media(hover:none)]:after:-inset-2", !can && "bg-disabled text-disabled-foreground hover:opacity-100")}
              >
                <ArrowUpIcon className="size-4" strokeWidth={2.25} />
              </button>
            )}
          </div>
          <TooLong by={over} />
        </div>
      </div>
    </div>
  );
}
