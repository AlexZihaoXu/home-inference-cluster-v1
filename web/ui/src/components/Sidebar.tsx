// The sidebar: collapse, the mode (Chat or Code) and its switch, New chat, Search, Pinned, Recents and the account.
// On a desktop it is resizable (drag the right edge); on a phone it opens as a drawer.

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ChatSummary } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { EllipsisIcon, PanelLeftIcon, PinIcon, PinOffIcon, SearchIcon, SettingsIcon, SquarePenIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ChatMenuItems } from "./ChatMenu";
import { modeOf, ModeName, ModeSwitch } from "./ModeSwitch";
import { SETTINGS_BUTTON } from "./Settings";

export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 480;
export const SIDEBAR_DEFAULT = 260;

export function Sidebar({ onCollapse, onNavigate }: { onCollapse: () => void; onNavigate?: () => void }) {
  const { boot, chats, path, navigate, setDialog } = useApp();
  const mode = modeOf(path);
  const pinned = chats.filter((c) => c.pinned);
  const recents = chats.filter((c) => !c.pinned);
  const go = (to: string) => {
    navigate(to);
    onNavigate?.();
  };
  const initials = (boot?.user.name ?? "")
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar">
      {/* px-2 puts the collapse icon above the rows' icons, and in the same place as the top bar's when closed. */}
      <div className="flex h-14 shrink-0 items-center px-2">
        <IconButton label="Close sidebar" onClick={onCollapse}>
          <PanelLeftIcon />
        </IconButton>
        <div className="flex min-w-0 flex-1 pr-1">
          <ModeName mode={mode} />
        </div>
        <ModeSwitch />
      </div>

      {mode === "chat" && (
        <div className="px-2 pb-2">
          <button
            type="button"
            onClick={() => go("/")}
            className={cn(
              "flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors hover:bg-sidebar-hover",
              path === "/" && "bg-sidebar-active",
            )}
          >
            <SquarePenIcon className="size-4" />
            New chat
          </button>
          <button
            type="button"
            onClick={() => setDialog({ kind: "search" })}
            className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors hover:bg-sidebar-hover"
          >
            <SearchIcon className="size-4" />
            Search
          </button>
        </div>
      )}

      {/* A 6 px scrollbar in a space kept for it, plus 1 px: the same 7 px as px-2, so the rows' "..." stay
          under the gear whether the list scrolls or not. */}
      <nav className="fade-end thin-scroll sidebar-scroll min-h-0 flex-1 overflow-y-auto pb-5 pl-2 pr-px" aria-label="Chats">
        {mode === "chat" ? (
          <>
            {pinned.length > 0 && <Section title="Pinned" chats={pinned} path={path} go={go} />}
            <Section title="Recents" chats={recents} path={path} go={go} empty="No chats yet" />
          </>
        ) : (
          <p className="px-2.5 pt-2 text-muted-foreground">Nothing here yet</p>
        )}
      </nav>

      {/* The account row opens the settings. The avatar starts where the chat titles do; the gear lines up
          with the rows' "..." buttons (26.25px from the sidebar's edge). */}
      <div className="shrink-0 px-2 pb-2">
        <button
          type="button"
          id={SETTINGS_BUTTON}
          aria-label={`Settings, ${boot?.user.name ?? "account"}`}
          onClick={() => {
            onNavigate?.();
            setDialog({ kind: "settings" });
          }}
          className="flex h-11 w-full min-w-0 items-center gap-2.5 rounded-xl pr-[10.25px] pl-2.5 text-left transition-colors hover:bg-sidebar-hover"
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
            {initials}
          </span>
          <span className="min-w-0 flex-1 truncate">{boot?.user.name}</span>
          <SettingsIcon className="size-[18px] shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </div>
    </div>
  );
}

function Section({
  title, chats, path, go, empty,
}: {
  title: string;
  chats: ChatSummary[];
  path: string;
  go: (to: string) => void;
  empty?: string;
}) {
  return (
    <section className="mt-4 first:mt-2">
      <h2 className="px-2.5 pb-1.5 text-muted-foreground">{title}</h2>
      {chats.length === 0 && empty && <p className="px-2.5 py-1 text-muted-foreground">{empty}</p>}
      <ul>
        {chats.map((c) => (
          <li key={c.id}>
            <ChatRow chat={c} active={path === `/c/${c.id}`} go={go} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ChatRow({ chat, active, go }: { chat: ChatSummary; active: boolean; go: (to: string) => void }) {
  const { togglePin } = useApp();
  const [menuOpen, setMenuOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);
  const title = chat.title ?? "New chat";

  // How far the title must scroll so its end shows (measured on hover, when the buttons take space).
  const measure = () => {
    if (box.current && text.current) setOverflow(Math.max(0, text.current.scrollWidth - box.current.clientWidth));
  };
  useLayoutEffect(measure, [title]);

  const style = { "--overflow": `${overflow}px`, "--scroll-time": `${Math.max(0.6, overflow / 45)}s` } as CSSProperties;

  return (
    <div
      className={cn(
        "group/row relative flex h-9 items-center rounded-lg transition-colors hover:bg-sidebar-hover",
        (active || menuOpen) && "bg-sidebar-active hover:bg-sidebar-active",
      )}
      onMouseEnter={() => requestAnimationFrame(measure)}
    >
      <button
        type="button"
        onClick={() => go(`/c/${chat.id}`)}
        className="flex h-full min-w-0 flex-1 items-center pl-2.5 pr-1 text-left"
        title={title}
      >
        <span ref={box} className="min-w-0 flex-1 overflow-hidden whitespace-nowrap">
          <span ref={text} className="title-scroll inline-block" data-overflow={overflow > 0} style={style}>
            {title}
          </span>
        </span>
        {chat.running && <span className="ml-1.5 size-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-label="Writing" />}
      </button>
      <div
        className={cn(
          "hidden shrink-0 items-center pr-[7px] group-hover/row:flex [@media(hover:none)]:flex",
          menuOpen && "flex",
        )}
      >
        <IconButton label={chat.pinned ? "Unpin" : "Pin"} size="sm" onClick={() => void togglePin(chat)}>
          {chat.pinned ? <PinOffIcon /> : <PinIcon />}
        </IconButton>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="size-7 hover:bg-sidebar-active" aria-label="Chat options">
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-44 rounded-2xl p-1.5">
            <ChatMenuItems chat={chat} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

export function IconButton({
  label, onClick, children, size = "md", className,
}: {
  label: string;
  onClick?: () => void;
  children: React.ReactNode;
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          onClick={onClick}
          className={cn(size === "sm" ? "size-7" : "size-9", "text-foreground/80 hover:bg-sidebar-hover [&_svg:not([class*='size-'])]:size-[18px]", className)}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** The drag handle on the sidebar's right edge. */
export function ResizeHandle({ width, onWidth }: { width: number; onWidth: (w: number) => void }) {
  const start = useRef<{ x: number; w: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={width}
      tabIndex={0}
      className="absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-transparent hover:after:bg-border"
      onPointerDown={(e) => {
        e.preventDefault();
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, w: width };
        document.body.style.cursor = "col-resize";
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        onWidth(clamp(start.current.w + e.clientX - start.current.x));
      }}
      onPointerUp={() => {
        start.current = null;
        document.body.style.cursor = "";
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onWidth(clamp(width - 16));
        if (e.key === "ArrowRight") onWidth(clamp(width + 16));
      }}
    />
  );
}

export const clamp = (w: number) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(w)));
