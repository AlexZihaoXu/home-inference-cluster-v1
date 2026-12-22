// Something wider than its card (a big drawing on a phone, a wide table): it scrolls sideways without a
// scrollbar, and fades out at the edge where there's more, like the cards' ScrollFade does up and down.

import { cn } from "@/lib/utils";
import { useLayoutEffect, useRef, type ReactNode, type Ref } from "react";

export function SideScroll({ className, inner, children }: { className?: string; /** The scrolling element, for measuring. */ inner?: Ref<HTMLDivElement>; children: ReactNode }) {
  const area = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const update = () => {
      const right = el.scrollWidth - el.clientWidth - el.scrollLeft;
      el.style.setProperty("--more-left", `${Math.min(24, Math.max(0, el.scrollLeft))}px`);
      el.style.setProperty("--more-right", `${Math.min(24, Math.max(0, right))}px`);
      // Reachable with the keyboard only when there is something to scroll.
      if (el.scrollWidth > el.clientWidth + 1) el.tabIndex = 0;
      else el.removeAttribute("tabindex");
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
  });
  return (
    <div
      ref={(el) => {
        area.current = el;
        if (typeof inner === "function") inner(el);
        else if (inner) inner.current = el;
      }}
      className={cn("wg-scroll no-scrollbar", className)}
    >
      {children}
    </div>
  );
}
