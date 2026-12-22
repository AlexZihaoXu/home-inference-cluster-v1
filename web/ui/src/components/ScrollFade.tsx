// A small scroll area without a scrollbar: its content fades out at the top or bottom edge where there is more to
// scroll to, like the chat itself (ai-elements/conversation.tsx). For cards and menus, where a scrollbar looks heavy.

import { cn } from "@/lib/utils";
import { type ReactNode, useLayoutEffect, useRef } from "react";

const FADE_IN_PX = 24;

/** `from`: the class for the gradients' colour, that of the surface behind (e.g. "from-popover"). */
export function ScrollFade({ children, className, from }: { children: ReactNode; className?: string; from: string }) {
  const area = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const update = () => {
      const below = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (top.current) top.current.style.opacity = String(Math.min(1, Math.max(0, el.scrollTop / FADE_IN_PX)));
      if (bottom.current) bottom.current.style.opacity = String(Math.min(1, Math.max(0, below / FADE_IN_PX)));
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const size = new ResizeObserver(update);
    size.observe(el);
    if (el.firstElementChild) size.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      size.disconnect();
    };
  }, []);
  return (
    <div className="relative overflow-hidden rounded-[inherit]">
      <div ref={area} className={cn("no-scrollbar overflow-y-auto overscroll-contain", className)}>
        {children}
      </div>
      <div ref={top} aria-hidden style={{ opacity: 0 }} className={cn("pointer-events-none absolute inset-x-0 top-0 h-8 bg-linear-to-b to-transparent", from)} />
      <div ref={bottom} aria-hidden style={{ opacity: 0 }} className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-t to-transparent", from)} />
    </div>
  );
}
