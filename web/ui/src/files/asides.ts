// What can be opened at the right of the page: each has its button in the top bar (components/PanelButton.tsx). On a phone the page slides off it to the left, with the
// button or a finger (hooks/use-drawer-swipe.ts), and with more than one there are tabs at the bottom to change between them (panel-host.tsx).

import { type ReactNode, type RefObject, useSyncExternalStore } from "react";

export interface Aside { label: string; icon: ReactNode; /** Beside the icon, 0: nothing. */ mark: number; there: boolean; open: boolean; toggle: () => void; button: HTMLElement | null }
export type Tab = Omit<Aside, "there" | "button">;

const all = new Set<RefObject<Aside>>();
const listeners = new Set<() => void>();
let tabs: readonly Tab[] = [];
/** Opened last, whatever the page. */
let last = "Artifacts";

/** Those there are now, as they stand in the top bar. */
export function asidesChanged(): void {
  const there = [...all].map((r) => r.current).filter((a) => a.there);
  there.sort((a, b) => (a.button && b.button && a.button.compareDocumentPosition(b.button) & 2 ? 1 : -1));
  tabs = there.map(({ label, icon, mark, open, toggle }) => ({ label, icon, mark, open, toggle }));
  last = tabs.find((t) => t.open)?.label ?? last;
  listeners.forEach((l) => l());
}
export function addAside(a: RefObject<Aside>): () => void {
  all.add(a);
  asidesChanged();
  return () => {
    all.delete(a);
    asidesChanged();
  };
}
export const useAsides = (): readonly Tab[] => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => tabs);

/** Which one a swipe opens: the one that was open last, else the artifacts, else what there is. */
export const chosen = (from: readonly Tab[], before: string): Tab | null => from.find((t) => t.label === before) ?? from.find((t) => t.label === "Artifacts") ?? from[0] ?? null;
export const nextAside = (): Tab | null => chosen(tabs, last);

/** What covers a phone's screen now, the last one on top. */
const covers: Array<() => void> = [];
export const coverClose = (): (() => void) | null => covers.at(-1) ?? null;
export function addCover(close: () => void): () => void {
  covers.push(close);
  document.documentElement.dataset.cover = "";
  return () => {
    covers.splice(covers.indexOf(close), 1);
    if (!covers.length) delete document.documentElement.dataset.cover;
  };
}

/** Pages that lie over one another in what covers the screen (browser/Pages.tsx), numbered from 0, the lowest. A finger can take the upper one away, and bring back one that
 * is still on its way out. */
export interface Stack {
  el: HTMLElement;
  /** The lowest one is the app's own page. */
  over: boolean;
  /** The one that is in front, or is about to be; and where they are now: 1.4 while page 2 comes or goes. */
  front: () => number;
  at: () => number;
  /** The last one that's there, also on its way out. */
  last: () => number;
  /** Goes with the finger. */
  drag: (at: number) => void;
  /** The finger let go, and this one will be in front. */
  go: (to: number) => void;
}
const stacks: Stack[] = [];
export function addStack(s: Stack): () => void {
  stacks.push(s);
  return () => void stacks.splice(stacks.indexOf(s), 1);
}
/** The one in what is open now, not in what is closing. */
export const openStack = (): Stack | null => [...stacks].reverse().find((s) => s.el.closest<HTMLElement>(".file-cover")?.dataset.state === "open") ?? null;
