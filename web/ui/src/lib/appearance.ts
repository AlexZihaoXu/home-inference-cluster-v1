// The appearance choice in the running app: read, save, apply, and follow the OS and other tabs. The only
// module that knows where it's saved (localStorage for now, the user's account later).

import { useSyncExternalStore } from "react";
import { showIcon } from "./icon";
import { applyAppearance, DEFAULTS, isDark, parseAppearance, STORAGE_KEY, type Appearance } from "./theme";

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

function load(): Appearance {
  try {
    return parseAppearance(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULTS; // storage is blocked
  }
}

function save(a: Appearance) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(a));
  } catch {
    // storage is blocked or full: the choice lasts until the page closes
  }
}

export interface AppearanceNow extends Appearance {
  /** What the mode comes to right now (System follows the OS). */
  dark: boolean;
}

const withDark = (a: Appearance): AppearanceNow => ({ ...a, dark: isDark(a, systemDark.matches) });

let current = withDark(load());
const listeners = new Set<() => void>();
/** The tab's icon in the accent color. The colors themselves are set before the page shows (theme-boot.ts). */
export const tabIcon = () => showIcon(document, document.documentElement.style.getPropertyValue("--primary").trim());

/** Transitions are off while the colors change, or every button would fade at its own pace. */
function show(a: Appearance) {
  current = withDark(a);
  const root = document.documentElement;
  root.classList.add("theme-switching");
  applyAppearance(document, current, systemDark.matches);
  tabIcon();
  void root.offsetHeight; // makes the browser work out every element's new colors now, before transitions are back
  root.classList.remove("theme-switching");
  listeners.forEach((l) => l());
}

systemDark.addEventListener("change", () => current.mode === "system" && show(current));
window.addEventListener("storage", (e) => {
  if (e.key !== STORAGE_KEY && e.key !== null) return; // null: everything was cleared
  show(load());
});

export function setAppearance(patch: Partial<Appearance>) {
  const { mode, preset, accent } = { ...current, ...patch };
  save({ mode, preset, accent });
  show({ mode, preset, accent });
}

export const resetAppearance = () => setAppearance(DEFAULTS);

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useAppearance = (): AppearanceNow => useSyncExternalStore(subscribe, () => current);
