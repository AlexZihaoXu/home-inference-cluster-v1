// What a command writes, as text, and what the model writes: a file, a change, a long command. While it runs, the box is small and follows the end, unless the reader scrolled up.

import { FAR_APART, LiveCode, lineClass } from "@/files/LiveCode";
import { behind } from "@/lib/behind";
import { useLayoutEffect, useRef, useState } from "react";
import { goesOn } from "./grown";
import { plain } from "./words";

/** Pixels from the end that still count as at the end. */
const NEAR = 24;
/** The way to the end: this much of it (1/e) in this many ms. */
const GLIDE_MS = 80;

/** Keeps an area at its end as `what` grows. `end`: it opens there. */
function useEnd(what: string, end: boolean) {
  const area = useRef<HTMLDivElement>(null);
  const at = useRef({ end, top: 0, frame: 0, begun: false });
  useLayoutEffect(() => {
    const el = area.current;
    const s = at.current;
    if (!el) return;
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

/** What the model writes, as it's written. Of a long text only the end comes each time: what was there stays. */
export function Draft({ text, cut, diff, done }: { text: string; cut?: boolean; diff?: boolean; /** All of it came. */ done?: boolean }) {
  const now = plain(text);
  const [all, setAll] = useState({ now, text: now, cut: !!cut });
  if (now !== all.now) {
    const whole = goesOn(all.text, now);
    setAll({ now, text: whole ?? now, cut: whole === null ? !!cut : all.cut });
  }
  return (
    <div className="remote-out" data-live>
      <LiveCode text={all.text} language="" spring={FAR_APART} diff={diff} done={done} className="remote-out-scroll thin-scroll">
        {all.cut && <p className="remote-out-cut">Only the end is shown.</p>}
      </LiveCode>
    </div>
  );
}

/** `command`: said above it, if the line that opens this can't show all of it. `empty`: what is said when there is no text. */
export function Output({ text, cut, live, command, diff, added, empty, fill }: { text: string; cut?: boolean; live?: boolean; command?: string; /** A change, from its beginning. */ diff?: boolean; /** A new text: all its lines are added ones. */ added?: boolean; empty?: string; /** As high as its place. */ fill?: boolean }) {
  const shown = plain(text);
  const change = diff || added;
  const { area, onScroll } = useEnd(shown, !change);
  return (
    <div className="remote-out" data-live={live || undefined} data-fill={fill || undefined}>
      <div ref={area} onScroll={onScroll} tabIndex={0} role="group" aria-label="Output" className="remote-out-scroll thin-scroll">
        {command && <pre className="remote-out-command">{command}</pre>}
        {cut && !change && <p className="remote-out-cut">Only the end is shown.</p>}
        {change ? <Diff text={shown} added={added} /> : shown ? <pre>{shown}</pre> : (empty || !command) && <p className="remote-out-cut !pb-0">{empty ?? "Nothing was written."}</p>}
        {cut && change && <p className="remote-out-cut !pt-1.5 !pb-0">Only the beginning is shown.</p>}
      </div>
    </div>
  );
}

/** Added and removed lines in their colours. */
function Diff({ text, added }: { text: string; added?: boolean }) {
  return (
    <pre>
      {text.replace(/\n$/, "").split("\n").map((l, i) => (
        <span key={i} className={lineClass(added ? "+" : l[0]) || undefined}>
          {`${added ? "+" : ""}${l}\n`}
        </span>
      ))}
    </pre>
  );
}
