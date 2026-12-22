// Loads KaTeX on demand (INF-1 r9): only once a reply has math, since it's about a fifth of the app's
// JavaScript. Nothing should jump while it loads:
// - opening a chat: ChatPage waits for it before showing a chat whose replies have math;
// - streaming: safeCut holds the text at the first formula until it's there (the gate below);
// - anything else (a race): the formula shows its source, then MessageResponse renders it again.
// The two main fonts are loaded before it counts as ready, so formulas don't appear without glyphs.

import { setMathGate } from "./math";
import type * as Render from "./katex-render";

let mod: typeof Render | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** The renderer, or null while it isn't loaded. */
export const mathRenderer = () => mod;

export function loadMath(): Promise<void> {
  loading ??= Promise.all([import("./katex-render"), import("./katex-css")])
    .then(async ([m]) => {
      if (typeof document !== "undefined" && document.fonts) {
        const fonts = Promise.all([document.fonts.load("1em KaTeX_Main"), document.fonts.load("italic 1em KaTeX_Math")]);
        await Promise.race([fonts, new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
      }
      mod = m;
      for (const fn of listeners) fn();
    })
    .catch((err) => {
      loading = null; // try again next time
      throw err;
    });
  return loading;
}

export function subscribeMath(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

// Smooth streaming asks before showing a formula: ready, or start loading and wait.
setMathGate(() => {
  if (mod) return true;
  void loadMath().catch(() => {});
  return false;
});
