// App-wide state: bootstrap info, the chat list, the effort choice, navigation and the chat actions
// (Pin, Rename, Copy link, Delete) with their dialogs.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type Account, type Bootstrap, type ChatSummary } from "./lib/api";
import { onHomeScreen } from "@/lib/installed";
import { effortOf, readEfforts, saveEfforts, withEffort } from "@/lib/chat-effort";

/** Where the app is. The settings are a page of their own that lies over the chat: that stays as it is under them. */
export interface Place {
  /** The chat page (or home, or Code), also while the settings are open. */
  path: string;
  /** The open page of the settings ("/settings/usage") with its query, or null. */
  settings: { path: string; search: string } | null;
}

export const SETTINGS_PATH = "/settings";
const inSettings = (path: string) => path === SETTINGS_PATH || path.startsWith(`${SETTINGS_PATH}/`);

/** Kept with each history entry of the settings, so that they can be closed also after a reload. */
interface Entry {
  under: string;
  /** How many entries the settings have made up to this one; null: they were opened by their address, not from a chat. */
  depth: number | null;
  /** The settings page one came from. */
  prev: string | null;
}
const entry = (): Entry | null => {
  const s = window.history.state as Partial<Entry> | null;
  return typeof s?.under === "string" && s.under.startsWith("/") && !inSettings(s.under) && (typeof s.depth === "number" || s.depth === null) ? (s as Entry) : null;
};
const placeNow = (): Place => {
  const { pathname, search } = window.location;
  return inSettings(pathname) ? { path: entry()?.under ?? "/", settings: { path: pathname, search } } : { path: pathname, settings: null };
};

function usePlace() {
  const [place, setPlace] = useState(placeNow);
  useEffect(() => {
    const on = () => setPlace(placeNow());
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const navigate = useCallback((to: string, replace = false) => {
    const here = window.location.pathname + window.location.search;
    if (to === here) return;
    const now = placeNow();
    const old = now.settings ? entry() : null;
    const depth = !now.settings ? 0 : (old?.depth ?? null);
    const still = onHomeScreen(); // one entry for all: nothing to go back to
    const state: Entry | null = !inSettings(to.split("?")[0]!) ? null
      : still ? { under: now.path, depth: null, prev: null }
      : replace ? { under: now.path, depth, prev: old?.prev ?? null }
      : { under: now.path, depth: depth === null ? null : depth + 1, prev: now.settings ? here : null };
    if (replace || still) window.history.replaceState(state, "", to);
    else window.history.pushState(state, "", to);
    setPlace(placeNow());
  }, []);
  /** Back to the entry the settings were opened from, so that Back doesn't lead into them again. */
  const closeSettings = useCallback(() => {
    const depth = entry()?.depth ?? 0;
    if (depth > 0) window.history.go(-depth);
    else navigate(placeNow().path, true);
  }, [navigate]);
  /** To the page above this one: a step back if one came from there. */
  const goUp = useCallback((to: string) => {
    if (entry()?.prev === to) window.history.back();
    else navigate(to);
  }, [navigate]);
  return { place, navigate, closeSettings, goUp };
}

export type Dialog =
  | { kind: "rename"; chat: ChatSummary }
  | { kind: "delete"; chat: ChatSummary }
  | { kind: "link"; chat: ChatSummary }
  | { kind: "search" }
  | null;

interface AppState {
  product: string;
  /** Who is signed in. */
  user: Account;
  boot: Bootstrap | null;
  bootError: string | null;
  /** The model, or what it can do, may have changed. */
  refreshBoot: () => Promise<void>;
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
  /** The chat page, also under open settings. */
  path: string;
  settings: Place["settings"];
  navigate: (to: string, replace?: boolean) => void;
  closeSettings: () => void;
  /** From a page in the settings to the one above it. */
  goUp: (to: string) => void;
  dialog: Dialog;
  setDialog: (d: Dialog) => void;
  togglePin: (chat: ChatSummary) => Promise<void>;
  /** The model asks again before it searches one's other chats from this one. */
  askBeforeSearch: (chat: Pick<ChatSummary, "id">) => Promise<void>;
  /** The location isn't shared by itself in this chat any more. */
  askBeforeLocation: (chat: Pick<ChatSummary, "id">) => Promise<void>;
  rename: (chat: ChatSummary, title: string) => Promise<void>;
  /** `artifacts`: with those that began in it. */
  remove: (chat: ChatSummary, artifacts?: boolean) => Promise<void>;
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
  const { place, navigate, closeSettings, goUp } = usePlace();
  const { path, settings } = place;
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

  const refreshBoot = useCallback(() => api.bootstrap().then((b) => (setBoot(b), setBootError(null)), (err: Error) => setBootError(err.message)), []);

  useEffect(() => {
    void refreshBoot();
    void refreshChats();
  }, [refreshBoot, refreshChats]);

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
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), Math.max(4000, msg.length * 70)); // time to read it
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

  const askBeforeSearch = useCallback(
    async (chat: Pick<ChatSummary, "id">) => {
      try {
        await api.askBeforeSearch(chat.id);
        patchChat(chat.id, { searchAllowed: false });
        setChatVersion((v) => v + 1);
      } catch (err) {
        notify((err as Error).message);
      }
    },
    [patchChat, notify],
  );

  const askBeforeLocation = useCallback(
    async (chat: Pick<ChatSummary, "id">) => {
      try {
        await api.askBeforeLocation(chat.id);
        patchChat(chat.id, { locationAllowed: null });
        setChatVersion((v) => v + 1);
      } catch (err) {
        notify((err as Error).message);
      }
    },
    [patchChat, notify],
  );

  const remove = useCallback(
    async (chat: ChatSummary, artifacts = false) => {
      try {
        await api.deleteChat(chat.id, artifacts);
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
      product, user, boot, bootError, refreshBoot, chats, refreshChats, patchChat, effort, setEffort, incognito, setIncognito, path, settings, navigate, closeSettings, goUp,
      dialog, setDialog, togglePin, askBeforeSearch, askBeforeLocation, rename, remove, notice, notify, chatVersion,
    }),
    [product, user, boot, bootError, refreshBoot, chats, refreshChats, patchChat, effort, setEffort, incognito, path, settings, navigate, closeSettings, goUp, dialog, togglePin, askBeforeSearch, askBeforeLocation, rename, remove, notice, notify, chatVersion],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
