import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useState } from "react";
import { exact, isShort, short } from "./format";

/** A number of tokens, shortened; the exact one shows on hover, tap or (with `focusable`) focus, and is what's read out.
 * `inLink`: a click goes to the row's link. */
export function Amount({ n, focusable = false, inLink = false }: { n: number; focusable?: boolean; inLink?: boolean }) {
  const [open, setOpen] = useState(false);
  if (isShort(n)) return <>{exact(n)}</>;
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <span className="use-exact" tabIndex={focusable ? 0 : undefined} onClick={(e) => {
          if (inLink) return;
          e.preventDefault(); // else the tooltip closes on a click
          setOpen(true);
        }}>
          <span aria-hidden>{short(n)}</span>
          <span className="sr-only">{exact(n)}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-[13px] tabular-nums">
        {exact(n)}
      </TooltipContent>
    </Tooltip>
  );
}
