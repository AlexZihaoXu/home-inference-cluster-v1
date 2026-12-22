// A graph on an x/y plane, or a figure without axes (INF-5). What the lines mean is in plot.ts, the
// paths come from plot-draw.ts; here they're drawn, read off, moved and zoomed.
//
// Scrolling the page stays what the wheel and one finger do. Zooming: the buttons, Ctrl or ⌘ with the
// wheel (which is also what a trackpad's pinch sends), or two fingers. Moving: dragging with the mouse,
// or two fingers. One finger going sideways reads off values.

import { cn } from "@/lib/utils";
import { MinusIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Run } from "./expr";
import { useAppear, useHost, useWidth } from "./host";
import { textWidth } from "./measure";
import { short } from "./numeric";
import { chooseView, describePlot, fitView, keepsShape, parsePlot, pretty, readRange, trackOf, type Ink, type Shape, type ShapeOf, type View } from "./plot";
import { axesOf, drawPlot, fromX, fromY, inPi, placeNotes, planeOf, settle, snap, toX, toY, type Frame, type Mark } from "./plot-draw";
import { plotOf, type ElItem } from "./resolve";

const TEXT = 13;
const TICK = 12;
export const inkOf = (i: Ink) => (i === "ink" ? "var(--foreground)" : i === "muted" ? "var(--muted-foreground)" : `var(--wg-s${(i % 6) + 1})`);

/** A formula with raised exponents. */
export function Formula({ src }: { src: string }) {
  return <>{pretty(src).map((p, i) => (p.up ? <sup key={i}>{p.t}</sup> : <span key={i}>{p.t}</span>))}</>;
}

/** Roots and crossings depend on what's in sight; other lines don't. */
const looks = (el: ElItem["el"]) => parsePlot(el.source, el.done).some((l) => l.op === "roots" || l.op === "extrema" || l.op === "intersections");

