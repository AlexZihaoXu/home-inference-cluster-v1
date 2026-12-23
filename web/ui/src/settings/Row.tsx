import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

/** One setting: its name and what it does on the left, the control on the right (`below`: under them on a phone). `sub`: it belongs to
 * the one above. */
export function Row({ id, title, description, below, sub, children }: { id: string; title: string; description: ReactNode; below?: boolean; sub?: boolean; children: ReactNode }) {
  return (
    <div data-setting={title} className={cn("flex items-center justify-between gap-4 border-t py-[14px]", sub && "ml-4", below && "max-sm:flex-col max-sm:items-stretch max-sm:gap-3")}>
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

/** The buttons at the right of a row. */
export const PILL = "h-8 shrink-0 rounded-full px-3.5";

/** A group of rows with its name, where a page has several. */
export function Part({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="set-part">
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {children}
    </section>
  );
}
