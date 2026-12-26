// Layout: the sidebar (resizable on a desktop, a drawer on a phone), the top bar with the chat's title
// menu and the incognito toggle, and the home or chat page, or in Code a session of pi.

import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useDrawerSwipe } from "@/hooks/use-drawer-swipe";
import { useIsMobile } from "@/hooks/use-mobile";
import { api, type ChatSummary } from "@/lib/api";
import { prefs } from "@/lib/prefs";
import { packDraft } from "@/lib/draft";
import { checkSession, googleSignIn, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { SettingsLayer } from "@/settings/SettingsPage";
import { goSignIn } from "@/google/trip";
import { AppProvider, useApp } from "@/state";
import { ChevronDownIcon, PanelLeftIcon, SquarePenIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { AppDialogs, ChatMenuItems } from "./components/ChatMenu";
import { ChatPage } from "./components/ChatPage";
import { InlineCodeCopy } from "./components/CopyCode";
import { LinkDialogHost } from "./components/LinkDialog";
import { Composer } from "./components/Composer";
import { ChooseOwnPassword, CreateAdmin, SetupClosed, SignIn, Unreachable } from "./components/SignIn";
import { IncognitoIcon } from "./components/IncognitoIcon";
import { ArtifactsPage } from "./artifacts/ArtifactsPage";
import { ArtifactsButton, ArtifactsPanel } from "./artifacts/ArtifactsPanel";
import { CODE_PATH, inArtifacts, type Mode, modeOf } from "./components/ModeSwitch";
import { setTabTitle } from "./lib/tab-title";
import { PanelPlace, TopPlace } from "./files/panel-host";
import { CodePage, SessionButtons, SessionHead, sessionOf } from "./remote/CodePage";
import { useRows } from "./remote/rows";
import { useOpened, useSeen } from "./notifications/page";
import type { Row } from "./remote/types";
import { clamp, IconButton, ResizeHandle, Sidebar, SIDEBAR_DEFAULT } from "./components/Sidebar";

const WIDTH_KEY = "sidebar-width";
const OPEN_KEY = "sidebar-open";

/** The app for whoever is signed in, else the page to get in. */
export function App() {
  const s = useSession();
  useEffect(() => void checkSession(), []);
  // Signed out: no chat's name stays behind in the tab.
  const outside = s.kind === "out" || s.kind === "ended";
  useEffect(() => {
    if (outside) setTabTitle("Chat");
  }, [outside]);
  if (s.kind === "loading") return null;
  if (s.kind === "unreachable") return <Unreachable message={s.message} />;
  if (outside && googleSignIn()) return <ToGoogle ended={s.kind === "ended"} />;
  if (s.kind === "ended") return <SignIn product={s.product} ended={s.user} />;
  if (s.kind === "out") return s.setup === "open" ? <CreateAdmin until={s.until} /> : s.setup === "closed" ? <SetupClosed /> : <SignIn product={s.product} />;
  if (s.user.mustChangePassword) return <ChooseOwnPassword user={s.user} />;
  return (
    <AppProvider key={s.user.id} product={s.product} user={s.user}>
      <TooltipProvider delayDuration={400}>
        <Shell />
      </TooltipProvider>
    </AppProvider>
  );
}

/** To the page with Google's button. (After the chat is gone from the page, which leaves its draft.) */
function ToGoogle({ ended }: { ended: boolean }) {
  useEffect(() => {
    if (ended) packDraft();
    goSignIn(ended);
  }, [ended]);
  return null;
}

function Shell() {
  const { path, settings, navigate, notice, bootError, chats } = useApp();
  const shows = settings?.path ?? path;
  useSeen(shows);
  useOpened(shows, navigate);
  const mobile = useIsMobile();
  const [width, setWidth] = useState(() => clamp(Number(localStorage.getItem(WIDTH_KEY)) || SIDEBAR_DEFAULT));
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== "0");
  const [drawer, setDrawer] = useState(false);
  useDrawerSwipe(mobile, mobile && drawer, setDrawer);
  const [chat, setChat] = useState<ChatSummary | null>(null);
  const [top, setTop] = useState<HTMLElement | null>(null);
  const chatId = /^\/c\/([A-Za-z0-9]{1,32})$/.exec(path)?.[1] ?? null;
  const mode = modeOf(path);
  const kept = inArtifacts(path);
  // The tab says where one is. An incognito chat's name stays out of it: the browser's history keeps titles.
  // While a chat loads, the list knows its name; if that doesn't either, the tab stays as it is.
  const listed = chats.find((c) => c.id === chatId);
  const shown = chat && chat.id === chatId ? { ...chat, title: listed?.title ?? chat.title } : listed;
  const sessions = useRows(mode === "code");
  const session = sessions?.find((r) => r.id === sessionOf(path)) ?? null;
  const here = kept ? "Artifacts" : mode === "code" ? (!sessions ? null : (session?.name ?? "Code")) : !chatId ? "Chat" : !shown ? null : shown.incognito ? "Chat" : (shown.title ?? "New chat");
  useEffect(() => {
    if (here !== null) setTabTitle(here);
  }, [here, path]);

  useEffect(() => localStorage.setItem(WIDTH_KEY, String(width)), [width]);
  useEffect(() => localStorage.setItem(OPEN_KEY, open ? "1" : "0"), [open]);
  useEffect(() => {
    if (!chatId) setChat(null);
  }, [chatId]);
  // On a phone, Code without a session has nothing but the list to go on with, so the drawer opens by itself.
  const choosing = mobile && path === CODE_PATH && !!sessions?.length;
  useEffect(() => {
    if (choosing) setDrawer(true);
  }, [choosing]);
  const onChat = useCallback((c: ChatSummary | null) => setChat(c), []);

  // Behind the clock of an installed app is the colour of what is at the top: the drawer's while the page is off it.
  useEffect(() => {
    if (!mobile || !drawer) return;
    const meta = document.querySelector('meta[name="theme-color"]'), was = meta?.getAttribute("content");
    const now = getComputedStyle(document.documentElement).getPropertyValue("--sidebar").trim();
    if (!meta || !was || !now) return;
    meta.setAttribute("content", now);
    return () => void (meta.getAttribute("content") === now && meta.setAttribute("content", was));
  }, [mobile, drawer]);

  // Opening and closing slides (index.css .slide-*); only then, so dragging the edge follows the pointer.
  const [sliding, setSliding] = useState(false);
  const slideTo = (next: boolean) => {
    setSliding(true);
    setOpen(next);
  };

  return (
    <>
    {/* Under open settings the chat stays as it is, with its draft and place, but can't be reached. */}
    <div data-app data-aside={mobile && drawer} className="flex h-dvh w-full overflow-hidden" inert={settings !== null}>
      {!mobile && (
        <aside
          className={cn("relative shrink-0", sliding && "slide-width")}
          style={{ width: open ? width : 0 }}
          inert={!open}
          onTransitionEnd={(e) => e.target === e.currentTarget && setSliding(false)}
        >
          {/* The panel keeps its width and hangs on the right edge, so it slides out instead of being squeezed. */}
          <div className="absolute inset-0 overflow-hidden">
            <div className="absolute inset-y-0 right-0 border-r" style={{ width }}>
              <Sidebar onCollapse={() => slideTo(false)} />
            </div>
          </div>
          {open && <ResizeHandle width={width} onWidth={setWidth} />}
        </aside>
      )}
      {mobile && (
        <Sheet open={drawer} onOpenChange={setDrawer}>
          <SheetContent
            side="left"
            className="w-[85vw] max-w-[320px] gap-0 border-r-0 bg-sidebar p-0 outline-none [&>button.absolute]:hidden"
            onOpenAutoFocus={(e) => {
              // Focus the drawer, not its first button, whose tooltip would pop up.
              e.preventDefault();
              (e.currentTarget as HTMLElement).focus();
            }}
          >
            <SheetTitle className="sr-only">{mode === "code" ? "Sessions" : "Chats"}</SheetTitle>
            <SheetDescription className="sr-only">{mode === "code" ? "Your shared sessions of pi." : "Your chats and the new chat button."}</SheetDescription>
            <Sidebar onCollapse={() => setDrawer(false)} onNavigate={() => setDrawer(false)} />
          </SheetContent>
        </Sheet>
      )}
      <PanelPlace>
      <main className="flex min-w-0 flex-1 flex-col">
        <TopBar
          chat={(chatId && shown) || null}
          inChat={!!chatId}
          mode={mode}
          kept={kept}
          showSidebarButton={mobile || !open}
          onSidebar={() => (mobile ? setDrawer(true) : slideTo(true))}
          mobile={mobile}
          session={session}
          onEnd={setTop}
        />
        {bootError && (
          <div className="mx-auto mt-[calc(var(--head)+0.5rem)] rounded-lg bg-destructive/8 px-3 py-2 text-destructive">Can't reach the server: {bootError}</div>
        )}
        {kept ? <ArtifactsPage /> : mode === "code" ? <CodePage path={path} /> : chatId ? <TopPlace value={top}><ChatPage chatId={chatId} onChat={onChat} /></TopPlace> : <HomePage />}
      </main>
      <ArtifactsPanel />
      </PanelPlace>
      <InlineCodeCopy />
    </div>
    {mobile && drawer && <div className="clock-colour" aria-hidden />}
    <SettingsLayer />
    <AppDialogs />
    <LinkDialogHost />
    {notice && (
      <div role="status" className="fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-background shadow-lg">
        {notice}
      </div>
    )}
    </>
  );
}

function TopBar({
  chat, inChat, mode, kept, showSidebarButton, onSidebar, mobile, session, onEnd,
}: {
  /** The place at its right end (files/panel-host.tsx). */
  onEnd: (el: HTMLElement | null) => void;
  chat: ChatSummary | null;
  inChat: boolean;
  mode: Mode;
  /** The page of the artifacts. */
  kept: boolean;
  showSidebarButton: boolean;
  onSidebar: () => void;
  mobile: boolean;
  /** In Code: the open one. */
  session: Row | null;
}) {
  const { navigate, incognito, setIncognito, boot } = useApp();
  const minutes = Math.round((boot?.incognitoTtlS ?? 600) / 60);
  const code = mode === "code";
  const sidebar = <PanelLeftIcon />;
  const newChat = !code && (inChat || !mobile) && (
    <IconButton label="New chat" onClick={() => navigate("/")}>
      <SquarePenIcon />
    </IconButton>
  );
  return (
    // On a phone its buttons float, and what is scrolled goes under them (index.css, .top-bar).
    <header className="top-bar">
      <div className="top-bar-in">
        {/* On a desktop these two slide in as the sidebar slides out; hidden, they take no room (nor the row's gap). */}
        <div
          inert={!showSidebarButton}
          className={cn(
            "flex shrink-0 gap-1",
            !mobile && "slide-buttons [overflow-clip-margin:4px] overflow-clip", // the margin keeps focus rings whole
            !mobile && (showSidebarButton ? (code ? "w-9 opacity-100" : "w-19 opacity-100") : "-mr-1 w-0 opacity-0"),
          )}
        >
          {mobile ? <button type="button" className="round" aria-label="Open sidebar" onClick={onSidebar}>{sidebar}</button> : <IconButton label="Open sidebar" onClick={onSidebar}>{sidebar}</IconButton>}
          {!mobile && newChat}
        </div>
        {chat && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex min-w-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-15 font-medium hover:bg-muted data-[state=open]:bg-muted max-md:font-semibold"
              >
                <span className="truncate">{chat.title ?? "New chat"}</span>
                <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-44 rounded-2xl p-1.5">
              <ChatMenuItems chat={chat} />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {code && session ? <SessionHead key={session.id} row={session} /> : <div className="flex-1" />}
        <div className="top-bar-end">
          {mobile && newChat}
          {code && session && <SessionButtons key={session.id} row={session} />}
          {code || kept ? null : inChat ? (
            chat?.incognito && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="flex h-9 items-center gap-1.5 rounded-full px-3 text-muted-foreground" tabIndex={0}>
                    <IncognitoIcon className="size-[18px]" />
                    {!mobile && "Incognito"}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">Removed after {minutes} minutes without activity</TooltipContent>
              </Tooltip>
            )
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-pressed={incognito}
                  aria-label={incognito ? "Turn off incognito" : "Turn on incognito"}
                  onClick={() => setIncognito(!incognito)}
                  className={cn(
                    "flex size-9 items-center justify-center rounded-full text-foreground/80 hover:bg-muted",
                    incognito && "bg-foreground text-background hover:bg-foreground/90",
                  )}
                >
                  <IncognitoIcon className="size-[18px]" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{incognito ? "Incognito is on" : "Incognito chat"}</TooltipContent>
            </Tooltip>
          )}
          <div ref={onEnd} className="contents" />
          <ArtifactsButton />
        </div>
      </div>
    </header>
  );
}

/** Nothing can answer yet. */
function NoNode() {
  const { user, navigate } = useApp();
  return (
    <p role="status" className="mt-5 text-center text-14 leading-5 text-pretty text-muted-foreground">
      {user.role === "admin" ? (
        <>
          No node has been added yet, so nobody gets a reply.{" "}
          <a
            href="/settings/nodes"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              navigate("/settings/nodes");
            }}
            className="rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            Add a node
          </a>
        </>
      ) : (
        "There is no model here yet. An admin has to add a node first."
      )}
    </p>
  );
}

