// The name in the browser's tab. It's kept for a reload of the same page, so that the tab doesn't fall back to "Chat"
// until the chat is there (theme-boot.ts puts it back before anything is shown).

const KEY = "tab-title";

export function setTabTitle(title: string) {
  document.title = title;
  try {
    sessionStorage.setItem(KEY, JSON.stringify([location.pathname, title]));
  } catch {
    // storage is blocked: a reload says "Chat" for a moment
  }
}

export function restoreTabTitle() {
  try {
    const [path, title] = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as unknown[];
    if (path === location.pathname && typeof title === "string") document.title = title;
  } catch {
    // blocked or unreadable
  }
}
