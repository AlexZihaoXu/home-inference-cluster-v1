// Pages over one another in what covers a phone's screen, as in apps for iOS: one that is opened comes in from the right over the one before it, which moves a little to the
// left and gets darker. Back takes it away again, as does a swipe to the right, with the finger (hooks/use-drawer-swipe.ts); it can be taken at any time, also on its way.
// Those below stay as they are, scrolled as far as they were. React only knows which pages there are; where they are is set here on each (--off, pages.css).

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { addStack, type Stack } from "../asides";
import { useBackCloses, useBeforeEscape } from "../panel-host";
import { still } from "../use-glide";
import "./pages.css";

export interface Page {
  key: string;
  label: string;
  /** Something was opened: it has the whole screen, without the tabs at the bottom. */
  full?: boolean;
  node: ReactNode;
  /** Makes it the one in front. */
  show: () => void;
}
interface Placed extends Page { at: number }

/** As --drawer-ms in index.css, and a bit for the last picture of it. */
const MOVES_MS = 290;
const app = () => document.querySelector<HTMLElement>("[data-app]");

/** `over`: the first one is the app's own page, below what covers it, and `node` is nothing. */
export function Pages({ pages, over = false }: { pages: readonly Page[]; over?: boolean }) {
  const area = useRef<HTMLDivElement>(null);
  const keys = pages.map((p) => p.key).join("\n");
  const before = useRef(pages);
  // Those that were closed stay until they're out of sight, and could come back.
  const [held, setHeld] = useState<{ keys: string; leaving: readonly Placed[] }>({ keys, leaving: [] });
  let leaving = held.leaving;
  if (held.keys !== keys) {
    leaving = [...held.leaving, ...before.current.map((p, at) => ({ ...p, at }))].filter((p) => !pages.some((x) => x.key === p.key));
    setHeld({ keys, leaving });
  }
  const now = useRef({ pages, leaving });
  const front = pages.length - 1;

  const motion = useRef<ReturnType<typeof moving>>(null!);
  useLayoutEffect(() => {
    before.current = pages;
    now.current = { pages, leaving };
  });
  useLayoutEffect(() => {
    const m = (motion.current = moving(area.current!, over, (to) => (now.current.pages[to] ?? now.current.leaving.find((p) => p.at === to))?.show(), () => {
      // (Only then: React keeps an update that changes nothing, and would do it again after the next one.)
      if (now.current.leaving.length) setHeld((h) => ({ ...h, leaving: [] }));
    }));
    const gone = addStack(m.stack);
    m.begin(now.current.pages.length - 1);
    return () => {
      gone();
      m.stop();
    };
  }, [over]);

  /** What had the focus on each page. */
  const focused = useRef(new Map<string, Element>());
  const was = useRef(keys);
  useLayoutEffect(() => {
    if (was.current === keys) return;
    was.current = keys;
    motion.current.changed(pages.length - 1);
    const page = area.current!.querySelector<HTMLElement>("[data-front]");
    const last = focused.current.get(pages.at(-1)!.key);
    if (page && !page.contains(document.activeElement)) (last && page.contains(last) ? (last as HTMLElement) : page).focus({ preventScroll: true });
  }, [keys]); // eslint-disable-line react-hooks/exhaustive-deps

  const least = over ? 2 : 1;
  useBeforeEscape(front >= least, () => (pages[front - 1]!.show(), true));
  return (
    <div ref={area} className="pages" data-over={over || undefined}>
      {[...pages.map((p, at) => ({ ...p, at, leaves: false })), ...leaving.map((p) => ({ ...p, leaves: true }))].map((p) => (
        <section
          key={p.key} tabIndex={-1} aria-label={p.label} className="page" data-at={p.at} data-full={p.full || undefined} data-front={(!p.leaves && p.at === front) || undefined} data-leaves={p.leaves || undefined}
          // One that another takes the place of lies below that.
          inert={p.leaves || p.at !== front} style={{ zIndex: 2 * p.at + (p.leaves && p.at <= front ? 0 : 1) } as CSSProperties}
          onFocusCapture={(e) => focused.current.set(p.key, e.target)}
        >
          {p.node}
          <i className="page-shade" aria-hidden />
        </section>
      ))}
      {pages.slice(least).map((p, i) => <Back key={p.key} level={i + least} back={() => now.current.pages[i + least - 1]?.show()} />)}
    </div>
  );
}

