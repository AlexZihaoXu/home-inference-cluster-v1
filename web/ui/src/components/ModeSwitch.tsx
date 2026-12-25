// Chat or Code (reference: INF-1 screenshots 21 and 22): the mode's name in the sidebar's header and the
// two-icon switch at its right. Code is pi's sessions, followed from here (src/remote/).

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { CodeXmlIcon, MessagesSquareIcon } from "lucide-react";
import { useEffect } from "react";

export type Mode = "chat" | "code";
export const CODE_PATH = "/code";
export const ARTIFACTS_PATH = "/artifacts";
const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);
/** The page of the artifacts belongs to both. */
export const inArtifacts = (path: string) => under(path, ARTIFACTS_PATH);
let lastMode: Mode = "chat";
export const modeOf = (path: string): Mode => (inArtifacts(path) ? lastMode : under(path, CODE_PATH) ? "code" : "chat");

/** The pages to go back to (until the app is reloaded). */
let lastChatPath = "/";
let lastCodePath = CODE_PATH;

const MODES = [
  { mode: "chat", label: "Chat", Icon: MessagesSquareIcon },
  { mode: "code", label: "Code", Icon: CodeXmlIcon },
] as const;

/** Changes mode; each opens where it was left. */
export function useMode(): [Mode, (m: Mode) => void] {
  const { path, navigate } = useApp();
  const mode = modeOf(path);
  const between = inArtifacts(path);
  useEffect(() => {
    if (between) return;
    lastMode = mode;
    if (mode === "chat") lastChatPath = path;
    else lastCodePath = path;
  }, [mode, path, between]);
  return [mode, (m) => (between || m !== mode) && navigate(m === "code" ? lastCodePath : lastChatPath)];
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
  const between = inArtifacts(useApp().path);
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
              aria-current={mode === m && !between ? "page" : undefined}
              onClick={() => setMode(m)}
              className={cn(
                "relative flex h-7 w-8 items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                mode === m ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-4" aria-hidden />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{label}</TooltipContent>
        </Tooltip>
      ))}
    </nav>
  );
}
