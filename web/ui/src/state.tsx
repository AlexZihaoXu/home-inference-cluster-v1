// App-wide state: bootstrap info, the chat list, the effort choice, navigation and the chat actions
// (Pin, Rename, Copy link, Delete) with their dialogs.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type Account, type Bootstrap, type ChatSummary } from "./lib/api";
import { effortOf, readEfforts, saveEfforts, withEffort } from "@/lib/chat-effort";

export function usePath(): [string, (to: string, replace?: boolean) => void] {
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const on = () => setPath(window.location.pathname);
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const navigate = useCallback((to: string, replace = false) => {
    if (to === window.location.pathname) return;
    if (replace) window.history.replaceState(null, "", to);
    else window.history.pushState(null, "", to);
    setPath(to);
  }, []);
  return [path, navigate];
}

export type Dialog =
  | { kind: "rename"; chat: ChatSummary }
  | { kind: "delete"; chat: ChatSummary }
  | { kind: "link"; chat: ChatSummary }
  | { kind: "search" }
  | { kind: "settings" }
  | null;

interface AppState {
  product: string;
  /** Who is signed in. */
  user: Account;
  boot: Bootstrap | null;
  bootError: string | null;
  chats: ChatSummary[];
  refreshChats: () => Promise<void>;
  /** Apply a change to one chat in the list without a reload (title from the stream, pin, …). */
  patchChat: (id: string, patch: Partial<ChatSummary>) => void;
  /** The open chat's effort, or the new chat's on the home page (which starts at the default). */
  effort: string;
  /** Sets it for the open chat; `chatId`: for that chat instead (one that was just created). */
  setEffort: (e: string, chatId?: string) => void;
  incognito: boolean;
  setIncognito: (v: boolean) => void;
  path: string;
  navigate: (to: string, replace?: boolean) => void;
  dialog: Dialog;
  setDialog: (d: Dialog) => void;
  togglePin: (chat: ChatSummary) => Promise<void>;
  rename: (chat: ChatSummary, title: string) => Promise<void>;
  remove: (chat: ChatSummary) => Promise<void>;
  /** Shown in the toast area at the bottom. */
  notice: string | null;
  notify: (msg: string) => void;
  /** Bumped when the open chat should reload (e.g. after a rename from the sidebar). */
  chatVersion: number;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside AppProvider");
  return v;
}

/** Until 2026-12-22 one effort was remembered for all chats. */
const OLD_EFFORT_KEY = "effort";
const chatIdOf = (path: string) => /^\/c\/([A-Za-z0-9]{1,32})$/.exec(path)?.[1] ?? null;

export function AppProvider({ product, user, children }: { product: string; user: Account; children: ReactNode }) {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [efforts, setEfforts] = useState(() => readEfforts(localStorage));
  const [newChatEffort, setNewChatEffort] = useState<string | null>(null);
  const [incognito, setIncognito] = useState(false);
  const [path, navigate] = usePath();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [chatVersion, setChatVersion] = useState(0);

  const refreshChats = useCallback(async () => {
    try {
      setChats((await api.listChats()).chats);
    } catch {
      // keep the old list; the next action retries
    }
  }, []);

  useEffect(() => {
    api.bootstrap().then(setBoot, (err: Error) => setBootError(err.message));
    void refreshChats();
  }, [refreshChats]);

  const openChat = chatIdOf(path);
  useEffect(() => {
    localStorage.removeItem(OLD_EFFORT_KEY);
  }, []);
  // Leaving the home page forgets its choice, so the next new chat starts at the default again.
  useEffect(() => {
    if (openChat) setNewChatEffort(null);
  }, [openChat]);
  const effortChoice = openChat ? effortOf(efforts, openChat) : newChatEffort;
  const levels = boot?.node.effort.levels ?? [];
  const effort = effortChoice && levels.some((l) => l.id === effortChoice) ? effortChoice : (boot?.node.effort.default ?? "low");
  const setEffort = useCallback(
    (e: string, chatId = openChat ?? undefined) => {
      if (!chatId) return setNewChatEffort(e);
      setEfforts((old) => {
        const next = withEffort(old, chatId, e);
        saveEfforts(localStorage, next);
        return next;
      });
    },
    [openChat],
  );

  const notify = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 4000);
  }, []);

  const patchChat = useCallback((id: string, patch: Partial<ChatSummary>) => {
    setChats((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }, []);

  const togglePin = useCallback(
    async (chat: ChatSummary) => {
      try {
        await api.updateChat(chat.id, { pinned: !chat.pinned });
        await refreshChats();
        setChatVersion((v) => v + 1);
      } catch (err) {
        notify((err as Error).message);
      }
    },
    [refreshChats, notify],
  );

  const rename = useCallback(
    async (chat: ChatSummary, title: string) => {
      try {
        await api.updateChat(chat.id, { title });
        patchChat(chat.id, { title });
        setChatVersion((v) => v + 1);
      } catch (err) {
        notify((err as Error).message);
      }
    },
    [patchChat, notify],
  );

  const remove = useCallback(
    async (chat: ChatSummary) => {
      try {
        await api.deleteChat(chat.id);
        setChats((list) => list.filter((c) => c.id !== chat.id));
        if (window.location.pathname === `/c/${chat.id}`) navigate("/", true);
      } catch (err) {
        notify((err as Error).message);
      }
    },
    [navigate, notify],
  );

  const value = useMemo<AppState>(
    () => ({
      product, user, boot, bootError, chats, refreshChats, patchChat, effort, setEffort, incognito, setIncognito, path, navigate,
      dialog, setDialog, togglePin, rename, remove, notice, notify, chatVersion,
    }),
    [product, user, boot, bootError, chats, refreshChats, patchChat, effort, setEffort, incognito, path, navigate, dialog, togglePin, rename, remove, notice, notify, chatVersion],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
