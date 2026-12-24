// The slash commands above the message box, and what can come after one: in the look of the menus.

import { cn } from "@/lib/utils";
import { CheckIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import type { Choice } from "./commands";

export const optionId = (menu: string, i: number) => `${menu}-${i}`;

export function CommandMenu({ id, choices, active, onActive, onPick }: { id: string; choices: Choice[]; active: number; onActive: (i: number) => void; onPick: (c: Choice) => void }) {
  const on = useRef<HTMLDivElement>(null);
  // In braces: newer browsers give back a promise here, and React would take that for the effect's clean-up and fail.
  useEffect(() => {
    on.current?.scrollIntoView({ block: "nearest" });
  }, [active, choices]);
  return (
    // What is pressed in it doesn't take the focus from the box.
    <div onPointerDown={(e) => e.preventDefault()} className="remote-in absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-lg">
      <div id={id} role="listbox" aria-label="Commands" className="thin-scroll max-h-[min(17.5rem,40dvh)] scroll-py-1.5 overflow-y-auto overscroll-contain p-1.5">
        {choices.map((c, i) => (
          <div
            key={c.key}
            ref={i === active ? on : undefined}
            id={optionId(id, i)}
            role="option"
            aria-selected={i === active}
            onPointerMove={() => i !== active && onActive(i)}
            onClick={() => onPick(c)}
            className={cn("flex cursor-pointer items-baseline gap-3 rounded-lg px-2.5 py-2 text-[14px] leading-5", i === active && "bg-accent text-accent-foreground")}
          >
            <span className="max-w-[60%] shrink-0 truncate">
              {c.title}
              {c.takes && <span className="text-muted-foreground max-sm:hidden"> &lt;{c.takes}&gt;</span>}
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground" title={c.about || undefined}>{c.about}</span>
            {c.now && <CheckIcon className="size-4 shrink-0 self-center" aria-label="In use" />}
          </div>
        ))}
      </div>
    </div>
  );
}
