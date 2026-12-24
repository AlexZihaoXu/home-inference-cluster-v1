// Where the file panel goes: beside the chat on a desktop, over it on a phone (INF-6). The app's layout
// makes the place (PanelPlace), the chat page fills it.

import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { Dialog } from "radix-ui";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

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

// A page that was reloaded while something covered it: that entry of the browser's history has nothing to close.
if (typeof window !== "undefined" && (window.history.state as { layer?: boolean } | null)?.layer) window.history.back();

/** While something covers the phone's screen, the browser's Back closes it instead of leaving the chat. */
function useBackCloses(active: boolean, close: () => void) {
  const cb = useRef(close);
  cb.current = close;
  useEffect(() => {
    if (!active) return;
    window.history.pushState({ layer: true }, "");
    let popped = false;
    const on = () => {
      popped = true;
      cb.current();
    };
    window.addEventListener("popstate", on);
    return () => {
      window.removeEventListener("popstate", on);
      if (!popped && (window.history.state as { layer?: boolean } | null)?.layer) window.history.back();
    };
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

export function PanelHost({ open, label, onClose, children }: { open: boolean; label: string; onClose: () => void; children: (compact: boolean) => ReactNode }) {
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
  if (!place) return null;
  if (compact) {
    return (
      <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
        <Dialog.Portal>
          <Dialog.Content
            aria-describedby={undefined}
            className="file-cover"
            onOpenAutoFocus={(e) => {
              // The panel itself, not its first button, whose tooltip would pop up.
              e.preventDefault();
              (e.currentTarget as HTMLElement).focus();
            }}
          >
            <Dialog.Title className="sr-only">{label}</Dialog.Title>
            {children(true)}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }
  return createPortal(<Side open={open} label={label} room={room}>{children(false)}</Side>, place);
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

function Handle({ width, min, max, onWidth }: { width: number; min: number; max: number; onWidth: (w: number) => void }) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const stop = () => {
    start.current = null;
    document.documentElement.classList.remove("panel-resizing");
  };
  useEffect(() => stop, []);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panel"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      className="file-handle"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, w: width };
        // The frame beside it would take the pointer.
        document.documentElement.classList.add("panel-resizing");
      }}
      onPointerMove={(e) => start.current && onWidth(start.current.w + start.current.x - e.clientX)}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onWidth(width + 16);
        if (e.key === "ArrowRight") onWidth(width - 16);
      }}
    />
  );
}
