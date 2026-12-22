// Chat or Code (reference: INF-1 screenshots 21 and 22): the mode's name in the sidebar's header and the
// two-icon switch at its right. Code is a later feature: for now its page only says so.

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { CodeXmlIcon, MessagesSquareIcon } from "lucide-react";
import { useEffect } from "react";

export type Mode = "chat" | "code";
export const CODE_PATH = "/code";
export const modeOf = (path: string): Mode => (path === CODE_PATH || path.startsWith(`${CODE_PATH}/`) ? "code" : "chat");

/** The chat page to go back to from Code (until the app is reloaded). */
let lastChatPath = "/";

const MODES = [
  { mode: "chat", label: "Chat", Icon: MessagesSquareIcon },
  { mode: "code", label: "Code", Icon: CodeXmlIcon },
] as const;

/** Changes mode; Chat opens where it was left. */
export function useMode(): [Mode, (m: Mode) => void] {
  const { path, navigate } = useApp();
  const mode = modeOf(path);
  useEffect(() => {
    if (mode === "chat") lastChatPath = path;
  }, [mode, path]);
  return [mode, (m) => m !== mode && navigate(m === "code" ? CODE_PATH : lastChatPath)];
}

export function ModeName({ mode }: { mode: Mode }) {
  return (
    <span className="min-w-0 truncate font-serif text-[20px] leading-7 font-medium" aria-live="polite">
      {mode === "code" ? "Code" : "Chat"}
    </span>
  );
}

export function ModeSwitch() {
  const [mode, setMode] = useMode();
  return (
    <nav aria-label="Mode" className="relative flex shrink-0 rounded-lg bg-sidebar-active/70 p-0.5">
      {/* The raised part glides to the chosen side. */}
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-0.5 left-0.5 w-8 rounded-md bg-card shadow-sm transition-transform duration-200 ease-out motion-reduce:transition-none dark:bg-foreground/18 dark:shadow-none",
          mode === "code" && "translate-x-8",
        )}
      />
      {MODES.map(({ mode: m, label, Icon }) => (
        <Tooltip key={m}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={label}
              aria-current={mode === m ? "page" : undefined}
              onClick={() => setMode(m)}
              className={cn(
                "relative flex h-7 w-8 items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                mode === m ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-4" aria-hidden />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{m === "code" ? "Code (coming later)" : label}</TooltipContent>
        </Tooltip>
      ))}
    </nav>
  );
}

export function CodePage() {
  const [, setMode] = useMode();
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 pb-[12vh] text-center">
      <CodeXmlIcon className="mb-4 size-8 text-muted-foreground" strokeWidth={1.5} aria-hidden />
      <h1 className="font-serif text-[1.75rem] leading-tight">Code is coming later</h1>
      <p className="mt-2 max-w-sm text-[15px] text-muted-foreground">This is where you'll work on code. For now, everything happens in Chat.</p>
      <Button variant="outline" className="mt-6 rounded-full" onClick={() => setMode("chat")}>
        Back to Chat
      </Button>
    </div>
  );
}
