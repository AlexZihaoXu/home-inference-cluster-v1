import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

/** One setting: its name and what it does on the left, the control on the right (`below`: under them on a phone). */
export function Row({ id, title, description, below, children }: { id: string; title: string; description: ReactNode; below?: boolean; children: ReactNode }) {
  return (
    <div className={cn("flex items-center justify-between gap-4 border-t py-[14px]", below && "max-sm:flex-col max-sm:items-stretch max-sm:gap-3")}>
      <div className="min-w-0">
        <div id={id} className="text-sm leading-5 font-medium">
          {title}
        </div>
        <div className="mt-0.5 text-[13px] leading-[18px] text-muted-foreground">{description}</div>
      </div>
      {children}
    </div>
  );
}
