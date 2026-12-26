// A map in an answer (INF-38): the places on it are drawn here, as an SVG over the base map, which comes with MapLibre when the
// first map is in sight (engine.ts).
//
// The chat keeps scrolling over it: one finger and the wheel do what they do elsewhere. Two fingers or a tap move the map, on a
// computer dragging does, and Ctrl or ⌘ with the wheel zooms. Large, over the whole screen, it takes everything.
//
// A browser has only a few places for such graphics, so only maps in sight have one. The others show a picture of what they showed.

import { useAppearance } from "@/lib/appearance";
import { parseHex } from "@/lib/color";
import { cn } from "@/lib/utils";
import { Maximize2Icon, Minimize2Icon, MinusIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import type { Tone } from "../catalog";
import { useAppear } from "../host";
import { textWidth } from "../measure";
import type { ElItem } from "../resolve";
import { whenCalm } from "./calm";
import type { Base } from "./engine";
import { GAP, HIGH, placeLabels, type Side } from "./labels";
import { boundsOf, fit, inSight, latOf, lonOf, near, place, radiusOf, scaleOf, tileAt, unrolled, xy, xOf, type Size, type View } from "./mercator";
import { contentOf, isEmpty, type MapContent } from "./places";
import type { Look, Taken } from "./style";
import { mapSet, Tiles, type MapSet } from "./tiles";

const TEXT = 13;
/** px that stay free around the places. */
const ROOM = 44;
/** Where only the world's file has something, zoomed in this much further than it goes. */
const BLUR = 2.5;
/** Pictures of maps out of sight that are kept, a few hundred kB each. */
const STILLS = 16;

const INK: Record<Tone, string> = { good: "var(--wg-good-fill)", bad: "var(--wg-bad-fill)", warn: "var(--wg-warn-fill)", info: "var(--wg-s1)", muted: "var(--wg-quiet)" };
const inkOf = (t: Tone | null) => (t ? INK[t] : "var(--wg-fill)");

let shared: Tiles | null = null;
const tilesOf = (set: MapSet) => (shared?.set.id === set.id ? shared : (shared = new Tiles(set)));

const stills: HTMLCanvasElement[] = [];
function keepStill(c: HTMLCanvasElement) {
  const at = stills.indexOf(c);
  if (at >= 0) stills.splice(at, 1);
  stills.push(c);
  if (stills.length > STILLS) stills.shift()!.width = 0;
}

/** The reader has moved one with the finger: the others needn't say how. */
let knows = false;
const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.userAgent);

/** Cut to what fits beside a marker. */
function short(label: string, most: number): string {
  if (textWidth(label, TEXT) <= most) return label;
  let n = label.length;
  while (n > 1 && textWidth(`${label.slice(0, n)}…`, TEXT) > most) n--;
  return `${label.slice(0, n).trimEnd()}…`;
}

export function MapView({ it: { p } }: { it: ElItem }) {
  const appear = useAppear();
  const next = contentOf(p);
  const key = JSON.stringify(next);
  // The same as long as nothing on it changes: an answer that is being written draws this again and again.
  const content = useMemo(() => next, [key]);
  const [set, setSet] = useState<MapSet | null | undefined>();
  const [failed, setFailed] = useState(false);
  const empty = isEmpty(content);
  useEffect(() => {
    if (empty) return;
    let gone = false;
    const ask = () => mapSet().then((s) => { if (!gone) { setSet(s); setFailed(false); } }, () => !gone && setFailed(true));
    void ask();
    window.addEventListener("online", ask);
    return () => {
      gone = true;
      window.removeEventListener("online", ask);
    };
  }, [empty]);
  if (empty || set === null) return <p className={cn("wg-label", appear)}>{empty ? content.problem : "Maps aren't set up on this server."}</p>;
  return (
    <figure className={cn("wg-map-figure", appear)}>
      <Stage content={content} contentKey={key} set={set ?? null} failed={failed} />
      {content.problem && <p className="wg-sub">{content.problem}</p>}
      {p.caption && <figcaption className="wg-caption">{p.caption}</figcaption>}
    </figure>
  );
}

