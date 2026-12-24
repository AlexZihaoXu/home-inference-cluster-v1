// The button at the right end of the top bar that opens and closes the panel beside the page (files/panel-host.tsx).

import { cn } from "@/lib/utils";
import { PanelRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

/** `there`: there is something to open; it takes its room slowly when it comes. `mark`: a number beside it, and `of` what. */
export function PanelButton({ label, there = true, open, mark = 0, of = "running", icon, onClick }: { label: string; there?: boolean; open: boolean; mark?: number; of?: string; icon?: ReactNode; onClick: () => void }) {
  return (
    <div inert={!there} className={cn(SLIDES, there ? "grid-cols-[1fr] opacity-100" : "grid-cols-[0fr] opacity-0")}>
      <div className="flex min-w-0 overflow-clip [overflow-clip-margin:4px]">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={mark > 0 ? `${label}, ${mark} ${of}` : label}
              aria-expanded={open}
              onClick={onClick}
              className={cn("h-9 w-auto min-w-9 gap-0 px-2 text-foreground/80 hover:bg-sidebar-hover", open && "bg-sidebar-active")}
            >
              {icon ?? <PanelRightIcon className="size-[18px] shrink-0" aria-hidden />}
              <span className={cn(SLIDES, mark > 0 ? "grid-cols-[1fr] opacity-100" : "grid-cols-[0fr] opacity-0")} aria-hidden>
                <span className="min-w-0 overflow-hidden text-[13px] leading-5 font-normal tabular-nums"><span className="pl-1.5">{Math.max(1, mark)}</span></span>
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{open ? "Close" : label}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
const SLIDES = "grid shrink-0 transition-[grid-template-columns,opacity] duration-200 ease-out motion-reduce:transition-none";
