// A name in the sidebar on one line. One that doesn't fit fades out at the end, and slides to it while its row (group/row)
// is hovered (index.css).

import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

/** `measure`: call it when the row's buttons come or go, since they take room. */
export function useSlidingTitle(title: string) {
  const box = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);
  // How far the title must slide so its end shows.
  const now = useCallback(() => {
    if (box.current && text.current) setOverflow(Math.max(0, text.current.scrollWidth - box.current.clientWidth));
  }, []);
  useLayoutEffect(now, [title, now]);
  const measure = useCallback(() => void requestAnimationFrame(now), [now]);
  const style = { "--overflow": `${overflow}px`, "--scroll-time": `${Math.max(0.6, overflow / 45)}s` } as CSSProperties;
  const node = (
    <span ref={box} className="title-box min-w-0 flex-1 overflow-hidden whitespace-nowrap" data-overflow={overflow > 0}>
      <span ref={text} className="title-scroll inline-block" data-overflow={overflow > 0} style={style}>
        {title}
      </span>
    </span>
  );
  return { node, measure };
}
