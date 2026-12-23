// The box for a message to pi, in the look of the chat's (Composer.tsx). It sends while pi works, too.

import { cn } from "@/lib/utils";
import { typeToFocus } from "@/lib/type-to-focus";
import { ArrowUpIcon, SquareIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { draftOf, saveDraft } from "./drafts";

const MOST_PX = 240;
/** The server takes this many characters. */
const MOST = 64_000;

export function ReplyBox({ id, where, working, off, onSend, onStop }: {
  id: string;
  where: string;
  working: boolean;
  /** Nothing can be sent just now. */
  off: boolean;
  onSend: (text: string) => void;
  onStop: () => Promise<unknown>;
}) {
  const [text, setText] = useState(() => draftOf(id));
  const [stopping, setStopping] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const touch = matchMedia("(hover: none)").matches;

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MOST_PX)}px`;
  }, [text]);
  useEffect(() => saveDraft(id, text), [id, text]);
  useEffect(() => {
    if (!touch) area.current?.focus({ preventScroll: true });
  }, [touch]);
  useEffect(() => typeToFocus(() => area.current), []);
  useEffect(() => {
    if (!working) setStopping(false);
  }, [working]);

  const over = text.trim().length - MOST;
  const can = !off && text.trim() !== "" && over <= 0;
  const send = () => {
    if (!can) return;
    onSend(text.trim());
    setText("");
    area.current?.focus();
  };
  const stop = () => {
    setStopping(true);
    onStop().catch(() => setStopping(false));
  };
  const box = (
    <div className="remote-in flex items-end gap-1.5 rounded-[28px] border bg-card p-2 shadow-[0_2px_12px_rgba(0,0,0,0.05)]">
      <textarea
        ref={area}
        value={text}
        rows={1}
        aria-label="Message"
        placeholder={working ? "pi reads it after this step" : where.length > 18 ? "Message pi" : `Message pi on ${where}`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !touch && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
        className="thin-scroll block min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 pr-1 pl-3 text-[16px] leading-6 outline-none placeholder:text-muted-foreground md:text-[15px]"
      />
      {working && (
        <button
          type="button"
          onClick={stop}
          disabled={stopping || off}
          aria-label="Stop"
          title="Stop what pi is doing"
          className="remote-in flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-85 disabled:opacity-40"
        >
          <SquareIcon className="size-3.5 fill-current" />
        </button>
      )}
      <button
        type="button"
        onClick={send}
        disabled={!can}
        aria-label="Send"
        className={cn("flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-icon transition-opacity hover:opacity-90", !can && "bg-disabled text-disabled-foreground hover:opacity-100")}
      >
        <ArrowUpIcon className="size-[18px]" strokeWidth={2.25} />
      </button>
    </div>
  );
  return (
    <div>
      {box}
      {over > 0 && <p role="alert" className="px-2 pt-2 text-[13px] leading-5 text-destructive">Too long by {over.toLocaleString("en-US")} {over === 1 ? "character" : "characters"}. A message can have {MOST.toLocaleString("en-US")}.</p>}
    </div>
  );
}
