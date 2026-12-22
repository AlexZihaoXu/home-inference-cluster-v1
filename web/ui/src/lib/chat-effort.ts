// Each chat keeps its own effort; a new chat starts at the default. Saved in this browser, for the most
// recently used chats only.

const KEY = "chat-efforts";
const MAX = 200;

type Store = Pick<Storage, "getItem" | "setItem">;
/** [chat id, effort], oldest first. */
type Entries = Array<[string, string]>;

export function readEfforts(store: Store): Entries {
  try {
    const v: unknown = JSON.parse(store.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((e): e is [string, string] => Array.isArray(e) && e.length === 2 && typeof e[0] === "string" && typeof e[1] === "string") : [];
  } catch {
    return [];
  }
}

export function withEffort(entries: Entries, chatId: string, effort: string): Entries {
  return [...entries.filter(([id]) => id !== chatId), [chatId, effort] as [string, string]].slice(-MAX);
}

export function saveEfforts(store: Store, entries: Entries) {
  try {
    store.setItem(KEY, JSON.stringify(entries));
  } catch {
    // storage full or blocked: the choice lasts until the page is reloaded
  }
}

export const effortOf = (entries: Entries, chatId: string): string | null => entries.find(([id]) => id === chatId)?.[1] ?? null;
