// A button for what can't be undone, on the rows of the panel.

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { useEffect, useState } from "react";

/** So long the second press counts. */
const SURE_MS = 4000;
/** Pressed twice, as in pi's /ps: it's beside what one touches to open the row. */
export function Twice({ word, off, small, does }: { word: string; off: boolean; small?: boolean; does: () => Promise<unknown> }) {
  const { notify } = useApp();
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const t = setTimeout(() => setSure(false), SURE_MS);
    return () => clearTimeout(t);
  }, [sure]);
  const press = () => {
    if (sure) does().catch((err: Error) => notify(err.message));
    setSure(!sure);
  };
  return (
    <Button variant="ghost" size="sm" disabled={off} onClick={press} onBlur={() => setSure(false)} className={cn("shrink-0 rounded-full text-[13px]", small ? "h-7 px-2" : "h-8 px-3", sure ? "text-destructive hover:text-destructive" : "text-muted-foreground hover:text-foreground")}>
      {/* As wide as the longer word all the time. */}
      <span className="grid">
        <span className={cn("col-start-1 row-start-1", sure && "invisible")}>{word}</span>
        <span className={cn("col-start-1 row-start-1", !sure && "invisible")}>{word} it?</span>
      </span>
    </Button>
  );
}
