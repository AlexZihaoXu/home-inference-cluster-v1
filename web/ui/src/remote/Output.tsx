// What a command writes, as text. While it runs, the box is small and follows the end, unless the reader scrolled up.

import { behind } from "@/lib/behind";
import { useLayoutEffect, useRef } from "react";
import { plain } from "./words";

/** Pixels from the end that still count as at the end. */
const NEAR = 24;
/** The way to the end: this much of it (1/e) in this many ms. */
const GLIDE_MS = 80;

/** Keeps an area at its end as `what` grows. */
function useEnd(what: string) {
  const area = useRef<HTMLDivElement>(null);
  const at = useRef({ end: true, top: 0, frame: 0, begun: false });
  useLayoutEffect(() => {
    const el = area.current;
    const s = at.current;
    if (!el) return;
    // It opens at its end.
    if (!s.begun || behind() || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (s.end) el.scrollTop = el.scrollHeight;
      s.top = el.scrollTop;
      s.begun = true;
      return;
    }
    if (!s.end || s.frame) return;
    let last = performance.now();
    s.frame = requestAnimationFrame(function step(now) {
      s.frame = 0;
      if (!s.end) return;
      const left = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (left < 1) return;
      el.scrollTop += Math.max(1, left * (1 - Math.exp(-(now - last) / GLIDE_MS)));
      s.top = el.scrollTop;
      last = now;
      s.frame = requestAnimationFrame(step);
    });
  }, [what]);
  useLayoutEffect(() => () => cancelAnimationFrame(at.current.frame), []);
  const onScroll = () => {
    const el = area.current!;
    const s = at.current;
    if (el.scrollTop < s.top - 2) s.end = false;
    if (el.scrollHeight - el.clientHeight - el.scrollTop < NEAR) s.end = true;
    s.top = el.scrollTop;
  };
  return { area, onScroll };
}

/** `command`: said above it, if the line that opens this can't show all of it. `empty`: what is said when there is no text. */
export function Output({ text, cut, live, command, diff, empty, fill }: { text: string; cut?: boolean; live?: boolean; command?: string; diff?: boolean; empty?: string; /** As high as its place. */ fill?: boolean }) {
  const shown = plain(text);
  const { area, onScroll } = useEnd(shown);
  return (
    <div className="remote-out" data-live={live || undefined} data-fill={fill || undefined}>
      <div ref={area} onScroll={onScroll} tabIndex={0} role="group" aria-label="Output" className="remote-out-scroll thin-scroll">
        {command && <pre className="remote-out-command">{command}</pre>}
        {cut && <p className="remote-out-cut">Only the end is shown.</p>}
        {diff ? <Diff text={shown} /> : shown ? <pre>{shown}</pre> : (empty || !command) && <p className="remote-out-cut !pb-0">{empty ?? "Nothing was written."}</p>}
      </div>
    </div>
  );
}

/** Added and removed lines in their colours. */
function Diff({ text }: { text: string }) {
  return (
    <pre>
      {text.split("\n").map((l, i) => (
        <span key={i} className={l[0] === "+" ? "changes-added-line" : l[0] === "-" || l[0] === "−" ? "changes-removed-line" : undefined}>
          {`${l}\n`}
        </span>
      ))}
    </pre>
  );
}
