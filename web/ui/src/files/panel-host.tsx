// Where the file panel goes: beside the chat on a desktop, over it on a phone (INF-6). The app's layout
// makes the place (PanelPlace), the chat page fills it.

import { useIsMobile } from "@/hooks/use-mobile";
import { onHomeScreen } from "@/lib/installed";
import { cn } from "@/lib/utils";
import { Dialog } from "radix-ui";
import { type CSSProperties, createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { addCover, useAsides } from "./asides";
import { still } from "./use-glide";

const WIDTH_KEY = "panel-width";
const MIN = 360;
/** What stays for the chat. */
const MIN_CHAT = 380;

const Place = createContext<HTMLElement | null>(null);

/** The chat's area (`children`) and, to its right, the place for the panel. */
export function PanelPlace({ children }: { children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  return (
    <div className="flex min-w-0 flex-1">
      <Place.Provider value={el}>{children}</Place.Provider>
      <div ref={setEl} className="contents" />
    </div>
  );
}

// What covers the phone's screen, one above the other. Each has an entry in the browser's history, which holds how many there are.
const layers: Array<{ level: number; close: () => void }> = [];
const inHistory = () => Number((window.history.state as { layer?: number } | null)?.layer ?? 0);
let settling = false;
/** Once everything that opens or closes together has done so. */
function settle() {
  if (settling) return;
  settling = true;
  queueMicrotask(() => {
    settling = false;
    const more = inHistory() - layers.length;
    if (more > 0) window.history.go(-more);
    for (let n = inHistory(); n < layers.length; ) window.history.pushState({ layer: ++n }, "");
  });
}
if (typeof window !== "undefined") {
  // A page that was reloaded while something covered it: those entries have nothing to close.
  if (inHistory()) window.history.go(-inHistory());
  window.addEventListener("popstate", () => {
    while (layers.length > inHistory()) layers.pop()!.close();
  });
}

/** While something covers the phone's screen, the browser's Back closes it instead of leaving the chat. `level`: what lies above
 * something else that covers it closes first. */
export function useBackCloses(active: boolean, close: () => void, level = 0) {
  const cb = useRef(close);
  cb.current = close;
  useEffect(() => {
    if (!active || onHomeScreen()) return;
    const mine = { level, close: () => cb.current() };
    layers.push(mine);
    layers.sort((a, b) => a.level - b.level);
    settle();
    return () => {
      const at = layers.indexOf(mine);
      if (at < 0) return;
      layers.splice(at, 1);
      settle();
    };
  }, [active, level]);
}

/** What Escape does before it closes a panel that covers everything: true when there was something. */
const before: Array<() => boolean> = [];
export function useBeforeEscape(active: boolean, act: () => boolean) {
  const cb = useRef(act);
  cb.current = act;
  useEffect(() => {
    if (!active) return;
    const mine = () => cb.current();
    before.push(mine);
    return () => void before.splice(before.indexOf(mine), 1);
  }, [active]);
}

/** Whatever a chat puts at the right end of the top bar. */
const Top = createContext<HTMLElement | null>(null);
export const TopPlace = Top.Provider;
export function InTopBar({ children }: { children: ReactNode }) {
  const place = useContext(Top);
  return place && createPortal(children, place);
}

/** There is one place: a panel that opens closes the one that was there. */
const opened = new Set<() => void>();
function useOnlyOne(open: boolean, close: () => void) {
  const cb = useRef(close);
  cb.current = close;
  useEffect(() => {
    if (!open) return;
    const mine = () => cb.current();
    for (const other of [...opened]) other();
    opened.add(mine);
    return () => void opened.delete(mine);
  }, [open]);
}

/** `over`: on a phone it isn't below the page, which slides off it, but comes in over it: the page is the list that it was opened from (browser/Pages.tsx).
 * `children`: with little room, and on a phone. */
export function PanelHost({ open, label, over = false, onClose, children }: { open: boolean; label: string; over?: boolean; onClose: () => void; children: (compact: boolean, phone: boolean) => ReactNode }) {
  const place = useContext(Place);
  const mobile = useIsMobile();
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = place?.parentElement;
    if (!el) return;
    const read = () => setRoom(el.clientWidth);
    read();
    const size = new ResizeObserver(read);
    size.observe(el);
    return () => size.disconnect();
  }, [place]);
  const compact = mobile || (room > 0 && room < MIN + MIN_CHAT);
  useOnlyOne(open, onClose);
  useBackCloses(compact && open, onClose);
  // On a phone the page slides off it (index.css, data-cover).
  const closes = useRef(onClose);
  closes.current = onClose;
  useLayoutEffect(() => (mobile && open && !over ? addCover(() => closes.current()) : undefined), [mobile, open, over]);
  if (!place) return null;
  if (compact) {
    return (
      <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
        <Dialog.Portal>
          <Dialog.Content
            aria-describedby={undefined}
            className="file-cover"
            data-under={(mobile && !over) || undefined}
            data-over={(mobile && over) || undefined}
            onEscapeKeyDown={(e) => before.at(-1)?.() && e.preventDefault()}
            onOpenAutoFocus={(e) => {
              // The panel itself, not its first button, whose tooltip would pop up.
              e.preventDefault();
              (e.currentTarget as HTMLElement).focus();
            }}
          >
            <Dialog.Title className="sr-only">{label}</Dialog.Title>
            {mobile ? <Tabbed>{children(true, true)}</Tabbed> : children(true, false)}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }
  return createPortal(<Side open={open} label={label} room={room}>{children(false, false)}</Side>, place);
}

/** The tab that was open last: a cover that takes the place of another begins there, and its raised part glides from it. */
let lastTab = 0;

/** Beside the tabs, for the search in what is open (browser/Find.tsx). */
const Foot = createContext<HTMLElement | null>(null);
export const useFoot = () => useContext(Foot);

/** With tabs that float at the bottom, for what else is at the right end of the top bar. */
function Tabbed({ children }: { children: ReactNode }) {
  const tabs = useAsides();
  const open = tabs.findIndex((t) => t.open);
  const some = tabs.length > 1 && open >= 0;
  const [at, setAt] = useState(() => (document.querySelector(".cover-tabs") ? lastTab : -1));
  useEffect(() => {
    if (open < 0) return;
    const t = requestAnimationFrame(() => setAt((lastTab = open)));
    return () => cancelAnimationFrame(t);
  }, [open]);
  // What the tab shows comes in from the side the tab is on.
  const inside = useRef<HTMLDivElement>(null);
  const shown = useRef(at);
  useLayoutEffect(() => {
    if (open < 0) return;
    const from = shown.current;
    shown.current = open;
    if (from < 0 || from === open || still()) return;
    inside.current!.animate([{ opacity: 0, transform: `translateX(${open > from ? 32 : -32}px)` }, { opacity: 1, transform: "none" }], { duration: 240, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
  }, [open]);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  // Beside a search they stand a bit further to the left: they glide there from where they were in the cover before.
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const before = [...document.querySelectorAll(".cover-tabs")].find((e) => e !== nav.current);
    if (!nav.current || !foot || !before || still()) return;
    const by = before.getBoundingClientRect().left - nav.current.getBoundingClientRect().left;
    if (by) nav.current.animate([{ transform: `translateX(${by}px)` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
  }, [foot]);
  return (
    <div className="cover-in" data-tabs={some || undefined}>
      <div ref={inside} className="h-full"><Foot.Provider value={foot}>{children}</Foot.Provider></div>
      <div className="cover-foot">
        {some && (
          <nav ref={nav} aria-label="Panels" className="cover-tabs" style={{ "--of": tabs.length, "--at": Math.min(at < 0 ? open : at, tabs.length - 1) } as CSSProperties}>
            <i aria-hidden />
            {tabs.map((t) => (
              <button key={t.label} type="button" aria-current={t.open ? "page" : undefined} onClick={() => !t.open && t.toggle()}>
                <span className="flex h-5 items-center gap-1.5 [&_svg]:size-5" aria-hidden>
                  {t.icon}
                  {t.mark > 0 && <span className="text-13 tabular-nums">{t.mark}</span>}
                </span>
                <span>{t.label}</span>
              </button>
            ))}
          </nav>
        )}
        <div ref={setFoot} className="cover-find" />
      </div>
    </div>
  );
}

/** Slides open and closed like the sidebar: the panel keeps its width and hangs on its left edge. */
function Side({ open, label, room, children }: { open: boolean; label: string; room: number; children: ReactNode }) {
  const [saved, setSaved] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || 0);
  const clamp = (w: number) => Math.round(Math.min(room - MIN_CHAT, Math.max(MIN, w)));
  const width = clamp(saved || room / 2);
  const was = useRef(open);
  const [sliding, setSliding] = useState(false);
  const [there, setThere] = useState(open);
  if (was.current !== open) {
    was.current = open;
    setSliding(true);
    if (open) setThere(true);
  }
  useEffect(() => {
    if (!sliding) return;
    const t = setTimeout(() => {
      setSliding(false);
      if (!was.current) setThere(false);
    }, 240);
    return () => clearTimeout(t);
  }, [sliding, open]);
  const save = (w: number) => {
    setSaved(clamp(w));
    localStorage.setItem(WIDTH_KEY, String(clamp(w)));
  };
  return (
    <aside aria-label={label} className={cn("relative shrink-0", sliding && "slide-width")} style={{ width: open ? width : 0 }} inert={!open}>
      {there && (
        <div className="absolute inset-0 overflow-hidden">
          <div className="file-side" style={{ width }}>{children}</div>
        </div>
      )}
      {open && <Handle width={width} min={MIN} max={room - MIN_CHAT} onWidth={save} />}
    </aside>
  );
}

/** At the left edge of what it's in. `before`: it's for what is on the other side of that edge. */
export function Handle({ width, min, max, label = "Resize panel", before, onWidth }: { width: number; min: number; max: number; label?: string; before?: boolean; onWidth: (w: number) => void }) {
  const grow = before ? -1 : 1;
  const start = useRef<{ x: number; w: number } | null>(null);
  const [drags, setDrags] = useState(false);
  const stop = () => {
    start.current = null;
    setDrags(false);
    document.documentElement.classList.remove("panel-resizing");
  };
  useEffect(() => stop, []);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      className="file-handle"
      data-drags={drags || undefined}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, w: width };
        setDrags(true);
        // The frame beside it would take the pointer.
        document.documentElement.classList.add("panel-resizing");
      }}
      onPointerMove={(e) => start.current && onWidth(start.current.w + grow * (start.current.x - e.clientX))}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onWidth(width + 16 * grow);
        if (e.key === "ArrowRight") onWidth(width - 16 * grow);
      }}
    />
  );
}
