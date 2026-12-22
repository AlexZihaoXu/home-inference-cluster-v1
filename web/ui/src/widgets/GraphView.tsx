// Draws state machines, graphs and trees (INF-5). The model lists what connects (graph.ts), layout.ts
// places it; here it's sized, drawn, and for state machines run step by step (automaton.ts).
// Nothing is drawn until the block is complete, so a drawing never rearranges itself while it's written.

import { cn } from "@/lib/utils";
import { PlayIcon, RotateCcwIcon, StepForwardIcon } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { canRun, run, type Trace } from "./automaton";
import { describe, describeSequence, parseFlow, parseMachine, parseSequence, parseTree, type Graph, type Sequence } from "./graph";
import { useAppear, useHost, useWidth } from "./host";
import { ARROW, layoutGraph, layoutSequence, layoutTree, type Layout, type Point, type Size } from "./layout";
import type { El } from "./parse";
import type { Props } from "./resolve";
import { SideScroll } from "./SideScroll";

const FONT = 14;
const LABEL = 13;
const LINE_H = 19;
const RADIUS = 26;

let pen: CanvasRenderingContext2D | null | undefined;
function textWidth(s: string, size: number, mono = false): number {
  pen ??= typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!pen) return s.length * size * 0.56;
  const css = getComputedStyle(document.documentElement);
  pen.font = `${size}px ${mono ? css.getPropertyValue("--font-mono") || "monospace" : getComputedStyle(document.body).fontFamily}`;
  return pen.measureText(s).width;
}

/** Lines no wider than `max`, broken at spaces. */
function wrap(s: string, max: number, size: number): string[] {
  const out: string[] = [];
  for (const line of s.split("\n")) {
    let cur = "";
    for (const w of line.split(/\s+/)) {
      if (cur && textWidth(`${cur} ${w}`, size) > max) {
        out.push(cur);
        cur = w;
      } else cur = cur ? `${cur} ${w}` : w;
    }
    out.push(cur);
  }
  return out.slice(0, 12);
}

/** "q0", "q_10", "S1" → the letter with a small number below. */
const SUB = /^(\p{L})_?\{?(\d{1,2})\}?$/u;

interface Drawn {
  graph: Graph;
  kind: "machine" | "graph" | "tree";
  lines: string[][];
  /** Several lines of code in a box: monospace, from the left. */
  code: boolean[];
  sizes: Size[];
  labels: string[];
  labelSizes: Array<Size | null>;
}

function measure(graph: Graph, kind: Drawn["kind"]): Drawn {
  const code = graph.nodes.map((n) => kind === "graph" && n.shape === "box" && n.label.includes("\n"));
  const lines = graph.nodes.map((n, i) => (code[i] ? n.label.split("\n").slice(0, 20) : kind === "machine" ? [n.label.replace(/\s+/g, " ")] : wrap(n.label, n.shape === "diamond" ? 130 : 190, FONT)));
  const wide = lines.map((ls, i) => Math.max(...ls.map((l) => textWidth(l, FONT, code[i]))));
  // Short names fit circles; when one doesn't, all states are pills.
  const circles = kind === "machine" && wide.every((w, i) => w <= RADIUS * 1.55 || SUB.test(lines[i]![0]!));
  const sizes = graph.nodes.map((n, i): Size => {
    const h = lines[i]!.length * LINE_H;
    if (kind === "tree") return { w: wide[i]!, h };
    if (n.shape === "circle") return circles ? { w: RADIUS * 2, h: RADIUS * 2 } : { w: Math.max(56, wide[i]! + 32), h: 42 };
    if (n.shape === "diamond") return { w: Math.max(96, wide[i]! * 1.35 + 44), h: h * 1.5 + 34 };
    return { w: Math.max(48, wide[i]! + 28), h: h + 20 };
  });
  const labels = graph.edges.map((e) => e.labels.join(", "));
  const labelSizes = labels.map((l) => (l ? { w: textWidth(l, LABEL) + 2, h: 17 } : null));
  return { graph, kind, lines, code, sizes, labels, labelSizes };
}