/** The browser's Back goes a page back as well. */
function Back({ level, back }: { level: number; back: () => void }) {
  useBackCloses(true, back, level);
  return null;
}

/** Sets where the pages are. `show`: this one is in front now. `rest`: those on their way out are out of sight. */
function moving(area: HTMLElement, over: boolean, show: (to: number) => void, rest: () => void) {
  let front = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const all = () => [...area.children] as HTMLElement[];
  const placeOf = (e: HTMLElement) => Number(e.dataset.at);
  const last = () => Math.max(0, ...all().map(placeOf));
  /** The app's own page goes along. */
  const pushed = (how: string | null, at = 0) => {
    const page = over ? app() : null;
    if (!page) return;
    if (how === null) {
      delete page.dataset.pushed;
      page.style.removeProperty("--off");
    } else {
      page.dataset.pushed = how;
      page.style.setProperty("--off", String(Math.max(-1, -at)));
    }
  };
  const put = (e: HTMLElement, off: number) => {
    const to = String(Math.min(1, Math.max(-1, off)));
    e.style.setProperty("--off", to);
    (e.lastElementChild as HTMLElement).style.setProperty("--off", to);
  };
  const paint = (at: number, how: "drags" | "goes") => {
    area.dataset.moves = how;
    pushed(how, at);
    for (const e of all()) put(e, placeOf(e) - at);
  };
  const run = (to: number) => {
    paint(to, "goes");
    clearTimeout(timer);
    timer = setTimeout(() => {
      delete area.dataset.moves;
      for (const e of all()) delete e.dataset.skipped;
      if (front === 0) pushed(null);
      rest();
    }, still() ? 0 : MOVES_MS);
  };
  const stack: Stack = {
    el: area, over, last,
    front: () => front,
    at: () => {
      const from = area.getBoundingClientRect();
      for (const e of all().filter((x) => !x.dataset.skipped).sort((a, b) => placeOf(b) - placeOf(a))) {
        const off = (e.getBoundingClientRect().left - from.left) / from.width;
        if (off < 0.999) return placeOf(e) - Math.max(0, off);
      }
      return 0;
    },
    drag: (at) => {
      clearTimeout(timer);
      paint(at, "drags");
    },
    go: (to) => {
      const was = front;
      front = to;
      run(to);
      if (to !== was) show(to);
    },
  };
  return {
    stack,
    /** It's opened: the pages just stand there, but over the app's own page the first one comes in. */
    begin: (to: number) => {
      front = to;
      if (!over) return all().forEach((e) => put(e, placeOf(e) - to));
      paint(0, "drags");
      void area.offsetWidth;
      run(to);
    },
    /** Other pages are there now, and this one is in front. */
    changed: (to: number) => {
      const was = front;
      // (Else it was a finger, which has set it going already.)
      if (to === was && all().every((e) => e.style.getPropertyValue("--off"))) return;
      for (const e of all()) {
        const at = placeOf(e), fresh = !e.style.getPropertyValue("--off");
        if (fresh) put(e, at <= was && to < was ? -1 : 1);
        // Of a longer way only its beginning and its end are seen.
        if ((fresh && at !== to) || (at > Math.min(was, to) && at < Math.max(was, to))) e.dataset.skipped = "";
      }
      front = to;
      void area.offsetWidth;
      run(to);
    },
    stop: () => {
      clearTimeout(timer);
      pushed(null);
    },
  };
}