function HomePage() {
  const mobile = useIsMobile();
  const { incognito, effort, setEffort, navigate, refreshChats, notify, boot } = useApp();
  const minutes = Math.round((boot?.incognitoTtlS ?? 600) / 60);
  const onSend = async (text: string, attachments: string[]) => {
    try {
      const { chat } = await api.createChat(incognito);
      await api.send(chat.id, { text, attachments, parentId: null, effort, widgets: prefs().widgets });
      setEffort(effort, chat.id); // the chat keeps the effort it was started with
      void refreshChats();
      navigate(`/c/${chat.id}`);
      return true;
    } catch (err) {
      notify((err as Error).message);
      return false;
    }
  };
  return (
    // On a phone the box to write in is at the bottom, where it is in a chat, and the greeting in the middle of what is left.
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-2 pt-(--head) pb-[max(0.5rem,var(--home))] md:px-6 md:pb-[12vh]">
      <div className="flex min-h-0 w-full max-w-[768px] flex-col max-md:flex-1">
        <div className="max-md:m-auto max-md:px-4">
          <h1 className="text-center text-[1.75rem] leading-tight tracking-tight md:mb-7">
            {incognito ? "Incognito chat" : "What can I help with?"}
          </h1>
          {incognito && (
            <p className="text-center text-muted-foreground max-md:mt-3 md:-mt-4 md:mb-6">
              Not shown in your chats. Removed after {minutes} minutes without activity.
            </p>
          )}
          {mobile && boot?.node.none && <NoNode />}
        </div>
        <Composer onSend={onSend} autoFocus />
        {!mobile && boot?.node.none && <NoNode />}
      </div>
    </div>
  );
}
