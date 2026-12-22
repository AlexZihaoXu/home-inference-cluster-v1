// What the settings pages share.

import { useApp } from "@/state";
import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";

/** What something last was, for a window that goes on showing it while it closes. */
export function useLast<T>(now: T | null): T | null {
  const last = useRef(now);
  if (now) last.current = now;
  return last.current;
}

/** The id of the button that opens the settings. */
export const SETTINGS_BUTTON = "settings-button";

/** A section's title, a line under it, and what belongs to the whole page at the right. */
export function Head({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <header className="set-head">
      <div className="min-w-0">
        <h1>{title}</h1>
        <p>{children}</p>
      </div>
      {action}
    </header>
  );
}

/** A quiet word beside a name. */
export const Tag = ({ children }: { children: ReactNode }) => (
  <span className="shrink-0 rounded-full bg-muted px-2 text-[12px] leading-5 font-medium text-muted-foreground">{children}</span>
);

/** A link of the app: it can be opened in a new tab, and a normal click stays on the page. */
export function useLink(to: string, before?: () => void) {
  const { navigate } = useApp();
  return {
    href: to,
    onClick: (e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      before?.();
      navigate(to);
    },
  };
}

/** Scroll places of pages one comes back to, by their name. */
const places = new Map<string, number>();
/** Keeps a page's scroll place for when it's opened again by going back. `ready`: its content is there. */
export function useScrollPlace(name: string, ready: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = ref.current?.closest<HTMLElement>("[data-settings-scroll]");
    if (!ready || !area) return;
    const kept = places.get(name);
    if (kept) area.scrollTop = kept;
    places.delete(name);
  }, [name, ready]);
  const keep = () => {
    const area = ref.current?.closest<HTMLElement>("[data-settings-scroll]");
    if (area) places.set(name, area.scrollTop);
  };
  return { ref, keep };
}
/** Another section was chosen: its pages start at the top. */
export const forgetPlaces = () => places.clear();