const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function PlotView({ it, framed }: { it: ElItem; framed: boolean }) {
  const { el, p, scope } = it;
  const { state } = useHost();
  const appear = useAppear();
  const [ref, width] = useWidth<HTMLDivElement>();
  const plain = p.axes === false;
  const clip = `wg-clip-${useId()}`;

  // What's asked to be in sight, and what's chosen: once, so it stays put while a slider moves.
  const given = useMemo(() => {
    const run = new Run();
    return { x: readRange(p.x as never, scope, run), y: readRange(p.y as never, scope, run) };
  }, [p.x, p.y, scope]);
  const key = JSON.stringify([el.source, el.done, given.x, given.y, p.equal, plain]);
  const home = useRef<{ key: string; view: View; equal: boolean } | null>(null);
  const [again, setAgain] = useState(0);
  if (el.done && home.current?.key !== key + again) {
    const near = given.x ? { x0: given.x[0], x1: given.x[1] } : null;
    const { shapes } = plotOf(el, scope, near);
    const view = chooseView(shapes, given, plain);
    home.current = { key: key + again, view, equal: plain || keepsShape(shapes, view, p.equal) };
  }
  const base = home.current;
  const equal = base?.equal ?? false;

  // The height comes from the width and, where proportions matter, from what's to be shown.
  const small = width < 480;
  const ratio = base ? (base.view.y1 - base.view.y0) / (base.view.x1 - base.view.x0) : 0.6;
  const height = Math.round(plain ? Math.min(small ? 280 : 320, Math.max(170, width * ratio)) : equal ? Math.min(small ? width : 420, Math.max(small ? width * 0.75 : 300, width * ratio)) : small ? Math.max(240, width * 0.78) : Math.min(360, width * 0.56));

  const [moved, setMoved] = useState<{ key: string; view: View } | null>(null);
  const frameOf = useCallback((view: View): Frame => {
    // Axis labels sit beside the axes; an axis at the edge gets room for them outside.
    if (plain || !base) return { w: width, h: height, left: 0, bottom: 0, view };
    const b = base.view;
    const edgeX = -b.x0 / (b.x1 - b.x0);
    const edgeY = -b.y0 / (b.y1 - b.y0);
    const biggest = Math.max(...axesOf({ w: width, h: height, left: 0, bottom: 0, view }, { x: false, y: false }, equal).y.map((t) => textWidth(t.text, TICK)), 8);
    const left = edgeX < 0.075 || edgeX > 1 ? Math.ceil(biggest / 4) * 4 + 12 : 0;
    const bottom = edgeY < 0.075 || edgeY > 1 ? (p.xlabel ? 42 : 24) : 0;
    return { w: width, h: height, left, bottom, view };
  }, [width, height, plain, base, equal, p.xlabel]);

  const start = useMemo(() => {
    if (!base || width <= 0) return null;
    const f = frameOf(base.view);
    const q = planeOf(f);
    return fitView(base.view, q.w, q.h, equal);
  }, [base, width, frameOf, equal]);
  const view = moved && moved.key === key ? moved.view : start;
  const frame = view ? frameOf(view) : null;

  const seeks = useMemo(() => looks(el), [el]);
  const plot = useMemo(() => (el.done ? plotOf(el, scope, seeks && view ? { x0: view.x0, x1: view.x1 } : null) : null), [el, scope, seeks, seeks ? view?.x0 : 0, seeks ? view?.x1 : 0]);
  const drawn = useMemo(() => (plot && frame ? drawPlot(plot.shapes, frame) : null), [plot, frame?.w, frame?.h, frame?.left, frame?.bottom, view]);
  const pi = useMemo(() => ({ x: !!base && inPi(base.view.x0, base.view.x1), y: !!base && inPi(base.view.y0, base.view.y1) }), [base]);

  // ---- moving and zooming ----
  const now = useRef({ view, start, frame });
  now.current = { view, start, frame };
  const anim = useRef(0);
  const go = useCallback((to: View | null, smooth = false) => {
    cancelAnimationFrame(anim.current);
    const { view: from, start: s } = now.current;
    if (!from || !s) return;
    const target = to ?? s;
    const wide = (v: View) => v.x1 - v.x0;
    // Not further in or out than makes sense for what's drawn.
    if (to && (wide(to) < wide(s) / 2000 || wide(to) > wide(s) * 200)) return;
    if (!smooth || reduced()) return setMoved(to ? { key, view: target } : null);
    const t0 = performance.now();
    const step = (t: number) => {
      const u = Math.min(1, (t - t0) / 200);
      const e = 1 - (1 - u) ** 3;
      const mix = (a: number, b: number) => a + (b - a) * e;
      if (u >= 1) return setMoved(to ? { key, view: target } : null);
      setMoved({ key, view: { x0: mix(from.x0, target.x0), x1: mix(from.x1, target.x1), y0: mix(from.y0, target.y0), y1: mix(from.y1, target.y1) } });
      anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  }, [key]);
  useEffect(() => () => cancelAnimationFrame(anim.current), []);
  /** By a factor, keeping the place at (px, py) where it is; the middle by default. */
  const zoom = useCallback((k: number, at?: [number, number], smooth = false) => {
    const { view: v, frame: f } = now.current;
    if (!v || !f) return;
    const [cx, cy] = at ? [fromX(f, at[0]), fromY(f, at[1])] : [(v.x0 + v.x1) / 2, (v.y0 + v.y1) / 2];
    go({ x0: cx - (cx - v.x0) * k, x1: cx + (v.x1 - cx) * k, y0: cy - (cy - v.y0) * k, y1: cy + (v.y1 - cy) * k }, smooth);
  }, [go]);

  const svg = useRef<SVGSVGElement | null>(null);
  const ready = !!frame && !!drawn;
  useEffect(() => {
    const s = svg.current;
    if (!s || plain) return;
    const place = (x: number, y: number): [number, number] => {
      const r = s.getBoundingClientRect();
      return [x - r.left, y - r.top];
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (Math.abs(e.deltaY) < 30 ? 0.01 : 0.004)), place(e.clientX, e.clientY));
    };
    // Two fingers: ours, not the page's.
    let last: { d: number; x: number; y: number } | null = null;
    const two = (e: TouchEvent) => {
      const [a, b] = [e.touches[0]!, e.touches[1]!];
      const [x, y] = place((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      return { d: Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), x, y };
    };
    const touch = (e: TouchEvent) => {
      if (e.touches.length !== 2) return void (last = null);
      if (e.cancelable) e.preventDefault();
      const t = two(e);
      const { view: v, frame: f } = now.current;
      if (last && v && f) {
        const k = last.d / t.d;
        const [cx, cy] = [fromX(f, last.x), fromY(f, last.y)];
        const q = planeOf(f);
        const [w, h] = [(v.x1 - v.x0) * k, (v.y1 - v.y0) * k];
        const x0 = cx - ((t.x - f.left) / q.w) * w;
        const y1 = cy + (t.y / q.h) * h;
        go({ x0, x1: x0 + w, y0: y1 - h, y1 });
      }
      last = t;
    };
    const opts = { passive: false } as const;
    s.addEventListener("wheel", wheel, opts);
    s.addEventListener("touchstart", touch, opts);
    s.addEventListener("touchmove", touch, opts);
    s.addEventListener("touchend", touch, opts);
    return () => {
      s.removeEventListener("wheel", wheel);
      s.removeEventListener("touchstart", touch);
      s.removeEventListener("touchmove", touch);
      s.removeEventListener("touchend", touch);
    };
  }, [zoom, go, plain, ready]);

  const [read, setRead] = useState<[number, number] | null>(null);
  const [held, setHeld] = useState(false);
  const pan = useRef<{ x: number; y: number; view: View } | null>(null);
  const local = (e: PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (e.pointerType !== "mouse") return setRead(e.isPrimary ? local(e) : null);
    if (e.button !== 0 || !view || plain) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pan.current = { x: e.clientX, y: e.clientY, view };
  };
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (!e.isPrimary) return setRead(null);
    if (!pan.current || !frame) return setRead(local(e));
    const [dx, dy] = [e.clientX - pan.current.x, e.clientY - pan.current.y];
    if (!held && Math.hypot(dx, dy) < 3) return;
    setHeld(true);
    setRead(null);
    const q = planeOf(frame);
    const v = pan.current.view;
    const [ux, uy] = [((v.x1 - v.x0) / q.w) * dx, ((v.y1 - v.y0) / q.h) * dy];
    go({ x0: v.x0 - ux, x1: v.x1 - ux, y0: v.y0 + uy, y1: v.y1 + uy });
  };
  const up = () => {
    pan.current = null;
    setHeld(false);
  };

  const [grabbed, setGrabbed] = useState<string | null>(null);
  const slots = useRef(new Map<string, number>());

  const legend = plot?.shapes.filter((s) => s.legend) ?? [];
  const many = (plot?.shapes.filter((s) => s.k === "region" || s.k === "zone").length ?? 0) > 1;
  // The buttons share a line with the title or the legend; without either they sit in the corner.
  const head = legend.length > 0 || !!p.title;
  const off = !moved || moved.key !== key;
  const reset = () => {
    // Chosen anew for the current values, where the ranges weren't given.
    if (!given.x || !given.y) setAgain((n) => n + 1);
    go(null, !!given.x && !!given.y);
  };
  const tools = plain ? null : (
    <div className="wg-plot-tools" data-corner={!head}>
      <button type="button" aria-label="Back to the first view" title="Reset the view" data-shown={!off} disabled={off} onClick={reset}><RotateCcwIcon className="size-3.5" aria-hidden /></button>
      <button type="button" aria-label="Zoom out" title="Zoom out (Ctrl + scroll, or two fingers)" onClick={() => zoom(1.6, undefined, true)}><MinusIcon className="size-4" aria-hidden /></button>
      <button type="button" aria-label="Zoom in" title="Zoom in (Ctrl + scroll, or two fingers)" onClick={() => zoom(1 / 1.6, undefined, true)}><PlusIcon className="size-4" aria-hidden /></button>
    </div>
  );
  if (el.done && plot && plot.shapes.length === 0 && plot.errors.length === 0) return null;
  const body = () => {
    if (!frame || !drawn || !view || !plot) return null;
    const plane = planeOf(frame);
    const axes = plain ? null : axesOf(frame, pi, equal);
    const drags = drawn.marks.filter((m): m is Mark & { shape: ShapeOf<"point"> } => m.shape.k === "point" && !!m.shape.drag);

    // The axes, and where their numbers go: beside them, or at the edge while they're out of sight.
    const ax = Math.min(frame.w, Math.max(frame.left, toX(frame, 0)));
    const ay = Math.min(plane.h, Math.max(0, toY(frame, 0)));
    const zeroX = view.x0 <= 0 && view.x1 >= 0;
    const zeroY = view.y0 <= 0 && view.y1 >= 0;
    // Beside a scale at the edge a plain "x" says nothing.
    const names = { x: p.xlabel ?? (frame.bottom ? "" : "x"), y: p.ylabel ?? (frame.left ? "" : "y") };
    const nameW = textWidth(names.x, TICK);
    const labels: Array<{ x: number; y: number; w: number; h: number }> = [];
    const xt = (axes?.x ?? []).flatMap((t) => {
      const w = textWidth(t.text, TICK);
      const y = frame.bottom ? plane.h + 17 : ay + 16 > plane.h - 4 ? plane.h - 6 : ay + 16;
      if (t.v === 0 && !frame.left && !frame.bottom) return [];
      if (t.px - w / 2 < (frame.bottom ? 0 : 3) || t.px + w / 2 > frame.w - 1) return [];
      const box = (dx: number, dy = 0) => ({ x: t.px - w / 2 + dx, y: y - 11 + dy, w, h: 13 });
      const s = w / 2 + 6;
      return [{ ...t, y, boxes: frame.bottom ? [box(0)] : [box(0), box(s), box(-s), box(0, -24), box(s, -24), box(-s, -24)] }];
    });
    const yt = (axes?.y ?? []).flatMap((t) => {
      const w = textWidth(t.text, TICK);
      if (t.v === 0 && !frame.left && (!frame.bottom || zeroX)) return [];
      if (t.px < (frame.left ? -1 : 8) || t.px > plane.h + (frame.bottom || frame.left ? 1 : -6)) return [];
      const right = frame.left ? frame.left - 7 : Math.max(w + 5, ax - 7);
      const box = (dx: number, dy = 0) => ({ x: right - w + dx, y: t.px - 6 + dy, w, h: 13 });
      return [{ ...t, x: right, boxes: frame.left ? [box(0)] : [box(0), box(0, -12), box(0, 12), box(w + 14), box(w + 14, -12), box(w + 14, 12)] }];
    });
    const [atX, atY] = [settle(xt, drawn.marks), settle(yt, drawn.marks)];
    xt.forEach((t, i) => labels.push(t.boxes[atX[i]!]!));
    yt.forEach((t, i) => labels.push(t.boxes[atY[i]!]!));
    const nameAt = !axes ? null : {
      x: { x: frame.w - (frame.bottom ? 1 : 6), y: !frame.bottom ? Math.max(16, ay - 8) : p.xlabel ? plane.h + 36 : plane.h - 8 },
      y: { x: frame.left ? frame.left + 7 : Math.min(frame.w - textWidth(names.y, TICK) - 8, ax + 8), y: 13 },
    };
    if (nameAt) labels.push({ x: nameAt.x.x - nameW, y: nameAt.x.y - 11, w: nameW, h: 14 }, { x: nameAt.y.x, y: 2, w: textWidth(names.y, TICK), h: 14 }, ...(head ? [] : [{ x: frame.w - 40, y: 0, w: 40, h: 104 }]));
    // The axes themselves are lines a label shouldn't sit on.
    if (axes && zeroX) labels.push({ x: toX(frame, 0) - 1, y: 0, w: 2, h: plane.h });
    if (axes && zeroY) labels.push({ x: frame.left, y: toY(frame, 0) - 1, w: plane.w, h: 2 });
    const placed = placeNotes(drawn.notes, drawn.marks, { w: frame.w, h: plane.h }, labels, (t, bold) => textWidth(t, TEXT) * (bold ? 1.06 : 1), slots.current);
    slots.current = new Map(placed.map((n) => [n.id, n.slot]));

    const seen = read && !held && !grabbed ? readOff(drawn.marks, frame, read, axes?.xs.step ?? 0, plot.shapes) : null;
    return (
      <>
        <svg
          ref={svg}
          width={frame.w}
          height={frame.h}
          role="img"
          aria-label={`${plain ? "Figure" : `Graph, x from ${short(view.x0, 3)} to ${short(view.x1, 3)}, y from ${short(view.y0, 3)} to ${short(view.y1, 3)}`}: ${describePlot(plot.shapes).join("; ")}`}
          className="wg-plane-svg"
          data-held={held}
          data-move={!plain}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => { up(); setRead(null); }}
          onPointerLeave={() => !pan.current && setRead(null)}
        >
          <defs>
            <clipPath id={clip}><rect x={frame.left} y={0} width={plane.w} height={plane.h} /></clipPath>
          </defs>
          {/* Something to point at everywhere. */}
          <rect width={frame.w} height={frame.h} fill="transparent" />
          {axes && (
            <g aria-hidden>
              <path className="wg-fineline" d={axes.fineX.map((x) => `M${crisp(x)},0V${plane.h}`).join("") + axes.fineY.map((y) => `M${frame.left},${crisp(y)}H${frame.w}`).join("")} />
              <path className="wg-gridline" d={axes.x.map((t) => `M${crisp(t.px)},0V${plane.h}`).join("") + axes.y.map((t) => `M${frame.left},${crisp(t.px)}H${frame.w}`).join("")} />
              <path className="wg-axisline" d={`${zeroX ? `M${crisp(toX(frame, 0))},0V${plane.h}` : ""}${zeroY ? `M${frame.left},${crisp(toY(frame, 0))}H${frame.w}` : ""}`} />
            </g>
          )}
          {/* Under the curves, so their numbers never cut into one. */}
          {axes && (
            <g aria-hidden className="wg-ticks">
              {xt.map((t, i) => { const b = t.boxes[atX[i]!]!; return <text key={t.v} x={b.x + b.w / 2} y={b.y + 11} textAnchor="middle">{t.text}</text>; })}
              {yt.map((t, i) => { const b = t.boxes[atY[i]!]!; return <text key={t.v} x={b.x + b.w} y={b.y + 10} textAnchor="end">{t.text}</text>; })}
              <text {...nameAt!.x} textAnchor="end" className={p.xlabel ? undefined : "wg-var"}>{names.x}</text>
              <text {...nameAt!.y} className={p.ylabel ? undefined : "wg-var"}>{names.y}</text>
            </g>
          )}
          <g clipPath={`url(#${clip})`}>
            {drawn.marks.map((m) => m.fill && <path key={m.id} d={m.fill} fill={inkOf(m.ink)} className="wg-shade" data-many={many && !(m.shape.k === "zone" && m.shape.all)} />)}
            {drawn.marks.map((m) => (
              <g key={m.id}>
                {m.line && <path d={m.line} fill="none" stroke={inkOf(m.ink)} className={cn("wg-stroke", m.fine && "wg-stroke-fine", m.ink === "muted" && "wg-stroke-quiet")} strokeDasharray={m.dashed ? "6 5" : undefined} />}
                {m.solid && <path d={m.solid} fill={inkOf(m.ink)} />}
              </g>
            ))}
            {seen?.x !== undefined && <path d={`M${crisp(seen.x)},0V${plane.h}`} className="wg-cross" />}
          </g>
          {drawn.marks.map((m) => m.dots?.map((d, i) => d.x > frame.left - 5 && d.x < frame.w + 5 && d.y > -5 && d.y < plane.h + 5 && (
            <circle key={`${m.id}.${i}`} cx={d.x} cy={d.y} r={d.r} fill={d.open ? "var(--wg-surface)" : inkOf(m.ink)} stroke={d.open ? inkOf(m.ink) : "var(--wg-surface)"} strokeWidth={d.open ? 2 : 1.5} />
          )))}
          {seen?.dots.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={4.5} fill={inkOf(d.ink)} className="wg-dot" />)}
          {placed.map((n) => <text key={n.id} x={n.x} y={n.y} textAnchor="middle" dominantBaseline="central" className={cn("wg-note-text", n.bold && "wg-strong")}>{n.text}</text>)}
        </svg>
        {drags.map((m) => (
          <DragPoint
            key={m.id}
            shape={m.shape}
            frame={frame}
            color={m.ink === "ink" ? "var(--ring)" : inkOf(m.ink)}
            steps={{ x: axes?.xs.step ?? stepIn(frame.view.x1 - frame.view.x0), y: axes?.ys.step ?? stepIn(frame.view.y1 - frame.view.y0) }}
            onGrab={(on) => { setGrabbed(on ? m.id : null); setRead(null); }}
            onMove={(q) => state.set(scope.prefix + m.shape.drag!.name, q)}
            place={(x, y) => {
              const track = trackOf(m.shape.drag!.line, scope, new Run());
              const v = frame.view;
              return track ? track(x, y, { dx: v.x1 - v.x0, dy: v.y1 - v.y0 }) : [x, y];
            }}
          />
        ))}
        {seen && seen.rows.length > 0 && (
          <div className="wg-tip" style={{ left: seen.tip[0], top: 6, translate: seen.tip[0] > frame.w / 2 ? "calc(-100% - 12px) 0" : "12px 0" }}>
            {seen.head && <div className="wg-sub">{seen.head}</div>}
            {seen.rows.map((r, i) => (
              <div key={i} className="flex items-center gap-2">
                {r.ink !== null && <i style={{ background: inkOf(r.ink) }} />}
                {r.name && <span className="text-muted-foreground wg-tip-name"><Formula src={r.name} /></span>}
                <span className="wg-value ml-auto">{r.value}</span>
              </div>
            ))}
          </div>
        )}
        {!head && tools}
      </>
    );
  };
  return (
    <figure className={cn("wg-plot", framed && "wg-framed", appear)}>
      {head && (
        <div className="wg-plot-head">
          <div className="min-w-0 flex-1">
            {p.title && <h5 className="wg-title">{p.title}</h5>}
            {legend.length > 0 && (
              <ul className="wg-keys wg-plot-keys">
                {legend.map((s) => (
                  <li key={s.id}>
                    <Swatch s={s} />
                    <span>{"text" in s.legend! ? s.legend.text : <Formula src={s.legend!.formula} />}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {el.done && tools}
        </div>
      )}
      <div ref={ref} className="wg-plane" style={{ height: width > 0 ? height : 300 }}>
        {!el.done ? <div className="wg-wait h-full"><span className="shimmer-text">Drawing…</span></div> : body()}
      </div>
      {plot && plot.errors.length > 0 && (
        <p className="wg-sub">Not drawn: {plot.errors.slice(0, 4).map((e, i) => <span key={i}>{i > 0 && ", "}<code title={e.why}>{e.src.slice(0, 60)}</code></span>)}{plot.errors.length > 4 && ` and ${plot.errors.length - 4} more`}</p>
      )}
    </figure>
  );
}

const crisp = (v: number) => Math.round(v - 0.5) + 0.5;
const stepIn = (span: number) => 10 ** Math.round(Math.log10(span / 10));

/** The legend's mark: a line as it's drawn, or a patch for an area. */
function Swatch({ s }: { s: Shape }) {
  const filled = s.k === "area" || s.k === "region" || s.k === "zone";
  if (s.k === "points" && !s.list.length) return null;
  return (
    <svg width="18" height="12" aria-hidden className="wg-swatch">
      {filled && <rect x="1" y="1" width="16" height="10" rx="3" fill={inkOf(s.ink)} opacity="0.28" />}
      {s.k === "points" ? <circle cx="9" cy="6" r="4" fill={inkOf(s.ink)} /> : s.k !== "area" && !("all" in s) && <path d={filled ? "M1,1H17" : "M1,6H17"} transform={filled ? "translate(0 1)" : undefined} stroke={inkOf(s.ink)} strokeWidth="2.25" strokeLinecap="round" strokeDasharray={s.dashed || ("strict" in s && s.strict) ? "4 4" : undefined} />}
    </svg>
  );
}

interface Seen {
  x?: number;
  head: string | null;
  rows: Array<{ ink: Ink | null; name: string; value: string }>;
  dots: Array<{ x: number; y: number; ink: Ink }>;
  tip: [number, number];
}
/** What's at the pointer: a point nearby, else the value of every curve above and below. */
function readOff(marks: Mark[], f: Frame, at: [number, number], step: number, shapes: Shape[]): Seen | null {
  const plane = planeOf(f);
  if (at[0] < f.left || at[1] > plane.h) return null;
  const pair = (x: number, y: number) => `(${short(x, 4)}, ${short(y, 4)})`;
  const name = (s: Shape) => (s.legend ? ("text" in s.legend ? s.legend.text.replace(/[:,].*$/, "") : s.legend.formula.length > 24 ? s.legend.formula.split("=")[0]!.trim() : s.legend.formula) : s.label ?? "");
  // A dot under the pointer.
  let near: { d: number; x: number; y: number; m: Mark; v: [number, number] } | null = null;
  for (const m of marks) {
    const list = m.shape.k === "point" ? [m.shape.at] : m.shape.k === "points" ? m.shape.list : [];
    for (const v of list) {
      const [x, y] = [toX(f, v[0]), toY(f, v[1])];
      const d = Math.hypot(x - at[0], y - at[1]);
      if (d < 13 && d < (near?.d ?? Infinity)) near = { d, x, y, m, v };
    }
  }
  if (near) {
    const label = near.m.shape.k === "point" ? near.m.shape.label ?? "" : "";
    return { head: null, rows: [{ ink: null, name: label.startsWith("(") ? "" : label, value: pair(...near.v) }], dots: [], tip: [near.x, near.y] };
  }
  // A curve that isn't a function of x: the closest place on it.
  let best: { d: number; x: number; y: number; m: Mark } | null = null;
  for (const m of marks) {
    const k = m.shape.k;
    if (k !== "param" && k !== "implicit" && k !== "zone" && k !== "circle" && !((k === "fn" || k === "region") && ("axis" in m.shape ? m.shape.axis === "x" : m.shape.side === "left" || m.shape.side === "right"))) continue;
    for (const r of m.along) for (let i = 1; i < r.length; i++) {
      const [p, q] = [r[i - 1]!, r[i]!];
      const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
      const t = Math.min(1, Math.max(0, ((at[0] - p[0]) * dx + (at[1] - p[1]) * dy) / (dx * dx + dy * dy || 1)));
      const [x, y] = [p[0] + t * dx, p[1] + t * dy];
      const d = Math.hypot(x - at[0], y - at[1]);
      if (d < 16 && d < (best?.d ?? Infinity)) best = { d, x, y, m };
    }
  }
  if (best) return { head: null, rows: [{ ink: best.m.ink, name: name(best.m.shape), value: `(${short(fromX(f, best.x), 3)}, ${short(fromY(f, best.y), 3)})` }], dots: [{ x: best.x, y: best.y, ink: best.m.ink }], tip: [best.x, best.y] };
  if (!step) return null;
  const x = snap(fromX(f, at[0]), (f.view.x1 - f.view.x0) / plane.w, step, 4);
  const rows: Seen["rows"] = [];
  const dots: Seen["dots"] = [];
  for (const s of shapes) {
    if (!(s.k === "fn" && s.axis === "y") && !(s.k === "region" && (s.side === "above" || s.side === "below"))) continue;
    const y = s.f(x);
    if (!Number.isFinite(y)) continue;
    rows.push({ ink: s.ink, name: name(s).replace(/ at x = .*$/, ""), value: short(Math.abs(y) < (f.view.y1 - f.view.y0) * 1e-9 ? 0 : y) });
    const py = toY(f, y);
    if (py > -4 && py < plane.h + 4) dots.push({ x: toX(f, x), y: py, ink: s.ink });
  }
  if (!rows.length) return null;
  return { x: toX(f, x), head: `x = ${short(x)}`, rows: rows.slice(0, 6), dots, tip: [toX(f, x), at[1]] };
}

/** A point to drag, or to move with the arrow keys. */
function DragPoint({ shape, frame, color, steps, onGrab, onMove, place }: { shape: ShapeOf<"point">; frame: Frame; color: string; steps: { x: number; y: number }; onGrab: (on: boolean) => void; onMove: (p: [number, number]) => void; place: (x: number, y: number) => [number, number] }) {
  const [on, setOn] = useState(false);
  const from = useRef<{ dx: number; dy: number } | null>(null);
  const [x, y] = shape.at;
  const [px, py] = [toX(frame, x), toY(frame, y)];
  const plane = planeOf(frame);
  const put = (u: number, v: number) => {
    const q = place(u, v);
    if (Number.isFinite(q[0]) && Number.isFinite(q[1])) onMove([Number(q[0].toPrecision(12)), Number(q[1].toPrecision(12))]);
  };
  const name = shape.drag!.name;
  const words = `(${short(x, 4)}, ${short(y, 4)})`;
  if (px < frame.left - 8 || px > frame.w + 8 || py < -8 || py > plane.h + 8) return null;
  const free = !shape.drag!.line.on;
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`Point ${shape.label || name}, movable`}
      aria-valuenow={Number(x.toPrecision(6))}
      aria-valuetext={`x ${short(x, 4)}, y ${short(y, 4)}`}
      aria-roledescription="draggable point"
      className="wg-drag"
      data-on={on}
      style={{ left: px, top: py, color }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        from.current = { dx: px - e.clientX, dy: py - e.clientY };
        setOn(true);
        onGrab(true);
      }}
      onPointerMove={(e) => {
        if (!from.current) return;
        const u = Math.min(frame.w, Math.max(frame.left, e.clientX + from.current.dx));
        const v = Math.min(plane.h, Math.max(0, e.clientY + from.current.dy));
        const [ux, uy] = [(frame.view.x1 - frame.view.x0) / plane.w, (frame.view.y1 - frame.view.y0) / plane.h];
        // On a curve given by x and y the curve decides, so nothing is rounded first.
        const curve = shape.drag!.line.on && "l" in shape.drag!.line.on;
        put(curve ? fromX(frame, u) : snap(fromX(frame, u), ux, steps.x), curve ? fromY(frame, v) : snap(fromY(frame, v), uy, steps.y));
      }}
      onLostPointerCapture={() => {
        from.current = null;
        setOn(false);
        onGrab(false);
      }}
      onKeyDown={(e: KeyboardEvent) => {
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
        if (!d || e.altKey || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        const k = e.shiftKey ? 1 : 0.1;
        const next = (v: number, s: number, q: number) => (q ? Number((Math.round((v + q * s * k) / (s * k)) * s * k).toPrecision(12)) : v);
        put(next(x, steps.x, d[0]!), next(y, steps.y, d[1]!));
      }}
    >
      <span className="wg-drag-dot" data-free={free} />
      <span className="wg-drag-place" data-side={py < 40 ? "below" : "above"} aria-hidden>{words}</span>
    </div>
  );
}