function place(d: Drawn, direction: "right" | "down"): Layout {
  if (d.kind === "tree") return layoutTree(d.graph, d.sizes);
  return layoutGraph({ graph: d.graph, direction, nodes: d.sizes, labels: d.labelSizes, sideLoops: d.kind === "graph" && direction === "down" });
}

/** How it flows: as wanted when that fits, else downward if that's narrower. */
function fit(d: Drawn, width: number, wish?: string): Layout & { direction: "right" | "down" } {
  const first = wish === "down" || wish === "right" ? wish : d.graph.direction;
  const a = place(d, first);
  if (d.kind === "tree" || first === "down" || a.w <= width) return { ...a, direction: first };
  const b = place(d, "down");
  return b.w < a.w * 0.8 ? { ...b, direction: "down" } : { ...a, direction: first };
}

export function GraphView({ el, p, id, framed }: { el: El; p: Props; id: string; framed: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const kind = el.tag as Drawn["kind"] | "sequence";
  const { drawn, sequence } = useMemo((): { drawn: Drawn | null; sequence: Sequence | null } => {
    const none = { drawn: null, sequence: null };
    if (!el.done) return none;
    if (kind === "sequence") {
      const s = parseSequence(el.source);
      return s.messages.length ? { drawn: null, sequence: s } : none;
    }
    if (kind === "graph") {
      const g = parseFlow(el.source);
      if (g.sequence) return { drawn: null, sequence: g.sequence };
      return g.nodes.length ? { drawn: measure(g, kind), sequence: null } : none;
    }
    const g = kind === "machine" ? parseMachine(el.source, p.start ?? "", p.accept ?? "") : parseTree(el.source);
    return g.nodes.length ? { drawn: measure(g, kind), sequence: null } : none;
  }, [kind, el.done, el.source, p.start, p.accept]);
  const layout = useMemo(() => (drawn && width ? fit(drawn, width, p.direction) : null), [drawn, width, p.direction]);
  const runs = !!drawn && kind === "machine" && canRun(drawn.graph);
  const [seen, setSeen] = useState<{ trace: Trace; step: number } | null>(null);
  const [waited] = useState(!el.done);
  if (el.done && !drawn && !sequence) return null;
  // Small drawings a little larger, wide ones smaller, down to where the text is still readable.
  const scale = layout ? Math.min(kind === "tree" ? 1.1 : 1.25, Math.max(1, 440 / layout.h), Math.max(0.72, width / layout.w)) : 1;
  return (
    <figure className={cn("wg-graph", framed && "wg-framed")}>
      {p.title && <figcaption className="wg-caps">{p.title}</figcaption>}
      <SideScroll inner={ref}>
        {!el.done && <div className="wg-wait"><span className="shimmer-text">Drawing…</span></div>}
        {sequence && width > 0 && <SequenceDrawing s={sequence} width={width} appear={waited} />}
        {drawn && layout && (
          <Drawing d={drawn} l={layout} scale={scale} seen={seen} label={describe(drawn.graph, drawn.kind)} appear={waited} />
        )}
      </SideScroll>
      {runs && drawn && <Runner graph={drawn.graph} first={p.input ?? ""} id={id} onStep={setSeen} />}
    </figure>
  );
}

const head = (t: Point & { angle: number }) => `translate(${t.x} ${t.y}) rotate(${(t.angle * 180) / Math.PI})`;
const HEAD = `M0,0L${-ARROW},${-ARROW * 0.46}L${-ARROW},${ARROW * 0.46}Z`;

function Drawing({ d, l, scale, seen, label, appear }: { d: Drawn; l: Layout & { direction: string }; scale: number; seen: { trace: Trace; step: number } | null; label: string; appear: boolean }) {
  const { graph: g, kind } = d;
  const active = seen?.trace.active[seen.step];
  const taken = seen?.trace.taken[seen.step];
  return (
    <svg width={l.w * scale} height={l.h * scale} viewBox={`0 0 ${l.w} ${l.h}`} role="img" aria-label={label} className={cn("wg-drawing", appear && "wg-in")} data-kind={kind} data-run={!!seen}>
      {g.edges.map((e, i) => {
        const pl = l.edges[i]!;
        return (
          <g key={i} data-on={taken?.has(i)} className="wg-edge">
            <path d={pl.path} strokeDasharray={e.dashed ? "5 4" : undefined} />
            {!e.plain && <path d={HEAD} transform={head(pl.tip)} className="wg-head" />}
          </g>
        );
      })}
      {l.start.map((s, i) => {
        const angle = Math.atan2(s.to.y - s.from.y, s.to.x - s.from.x);
        return (
          <g key={i} className="wg-edge">
            <path d={`M${s.from.x},${s.from.y}L${s.to.x - Math.cos(angle) * (ARROW - 2)},${s.to.y - Math.sin(angle) * (ARROW - 2)}`} />
            <path d={HEAD} transform={head({ ...s.to, angle })} className="wg-head" />
          </g>
        );
      })}
      {g.nodes.map((n, i) => {
        const c = l.nodes[i]!;
        const s = d.sizes[i]!;
        const ls = d.lines[i]!;
        const sub = kind === "machine" ? SUB.exec(ls[0]!) : null;
        const leaf = kind === "tree" && !g.edges.some((e) => e.from === i);
        const x = c.x - s.w / 2;
        const y = c.y - s.h / 2;
        const r = n.shape === "box" ? 8 : Math.min(s.w, s.h) / 2;
        return (
          <g key={i} data-on={active?.has(i)} className={cn("wg-node", leaf && "wg-leaf")}>
            {kind === "tree" ? null : n.shape === "diamond" ? (
              <path d={`M${c.x},${y}L${x + s.w},${c.y}L${c.x},${y + s.h}L${x},${c.y}Z`} strokeLinejoin="round" />
            ) : (
              <rect x={x} y={y} width={s.w} height={s.h} rx={r} />
            )}
            {n.double && <rect x={x + 4} y={y + 4} width={s.w - 8} height={s.h - 8} rx={r - 4} className="wg-inner" />}
            <text x={d.code[i] ? x + 14 : c.x} y={c.y - ((ls.length - 1) * LINE_H) / 2} dominantBaseline="central" textAnchor={d.code[i] ? "start" : "middle"} className={d.code[i] ? "wg-mono" : undefined}>
              {sub ? (
                <>
                  {sub[1]}
                  <tspan dy="4" fontSize="10.5">{sub[2]}</tspan>
                </>
              ) : (
                ls.map((t, k) => (
                  <tspan key={k} x={d.code[i] ? x + 14 : c.x} dy={k ? LINE_H : 0}>{t || " "}</tspan>
                ))
              )}
            </text>
          </g>
        );
      })}
      {/* Labels last, with a rim in the surface's colour where a line passes close by. */}
      {l.edges.map((e, i) => e.label && (
        <text key={i} x={e.label.x} y={e.label.y} dominantBaseline="central" textAnchor="middle" className="wg-edge-label" data-on={taken?.has(i)}>{d.labels[i]}</text>
      ))}
    </svg>
  );
}

function SequenceDrawing({ s, width, appear }: { s: Sequence; width: number; appear: boolean }) {
  const { l, sizes } = useMemo(() => {
    const sizes = s.sides.map((n): Size => ({ w: Math.max(64, textWidth(n, FONT) + 28), h: 36 }));
    return { sizes, l: layoutSequence(sizes, s.messages, Math.min(width, 640), (t) => textWidth(t, LABEL) + 2, (t, max) => wrap(t, max, LABEL)) };
  }, [s, width]);
  return (
    <svg width={l.w} height={l.h} viewBox={`0 0 ${l.w} ${l.h}`} role="img" aria-label={describeSequence(s)} className={cn("wg-drawing", appear && "wg-in")} data-kind="sequence">
      {l.sides.map((c, i) => (
        <g key={i} className="wg-node">
          <path d={`M${c.x},${c.y + sizes[i]!.h / 2}V${l.bottom}`} className="wg-life" />
          <rect x={c.x - sizes[i]!.w / 2} y={c.y - sizes[i]!.h / 2} width={sizes[i]!.w} height={sizes[i]!.h} rx={8} />
          <text x={c.x} y={c.y} dominantBaseline="central" textAnchor="middle">{s.sides[i]}</text>
        </g>
      ))}
      {l.messages.map((m, i) => {
        const angle = m.self ? Math.PI : m.to.x > m.from.x ? 0 : Math.PI;
        const end = m.to.x - Math.cos(angle) * (ARROW - 2);
        const d = m.self ? `M${m.from.x},${m.from.y}h20q8,0 8,8v4q0,8 -8,8H${end}` : `M${m.from.x},${m.from.y}H${end}`;
        return (
          <g key={i} className="wg-edge">
            <path d={d} strokeDasharray={s.messages[i]!.dashed ? "5 4" : undefined} />
            <path d={HEAD} transform={head({ ...m.to, angle })} className="wg-head" />
            {m.lines.map((t, k) => (
              <text key={k} x={m.text.x} y={m.text.y + k * 18} dominantBaseline="central" textAnchor={m.align} className="wg-edge-label">{t}</text>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

/** A string to try: step by step, or at once. Our own code follows the arrows. */
function Runner({ graph, first, id, onStep }: { graph: Graph; first: string; id: string; onStep: (s: { trace: Trace; step: number } | null) => void }) {
  const { state } = useHost();
  const field = useId();
  const saved = state.get(id);
  const text = typeof saved === "string" ? saved : first;
  const trace = useMemo(() => run(graph, text), [graph, text]);
  const [step, setStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const last = trace.symbols.length;
  useEffect(() => onStep(step === null ? null : { trace, step }), [step, trace, onStep]);
  useEffect(() => {
    if (!playing) return;
    if (step !== null && step >= last) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setStep((s) => (s === null ? 0 : s + 1)), step === null ? 0 : 520);
    return () => clearTimeout(t);
  }, [playing, step, last]);
  const names = (s: Set<number>) => [...s].sort((a, b) => a - b).map((i) => graph.nodes[i]!.label).join(", ");
  const done = step !== null && step >= last;
  return (
    <div className={cn("wg-run", useAppear())}>
      <div className="wg-run-bar">
        <label htmlFor={field} className="wg-label">Input</label>
        <div className="wg-input wg-tape">
          <input
            id={field}
            value={text}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            maxLength={60}
            placeholder="ε"
            onChange={(e) => {
              state.set(id, e.target.value === first ? undefined : e.target.value);
              setStep(null);
              setPlaying(false);
            }}
          />
        </div>
        <button type="button" className="wg-tool" disabled={done || playing} onClick={() => setStep((s) => (s === null ? 0 : Math.min(last, s + 1)))}>
          <StepForwardIcon className="size-4" aria-hidden />Step
        </button>
        <button type="button" className="wg-tool" disabled={playing} onClick={() => {
          if (done) setStep(null);
          setPlaying(true);
        }}>
          <PlayIcon className="size-4" aria-hidden />Run
        </button>
        <button type="button" className="wg-tool" disabled={step === null} onClick={() => {
          setStep(null);
          setPlaying(false);
        }}>
          <RotateCcwIcon className="size-4" aria-hidden />Reset
        </button>
      </div>
      <p className="wg-run-state" aria-live="polite">
        {step === null ? (
          <span className="text-muted-foreground">Step through it, or run it to the end.</span>
        ) : (
          <>
            {last > 0 && (
              <span className="wg-symbols" aria-label={`${step} of ${last} read`}>
                {trace.symbols.map((s, i) => <span key={i} data-read={i < step} data-now={i === step - 1}>{s}</span>)}
              </span>
            )}
            {trace.active[step]!.size ? <span>In {names(trace.active[step]!)}</span> : <span>No state left</span>}
            {done && <strong className={trace.accepted ? "wg-good" : "wg-bad"}>{trace.accepted ? "Accepted" : "Rejected"}</strong>}
          </>
        )}
      </p>
    </div>
  );
}
