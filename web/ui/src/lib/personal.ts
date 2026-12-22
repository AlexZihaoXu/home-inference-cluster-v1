// What this browser keeps belongs to the person who was signed in: chats' efforts, what was set in widgets, pages' saved
// data, choices about answers. When someone else signs in it goes. Only how the page looks stays.

const STAYS = ["appearance", "sidebar-width", "sidebar-open", "panel-width"];
const ACCOUNT = "account";

type Area = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

function clear(area: Area) {
  const keys = Array.from({ length: area.length }, (_, i) => area.key(i)!);
  for (const k of keys) if (!STAYS.includes(k)) area.removeItem(k);
}

/** `id` is signed in now (null: nobody). Returns true if what was kept wasn't theirs, and is gone. */
export function belongsTo(id: string | null, areas: () => { local: Area; session: Area } = () => ({ local: localStorage, session: sessionStorage })): boolean {
  try {
    const { local, session } = areas();
    if (id !== null && local.getItem(ACCOUNT) === id) return false;
    clear(session);
    clear(local);
    if (id !== null) local.setItem(ACCOUNT, id);
    return true;
  } catch {
    return false; // storage is blocked: nothing is kept
  }
}

/** Whose data this browser keeps; undefined if that can't be read. */
export function keptFor(): string | null | undefined {
  try {
    return localStorage.getItem(ACCOUNT);
  } catch {
    return undefined;
  }
}
