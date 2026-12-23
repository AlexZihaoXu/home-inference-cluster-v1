// What was typed for a session and not sent, for when one comes back to it. It stays in this tab.

const KEY = (id: string) => `remote-draft:${id}`;
const kept = new Map<string, string>();

export function draftOf(id: string): string {
  const here = kept.get(id);
  if (here !== undefined) return here;
  try {
    return sessionStorage.getItem(KEY(id)) ?? "";
  } catch {
    return "";
  }
}
export function saveDraft(id: string, text: string) {
  kept.set(id, text);
  try {
    if (text) sessionStorage.setItem(KEY(id), text);
    else sessionStorage.removeItem(KEY(id));
  } catch {
    // storage is blocked or full: it lasts until the page is closed
  }
}
