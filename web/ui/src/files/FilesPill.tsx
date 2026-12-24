// "Files 3" above the message box, on a phone. (On a desktop a button at the top right does that: components/PanelButton.tsx.)

import type { FileInfo } from "@/lib/api";
import { cn } from "@/lib/utils";
import { LayersIcon } from "lucide-react";
import { useState } from "react";

/** Whether there is anything to show. Pictures alone are in the messages. */
export const hasFiles = (files: readonly FileInfo[], folders: readonly string[]) => files.some((f) => f.upload?.way !== "picture") || folders.some((f) => f !== "uploads");

export function FilesPill({ count, open, onClick }: { count: number; open: boolean; onClick: () => void }) {
  // Fades in when the chat gets its first file, not when a chat with files opens.
  const [appears, setAppears] = useState(true);
  return (
    <button type="button" className={cn("file-pill", appears && "file-in")} onAnimationEnd={() => setAppears(false)} aria-pressed={open} data-on={open || undefined} onClick={onClick}>
      <LayersIcon className="size-4" aria-hidden />
      <span>Files <span className="text-muted-foreground">{count}</span></span>
    </button>
  );
}
