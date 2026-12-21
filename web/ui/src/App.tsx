// Layout: the sidebar (resizable on a desktop, a drawer on a phone), the top bar with the chat's title
// menu and the incognito toggle, and the home or chat page.

import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import { api, type ChatSummary } from "@/lib/api";
import { cn } from "@/lib/utils";
import { AppProvider, useApp } from "@/state";
import { ChevronDownIcon, PanelLeftIcon, SquarePenIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { AppDialogs, ChatMenuItems } from "./components/ChatMenu";
import { ChatPage } from "./components/ChatPage";
import { Composer } from "./components/Composer";
import { IncognitoIcon } from "./components/IncognitoIcon";
import { clamp, IconButton, ResizeHandle, Sidebar, SIDEBAR_DEFAULT } from "./components/Sidebar";

const WIDTH_KEY = "sidebar-width";
const OPEN_KEY = "sidebar-open";

export function App() {
  return (
    <AppProvider>
      <TooltipProvider delayDuration={400}>
        <Shell />
      </TooltipProvider>
    </AppProvider>
  );
}

function Shell() {
  const { path, notice, bootError } = useApp();
  const mobile = useIsMobile();
  const [width, setWidth] = useState(() => clamp(Number(localStorage.getItem(WIDTH_KEY)) || SIDEBAR_DEFAULT));
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== "0");
  const [drawer, setDrawer] = useState(false);
  const [chat, setChat] = useState<ChatSummary | null>(null);
  const chatId = /^\/c\/([A-Za-z0-9]{1,32})$/.exec(path)?.[1] ?? null;

  useEffect(() => localStorage.setItem(WIDTH_KEY, String(width)), [width]);
  useEffect(() => localStorage.setItem(OPEN_KEY, open ? "1" : "0"), [open]);
  useEffect(() => {
    if (!chatId) setChat(null);
  }, [chatId]);
  const onChat = useCallback((c: ChatSummary | null) => setChat(c), []);

  const sidebarShown = !mobile && open;

  return (
    <div className="flex h-dvh w-full overflow-hidden">
      {sidebarShown && (
        <aside className="relative shrink-0 border-r" style={{ width }}>
          <Sidebar onCollapse={() => setOpen(false)} />
          <ResizeHandle width={width} onWidth={setWidth} />
        </aside>
      )}
      {mobile && (
        <Sheet open={drawer} onOpenChange={setDrawer}>
          <SheetContent side="left" className="w-[85vw] max-w-[320px] gap-0 border-r-0 p-0 [&>button.absolute]:hidden">
            <SheetTitle className="sr-only">Chats</SheetTitle>
            <SheetDescription className="sr-only">Your chats and the new chat button.</SheetDescription>
            <Sidebar onCollapse={() => setDrawer(false)} onNavigate={() => setDrawer(false)} />
          </SheetContent>
        </Sheet>
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        <TopBar
          chat={chatId ? chat : null}
          inChat={!!chatId}
          showSidebarButton={mobile || !open}
          onSidebar={() => (mobile ? setDrawer(true) : setOpen(true))}
          mobile={mobile}
        />
        {bootError && (
          <div className="mx-auto mt-2 rounded-lg bg-destructive/10 px-3 py-2 text-destructive">Can't reach the server: {bootError}</div>
        )}
        {chatId ? <ChatPage chatId={chatId} onChat={onChat} /> : <HomePage />}
      </main>
      <AppDialogs />
      {notice && (
        <div role="status" className="fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-background shadow-lg">
          {notice}
        </div>
      )}
    </div>
  );
}

function TopBar({
  chat, inChat, showSidebarButton, onSidebar, mobile,
}: {
  chat: ChatSummary | null;
  inChat: boolean;
  showSidebarButton: boolean;
  onSidebar: () => void;
  mobile: boolean;
}) {
  const { navigate, incognito, setIncognito, boot } = useApp();
  const minutes = Math.round((boot?.incognitoTtlS ?? 600) / 60);
  return (
    <header className="flex h-14 shrink-0 items-center gap-1 px-2 md:px-3">
      {showSidebarButton && (
        <IconButton label="Open sidebar" onClick={onSidebar}>
          <PanelLeftIcon />
        </IconButton>
      )}
      {showSidebarButton && (inChat || !mobile) && (
        <IconButton label="New chat" onClick={() => navigate("/")}>
          <SquarePenIcon />
        </IconButton>
      )}
      {chat && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-[15px] font-medium hover:bg-muted data-[state=open]:bg-muted"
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
      <div className="flex-1" />
      {inChat ? (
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
    </header>
  );
}

function HomePage() {
  const { incognito, effort, navigate, refreshChats, notify, boot } = useApp();
  const minutes = Math.round((boot?.incognitoTtlS ?? 600) / 60);
  const onSend = async (text: string, attachments: string[]) => {
    try {
      const { chat } = await api.createChat(incognito);
      await api.send(chat.id, { text, attachments, parentId: null, effort });
      void refreshChats();
      navigate(`/c/${chat.id}`);
      return true;
    } catch (err) {
      notify((err as Error).message);
      return false;
    }
  };
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-3 pb-[12vh] md:px-6">
      <div className="w-full max-w-[768px]">
        <h1 className="mb-7 text-center text-[1.75rem] leading-tight tracking-tight">
          {incognito ? "Incognito chat" : "What can I help with?"}
        </h1>
        {incognito && (
          <p className="-mt-4 mb-6 text-center text-muted-foreground">
            Not shown in your chats. Removed after {minutes} minutes without activity.
          </p>
        )}
        <Composer onSend={onSend} autoFocus />
      </div>
    </div>
  );
}