function Stage({ content, contentKey, set, failed }: { content: MapContent; contentKey: string; set: MapSet | null; failed: boolean }) {
  const look = useAppearance();
  const room = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLCanvasElement>(null);
  const ways = useRef<SVGGElement>(null);
  const marks = useRef<Array<SVGGElement | null>>([]);

  const [width, setWidth] = useState(0);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const [seen, setSeen] = useState(false);
  const [full, setFull] = useState(false);
  const [live, setLive] = useState(false);
  const [moved, setMoved] = useState(false);
  const [ready, setReady] = useState(false);
  const [home, setHome] = useState<View | null>(null);
  const [sides, setSides] = useState<Array<Side | null>>([]);
  const [over, setOver] = useState<number | null>(null);
  const [trouble, setTrouble] = useState("");
  const [turn, setTurn] = useState(0);
  const [tip, setTip] = useState(false);

  const base = useRef<Base | null>(null);
  const now = useRef<View | null>(null);
  const at = useRef({ size, content, moved, home });
  at.current = { size, content, moved, home };

  useLayoutEffect(() => {
    const read = () => {
      setWidth(room.current!.clientWidth);
      const { clientWidth: w, clientHeight: h } = box.current!;
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    read();
    const o = new ResizeObserver(read);
    o.observe(room.current!);
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  const height = Math.round(Math.min(380, Math.max(250, width * 0.66)));

  // ---- the places ----

  /** What lies under the markers, in px of its own; only the group is moved and scaled with the map. */
  const drawn = useMemo(() => {
    const b = boundsOf(content);
    const [ox, oy] = b ? [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2] : content.center ? xy(content.center) : [0.5, 0.5];
    const zoom = fit(content, { w: 800, h: 500 }, 0).zoom;
    const s = scaleOf(zoom);
    return {
      ox, oy, s,
      ways: content.ways.map((w) => unrolled(w, ox).map(([x, y], i) => `${i ? "L" : "M"}${((x - ox) * s).toFixed(2)},${((y - oy) * s).toFixed(2)}`).join("")),
      circles: content.circles.map((c) => ({ x: (near(xOf(c.at[1]), ox) - ox) * s, y: (xy(c.at)[1] - oy) * s, r: radiusOf(c) * s, tone: c.tone })),
    };
  }, [content]);
  /** Markers, and the names of circles in their middle. */
  const spots = useMemo(() => [
    ...content.markers.map((m) => ({ ...m, xy: xy(m.at), dot: true })),
    ...content.circles.filter((c) => c.label && !content.markers.some((m) => m.at[0] === c.at[0] && m.at[1] === c.at[1])).map((c) => ({ ...c, xy: xy(c.at), dot: false })),
  ].map((m) => {
    const text = short(m.label, 170);
    return { ...m, text, w: text ? Math.ceil(textWidth(text, TEXT) * 1.05) : 0 };
  }), [content]);

  const draw = useCallback((v: View) => {
    now.current = v;
    const { size: z } = at.current;
    const s = scaleOf(v.zoom);
    ways.current?.setAttribute("transform", `translate(${(near(drawn.ox, v.x) - v.x) * s + z.w / 2} ${(drawn.oy - v.y) * s + z.h / 2}) scale(${s / drawn.s})`);
    spots.forEach((m, i) => {
      const [x, y] = place(m.xy, v, z);
      marks.current[i]?.setAttribute("transform", `translate(${x} ${y})`);
    });
  }, [drawn, spots]);
  const paint = useRef(draw);
  paint.current = draw;

  const settle = useCallback(() => {
    const v = now.current;
    const { size: z } = at.current;
    if (!v || !z.w) return;
    // The buttons at the top, the line at the bottom.
    const taken = [{ x0: z.w - 150, y0: 0, x1: z.w, y1: 44 }, { x0: z.w - 120, y0: z.h - 24, x1: z.w, y1: z.h }];
    const where = spots.map((m) => {
      const [x, y] = place(m.xy, v, z);
      return { x, y, w: m.w };
    });
    setSides((was) => {
      const to = placeLabels(where, z, taken, was.length === where.length ? was : []);
      return to.length === was.length && to.every((x, i) => x === was[i]) ? was : to;
    });
  }, [spots]);
  const rest = useRef(settle);
  rest.current = settle;

  const show = useCallback((v: View, ms: number) => {
    if (base.current) return base.current.go(v, ms);
    paint.current(v);
    rest.current();
  }, []);

  // ---- where it starts ----

  const lastChange = useRef(0);
  const shownKey = useRef("");
  useEffect(() => {
    if (!set || !size.w || !size.h) return;
    let gone = false;
    const v = fit(content, size, ROOM);
    const apply = (to: View) => {
      if (gone) return;
      const first = !now.current;
      const quick = performance.now() - lastChange.current < 400;
      lastChange.current = performance.now();
      setHome(to);
      // One that the reader moved stays: larger or smaller in any case, with other places on it as long as they can be seen.
      const same = shownKey.current === contentKey;
      shownKey.current = contentKey;
      if (at.current.moved && now.current && (same || inSight(content, now.current, size))) return;
      setMoved(false);
      show(to, first || quick ? 0 : 260);
    };
    if (v.zoom <= set.world + 1) apply(v);
    // So deep only where there are streets: else a bit further out, where there is something to see.
    else {
      tilesOf(set).get(...tileAt(v, Math.min(set.zoom, Math.floor(v.zoom)))).then(
        (t) => apply(typeof t === "number" ? { ...v, zoom: Math.min(v.zoom, Math.max(t, 0) + BLUR) } : v),
        () => apply(v),
      );
    }
    return () => void (gone = true);
  }, [set, contentKey, size, show]);

  useLayoutEffect(() => {
    if (size.w && base.current) base.current.resize(size);
    if (now.current) {
      draw(now.current);
      settle();
    }
  }, [draw, settle, size]);

  // ---- the base map ----

  useEffect(() => {
    const o = new IntersectionObserver((e) => setSeen(e.at(-1)!.isIntersecting), { rootMargin: "60px 0px" });
    o.observe(room.current!);
    return () => o.disconnect();
  }, []);
  const near0 = seen || full;
  const start = near0 && !!set && !!home;
  const lookOf = useCallback((): Look => {
    const css = getComputedStyle(stage.current!);
    const get = (name: string, or: string) => parseHex(css.getPropertyValue(name)) ?? or;
    return { dark: look.dark, surface: get("--wg-surface", look.dark ? "#1f1f1f" : "#ffffff"), text: get("--foreground", look.dark ? "#eeeeee" : "#222222") };
  }, [look]);
  const lookNow = useRef(lookOf);
  lookNow.current = lookOf;
  const taken = useMemo(() => spots.flatMap((m, i): Taken[] => {
    const where: [number, number] = [lonOf(m.xy[0]), latOf(m.xy[1])];
    const side: Taken["side"] | null = m.dot ? (sides[i] ?? null) : "middle";
    const dot: Taken[] = m.dot ? [{ at: where, text: "●", side: "middle" }] : [];
    return m.w && side ? [...dot, { at: where, text: m.text, side }] : dot;
  }), [spots, sides]);
  const takenNow = useRef(taken);
  takenNow.current = taken;
  const free = full || live;
  const freeNow = useRef(free);
  freeNow.current = free;

  const end = useCallback((keep: boolean) => {
    const b = base.current;
    base.current = null;
    if (!b) return;
    try {
      if (keep && picture.current) {
        b.still(picture.current);
        keepStill(picture.current);
      }
    } catch {
      // without a picture then
    }
    b.end();
    setReady(false);
  }, []);
  useEffect(() => {
    if (!start) return base.current ? whenCalm(() => end(true)) : undefined;
    if (base.current) return;
    let gone = false;
    const off = whenCalm(async () => {
      try {
        const { createBase } = await import("./engine");
        if (gone) return;
        const mine = createBase(box.current!, tilesOf(set!), now.current!, at.current.size, lookNow.current(), takenNow.current, freeNow.current, {
          move: (v, byReader) => {
            paint.current(v);
            if (byReader && !at.current.moved) setMoved(true);
          },
          rest: () => rest.current(),
          ready: () => base.current === mine && setReady(true),
          blocked: () => pointed.current && setTip(true),
          // Too many at once, or the device slept: once more in a moment.
          lost: () => {
            if (base.current !== mine) return;
            end(false);
            if (turn < 3) setTimeout(() => setTurn(turn + 1), 600);
          },
        });
        base.current = mine;
        setTrouble("");
      } catch (err) {
        if (gone) return;
        setTrouble(err instanceof TypeError ? "The map can't be loaded right now." : "This browser can't draw the map.");
      }
    });
    return () => {
      gone = true;
      off();
    };
  }, [start, set, turn, end]);
  useEffect(() => () => end(false), [end]);

  useEffect(() => base.current?.paint(lookOf(), taken), [lookOf, taken]);
  useEffect(() => base.current?.free(free), [free]);

  // ---- the reader ----

  /** The mouse was moved over the map itself, and not only the page under it. */
  const pointed = useRef(false);
  useEffect(() => {
    if (!tip) return;
    const t = setTimeout(() => setTip(false), 1600);
    return () => clearTimeout(t);
  }, [tip]);
  useEffect(() => {
    if (!near0) setLive(false);
  }, [near0]);
  useEffect(() => {
    if (!live) return;
    const off = (e: globalThis.PointerEvent) => !stage.current?.contains(e.target as Node) && setLive(false);
    document.addEventListener("pointerdown", off, true);
    return () => document.removeEventListener("pointerdown", off, true);
  }, [live]);
  useEffect(() => {
    // Large, a finger at the edge moves the map too, not the page under it (hooks/use-drawer-swipe.ts).
    const d = stage.current;
    if (!full || !d) return;
    const stop = (e: TouchEvent) => e.stopPropagation();
    d.addEventListener("touchstart", stop, { passive: true });
    return () => d.removeEventListener("touchstart", stop);
  }, [full]);

  const hit = (e: { clientX: number; clientY: number }, reach: number): number | null => {
    const v = now.current;
    if (!v) return null;
    const r = box.current!.getBoundingClientRect();
    let [best, far] = [null as number | null, reach];
    spots.forEach((m, i) => {
      const [x, y] = place(m.xy, v, size);
      const d = Math.hypot(e.clientX - r.left - x, e.clientY - r.top - y);
      if (m.dot && d < far) [best, far] = [i, d];
    });
    return best;
  };
  const click = (e: MouseEvent) => {
    if (!box.current!.contains(e.target as Node)) return;
    const touch = (e.nativeEvent as globalThis.PointerEvent).pointerType !== "mouse";
    setOver(hit(e, touch ? 26 : 14));
    if (touch && !free) {
      knows = true;
      setLive(true);
    }
  };
  const move = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    if (e.movementX || e.movementY) pointed.current = true;
    setOver(e.buttons ? null : hit(e, 14));
  };

  const large = useCallback((on: boolean) => {
    const d = stage.current;
    if (!d) return;
    // The same element, moved to the browser's top layer: the map stays what it is.
    d.close();
    if (on) d.showModal();
    else d.show();
    setFull(on);
    d.querySelector<HTMLElement>("[data-full]")?.focus({ preventScroll: true });
  }, []);
  const zoom = (by: number) => {
    const v = now.current;
    if (!v) return;
    setMoved(true);
    show({ ...v, zoom: v.zoom + by }, 200);
  };
  const reset = () => {
    setMoved(false);
    if (home) show(home, 260);
  };

  const names = [...content.markers, ...content.circles].map((m) => m.label).filter(Boolean);
  const Size = full ? Minimize2Icon : Maximize2Icon;
  const said = trouble || (failed ? "The map can't be loaded right now." : "");
  const top = over !== null && spots[over] ? over : null;
  // The one that is pointed at lies on top.
  const order = spots.map((_, i) => i).sort((a, b) => Number(a === top) - Number(b === top));
  const topSide = (i: number): Side => {
    const v = now.current;
    if (!v) return "right";
    const [x, y] = place(spots[i]!.xy, v, size);
    return placeLabels([{ x, y, w: spots[i]!.w }], size)[0] ?? "above";
  };
  return (
    <div ref={room} className="wg-map-room" style={{ height }}>
      <dialog
        ref={stage}
        open
        role={full ? "dialog" : "group"}
        aria-label={names.length ? `Map: ${names.slice(0, 12).join(", ")}` : "Map"}
        className={cn("wg-map", full && "wg-map-full")}
        data-free={free}
        data-live={live && !full}
        data-over={top !== null}
        onCancel={(e) => {
          e.preventDefault();
          large(false);
        }}
        onClick={click}
        onPointerMove={move}
        onPointerLeave={() => {
          pointed.current = false;
          setTip(false);
        }}
      >
        <canvas ref={picture} className="wg-map-still" width={0} height={0} aria-hidden />
        <div ref={box} className="wg-map-base" data-ready={ready} />
        <svg className="wg-map-marks" aria-hidden data-shown={!!home}>
          <g ref={ways}>
            {drawn.circles.map((c, i) => <circle key={i} cx={c.x} cy={c.y} r={c.r} fill={inkOf(c.tone)} stroke={inkOf(c.tone)} className="wg-map-circle" />)}
            {drawn.ways.map((d, i) => <path key={`u${i}`} d={d} className="wg-map-way-under" />)}
            {drawn.ways.map((d, i) => <path key={i} d={d} className="wg-map-way" />)}
          </g>
          {order.map((i) => {
            const m = spots[i]!;
            const side = i === top ? (sides[i] ?? topSide(i)) : sides[i];
            return (
              <g key={i} ref={(el) => void (marks.current[i] = el)}>
                {m.dot && <circle r={i === top ? 8 : 7} fill={inkOf(m.tone)} className="wg-map-dot" />}
                {m.w > 0 && side && <Name text={m.text} side={m.dot ? side : null} />}
              </g>
            );
          })}
        </svg>
        <div className="wg-plot-tools wg-map-tools">
          <button type="button" aria-label="Back to the first view" title="Reset the view" data-shown={moved} disabled={!moved} onClick={reset}><RotateCcwIcon className="size-3.5" aria-hidden /></button>
          <button type="button" className="wg-map-step" aria-label="Zoom out" title={`Zoom out (${mac ? "⌘" : "Ctrl"} + scroll)`} onClick={() => zoom(-1)}><MinusIcon className="size-4" aria-hidden /></button>
          <button type="button" className="wg-map-step" aria-label="Zoom in" title={`Zoom in (${mac ? "⌘" : "Ctrl"} + scroll)`} onClick={() => zoom(1)}><PlusIcon className="size-4" aria-hidden /></button>
          <button type="button" data-full aria-label={full ? "Leave full screen" : "Full screen"} title={full ? "Leave full screen" : "Full screen"} onClick={() => large(!full)}><Size className="size-3.5" aria-hidden /></button>
        </div>
        {said ? <span className="wg-map-hint" role="status">{said}</span>
          : tip && !free ? <span className="wg-map-hint" role="status">{mac ? "⌘" : "Ctrl"} + scroll to zoom</span>
            : !free && !knows && <span className="wg-map-hint wg-map-touch">Tap to move</span>}
        <a className="wg-map-from" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a>
      </dialog>
    </div>
  );
}

/** `side` null: in the middle, a circle's name. */
function Name({ text, side }: { text: string; side: Side | null }) {
  const [x, y, anchor] = side === "right" ? [GAP, 0, "start"] as const : side === "left" ? [-GAP, 0, "end"] as const : [0, side === "above" ? 1 - GAP - HIGH / 2 : side === "below" ? GAP - 1 + HIGH / 2 : 0, "middle"] as const;
  return <text x={x} y={y} textAnchor={anchor} dominantBaseline="central" className="wg-map-name">{text}</text>;
}
