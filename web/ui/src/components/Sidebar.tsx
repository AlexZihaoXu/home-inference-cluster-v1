// The sidebar: collapse, the mode (Chat or Code) and its switch, New chat, Search, Artifacts, Pinned, Recents and the account; in Code
// the shared sessions. On a desktop it is resizable (drag the right edge); on a phone it opens as a drawer.

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ChatSummary } from "@/lib/api";
import { leave } from "@/lib/session";
import { cn } from "@/lib/utils";
import { SETTINGS_PATH, useApp } from "@/state";
import { EllipsisIcon, LibraryIcon, LogOutIcon, PanelLeftIcon, PinIcon, PinOffIcon, SearchIcon, SettingsIcon, SquarePenIcon } from "lucide-react";
import { useRef, useState } from "react";
import { ChatMenuItems, MENU_ITEM } from "./ChatMenu";
import { ARTIFACTS_PATH, inArtifacts, modeOf, ModeName, ModeSwitch } from "./ModeSwitch";
import { useSlidingTitle } from "./SlidingTitle";
import { initialsOf } from "@/lib/initials";
import { SessionList } from "@/remote/SessionList";
import { SETTINGS_BUTTON } from "@/settings/parts";

export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 480;
export const SIDEBAR_DEFAULT = 260;

export function Sidebar({ onCollapse, onNavigate }: { onCollapse: () => void; onNavigate?: () => void }) {
  const { chats, path, navigate, setDialog } = useApp();
  const mode = modeOf(path);
  const pinned = chats.filter((c) => c.pinned);
  const recents = chats.filter((c) => !c.pinned);
  const go = (to: string) => {
    navigate(to);
    onNavigate?.();
  };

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

      <div className="px-2 pb-2">
        {mode === "chat" && (
          <>
            <Entry icon={<SquarePenIcon />} on={path === "/"} onClick={() => go("/")}>New chat</Entry>
            <Entry icon={<SearchIcon />} onClick={() => setDialog({ kind: "search" })}>Search</Entry>
          </>
        )}
        <Entry icon={<LibraryIcon />} on={inArtifacts(path)} onClick={() => go(ARTIFACTS_PATH)}>Artifacts</Entry>
      </div>

      {/* A 6 px scrollbar in a space kept for it, plus 1 px: the same 7 px as px-2, so the rows' "..." stay
          under the gear whether the list scrolls or not. */}
      <nav className="fade-end thin-scroll sidebar-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-5 pl-2 pr-px" aria-label={mode === "chat" ? "Chats" : "Sessions"}>
        {mode === "chat" ? (
          <>
            {pinned.length > 0 && <Section title="Pinned" chats={pinned} path={path} go={go} />}
            <Section title="Recents" chats={recents} path={path} go={go} empty="No chats yet" />
          </>
        ) : (
          <SessionList path={path} go={go} />
        )}
      </nav>

      <AccountRow onNavigate={onNavigate} />
    </div>
  );
}

/** What can be opened besides the list below. */
const Entry = ({ icon, on, onClick, children }: { icon: React.ReactNode; on?: boolean; onClick: () => void; children: string }) => (
  <button
    type="button"
    onClick={onClick}
    aria-current={on ? "page" : undefined}
    className={cn("flex h-9 max-md:h-12 w-full items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors hover:bg-sidebar-hover [&>svg]:size-4", on && "bg-sidebar-active hover:bg-sidebar-active")}
  >
    {icon}
    {children}
  </button>
);

/** Who is signed in: a menu with the settings and signing out; the gear goes straight to the settings. The avatar starts
 * where the chat titles do; the gear lines up with the rows' "..." buttons (26.25px from the sidebar's edge). */
function AccountRow({ onNavigate }: { onNavigate?: () => void }) {
  const { user, navigate, notify } = useApp();
  const [menuOpen, setMenuOpen] = useState(false);
  const settings = () => {
    onNavigate?.();
    navigate(SETTINGS_PATH);
  };
  return (
    <div className="shrink-0 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <div className={cn("flex h-11 items-center rounded-xl transition-colors hover:bg-sidebar-hover", menuOpen && "bg-sidebar-active hover:bg-sidebar-active")}>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label={`Account, ${user.name}`} className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-xl pr-2 pl-2.5 text-left">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">{initialsOf(user.name)}</span>
              <span className="min-w-0 flex-1 truncate">{user.name}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="max-w-[min(20rem,calc(100vw-1rem))] min-w-52 rounded-2xl p-1.5">
            <div className="truncate px-2.5 pt-1.5 pb-2 text-13 text-muted-foreground">{user.email}</div>
            <DropdownMenuItem className={MENU_ITEM} onSelect={settings}>
              <SettingsIcon />
              Settings
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className={MENU_ITEM} onSelect={() => void leave().catch((err: Error) => notify(`Couldn't sign out: ${err.message}`))}>
              <LogOutIcon />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <button
          type="button"
          id={SETTINGS_BUTTON}
          aria-label="Settings"
          onClick={settings}
          className="mr-[7px] flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-active hover:text-foreground"
        >
          <SettingsIcon className="size-[18px]" aria-hidden />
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
      <h2 className="px-2.5 pb-1.5 max-md:text-13 max-md:font-medium text-muted-foreground">{title}</h2>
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
  const title = chat.title ?? "New chat";
  const { node: name, measure } = useSlidingTitle(title);

  return (
    <div
      className={cn(
        "group/row relative flex h-9 max-md:h-12 items-center rounded-lg transition-colors hover:bg-sidebar-hover",
        (active || menuOpen) && "bg-sidebar-active hover:bg-sidebar-active",
      )}
      onMouseEnter={measure}
      onMouseLeave={measure}
    >
      <button
        type="button"
        onClick={() => go(`/c/${chat.id}`)}
        // As much room at the right as at the left, less when the buttons follow.
        className={cn("flex h-full min-w-0 flex-1 items-center pl-2.5 text-left", menuOpen ? "pr-1" : "pr-2.5 group-hover/row:pr-1 [@media(hover:none)]:pr-1")}
        title={title}
      >
        {name}
        {chat.running && <span className="ml-2 size-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-label="Writing" />}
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
