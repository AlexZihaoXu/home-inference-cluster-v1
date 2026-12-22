// Runs in the page's head before anything is painted, so the page never shows in the wrong theme first.
// The CSP allows scripts only from our own origin, so this is a small file of its own, not an inline
// script: vite.config.ts bundles it with lib/theme.ts, the code the app itself uses.

import { restoreTabTitle } from "./lib/tab-title";
import { applyAppearance, parseAppearance, STORAGE_KEY } from "./lib/theme";

let saved: string | null = null;
try {
  saved = localStorage.getItem(STORAGE_KEY);
} catch {
  // storage is blocked: the defaults
}
applyAppearance(document, parseAppearance(saved), matchMedia("(prefers-color-scheme: dark)").matches);
restoreTabTitle();
