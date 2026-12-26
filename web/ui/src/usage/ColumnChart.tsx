// Something over time: a column for each hour, day, week or month, stacked by its parts. Pointer, tap or arrow keys show a
// column's numbers; screen readers get a table. What it's about comes from outside (TimeChart.tsx, Electricity.tsx).

import type { UsageReport } from "@/lib/api";
import { ticks } from "@/widgets/Charts";
import { useWidth } from "@/widgets/host";
import { textWidth } from "@/widgets/measure";
import { useEffect, useMemo, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { spanLabels } from "./period";

const TOP = 8;
const AXIS = 24;
const MAX_COLUMN = 24;
const GAP = 2;
/** Thinner parts than this would only be a blur. */
const THINNEST = 0.75;

export interface Part { id: string; name: string; colour: string }
/** Where things are, for what is drawn over the columns. */
export interface Place { middle: (i: number) => number; top: number; bottom: number; width: number; at: number | null }

export function ColumnChart({ title, series, unit, tz, parts, valueOf, height = 200, whole = false, axis, exact, sum, empty, over, tip, extra }: {
  title: string;
  series: ReadonlyArray<{ start: number; end: number }>;
  unit: UsageReport["unit"];
  tz: string;
  /** From the bottom of a column to its top. */
  parts: readonly Part[];
  valueOf: (i: number, part: string) => number;
  height?: number;
  /** Only whole numbers on the axis. */
  whole?: boolean;
  /** A number on the axis, whose numbers are all given: they look alike. */
  axis: (v: number, all: readonly number[]) => string;
  /** A part's number. */
  exact: (v: number) => string;
  /** A whole column's, with its unit. */
  sum: (v: number, i: number) => string;
  /** What it says when there's nothing. */
  empty: string;
  over?: (p: Place) => ReactNode;
  /** More about a column, under its numbers. */
  tip?: (i: number) => ReactNode;
  /** One more column of the table for screen readers. */
  extra?: { name: string; of: (i: number) => string } | null;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const labels = useMemo(() => series.map((s) => spanLabels(s, unit, tz)), [series, unit, tz]);
  const sums = series.map((_, i) => parts.reduce((a, p) => a + valueOf(i, p.id), 0));
  useEffect(() => setAt(null), [series]);
  // A tap elsewhere takes the numbers away.
  useEffect(() => {
    if (at === null) return;
    const on = (e: globalThis.PointerEvent) => !ref.current?.contains(e.target as Node) && setAt(null);
    document.addEventListener("pointerdown", on);
    return () => document.removeEventListener("pointerdown", on);
  }, [at === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const n = series.length;
  const most = Math.max(...sums);
  const lines = most > 0 ? ticks(0, most, height < 180 ? 3 : 4).filter((v) => !whole || Number.isInteger(v)) : [0];
  const top = lines.at(-1) || 1;
  const left = Math.ceil(Math.max(...lines.map((v) => textWidth(axis(v, lines), 12)))) + 10;
  const plot = Math.max(40, width - left);
  const bottom = height - AXIS;
  const y = (v: number) => bottom - (v / top) * (bottom - TOP);
  const band = plot / n;
  const column = Math.max(2, Math.min(MAX_COLUMN, band * 0.7));
  const middle = (i: number) => left + band * (i + 0.5);

  // As many names as fit, evenly spaced; none is cut off at the ends.
  const widest = Math.max(...labels.map((l) => textWidth(l.axis, 12))) + 18;
  const every = [1, 2, 3, 4, 6, 7, 12, 14, 24].find((k) => k * band >= widest) ?? Math.ceil(widest / band);
  // From midnight; else so that the last one is there, or the January with its year.
  const january = unit === "month" ? labels.findIndex((l) => l.axis.includes(" ")) : -1;
  const first = unit === "hour" ? 0 : (january >= 0 ? january : n - 1) % every;
  const anchor = (i: number) => {
    const half = textWidth(labels[i]!.axis, 12) / 2;
    return Math.min(width - half, Math.max(half, middle(i)));
  };

  const point = (e: PointerEvent<SVGSVGElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setAt(most === 0 || x < left ? null : Math.min(n - 1, Math.max(0, Math.floor((x - left) / band))));
  };
  const onKey = (e: KeyboardEvent) => {
    const to = e.key === "ArrowRight" ? (at ?? -1) + 1 : e.key === "ArrowLeft" ? (at ?? n) - 1 : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (e.key === "Escape" && at !== null) {
      e.preventDefault();
      setAt(null);
    }
    if (to === null || most === 0) return;
    e.preventDefault();
    setAt(Math.min(n - 1, Math.max(0, to)));
  };

  return (
    <figure>
      <div ref={ref} className="use-chart" style={{ height }} role="group" aria-label={`${title}; the arrow keys go through it`} tabIndex={0} onKeyDown={onKey} onBlur={() => setAt(null)}>
        {width > 0 && (
          <svg width={width} height={height} aria-hidden onPointerMove={point} onPointerDown={point} onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)}>
            {lines.map((v) => (
              <g key={v}>
                <line x1={left} x2={width} y1={y(v)} y2={y(v)} className={v === 0 ? "use-base" : "use-grid"} shapeRendering="crispEdges" />
                {most > 0 && <text x={left - 10} y={y(v) + 4} textAnchor="end">{axis(v, lines)}</text>}
              </g>
            ))}
            {labels.map((l, i) => i % every === first && <text key={i} x={anchor(i)} y={height - 5} textAnchor="middle">{l.axis}</text>)}
            {at !== null && <rect x={left + band * at} y={TOP} width={band} height={bottom - TOP} className="use-hover" />}
            {series.map((_, i) => {
              let [sum, low] = [0, bottom];
              const drawn: Array<{ p: Part; high: number; from: number }> = [];
              for (const p of parts) {
                const high = y((sum += valueOf(i, p.id)));
                // Between two parts the page shows through, less for a thin one; the thinnest are only in the numbers, and
                // the next one begins where they would.
                const from = drawn.length ? low - Math.min(GAP, (low - high) / 2) : low;
                if (from - high < THINNEST) continue;
                drawn.push({ p, high, from });
                low = high;
              }
              return drawn.map(({ p, high, from }, k) => <path key={p.id} d={shape(middle(i) - column / 2, high, column, from - high, k === drawn.length - 1)} fill={p.colour} />);
            })}
            {over?.({ middle, top: TOP, bottom, width, at })}
            {most === 0 && <text className="use-empty" x={width / 2} y={(TOP + bottom) / 2 + 5} textAnchor="middle">{empty}</text>}
          </svg>
        )}
        {at !== null && series[at] && (
          <div className="use-tip" style={{ left: middle(at), translate: middle(at) > width / 2 ? `max(-100% - ${band / 2 + 8}px, ${-middle(at)}px) 0` : `min(${band / 2 + 8}px, ${width - middle(at)}px - 100%) 0` }}>
            <div className="text-muted-foreground">{labels[at]!.full}</div>
            <ul>
              <li>{sum(sums[at]!, at)}</li>
              {sums[at]! > 0 && parts.length > 1 && parts.filter((p) => valueOf(at, p.id)).reverse().map((p) => (
                <li key={p.id}>
                  <i className="use-mark" style={{ background: p.colour }} />
                  <span className="max-w-[140px] truncate text-muted-foreground">{p.name}</span>
                  <b>{exact(valueOf(at, p.id))}</b>
                </li>
              ))}
            </ul>
            {tip?.(at)}
          </div>
        )}
      </div>
      <div className="sr-only"><table>
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">All</th>
            {parts.map((p) => <th key={p.id} scope="col">{p.name}</th>)}
            {extra && <th scope="col">{extra.name}</th>}
          </tr>
        </thead>
        <tbody>
          {series.map((s, i) => (
            <tr key={s.start}>
              <th scope="row">{labels[i]!.full}</th>
              <td>{sum(sums[i]!, i)}</td>
              {parts.map((p) => <td key={p.id}>{exact(valueOf(i, p.id))}</td>)}
              {extra && <td>{extra.of(i)}</td>}
            </tr>
          ))}
        </tbody>
      </table></div>
    </figure>
  );
}

/** A part of a column: square at the bottom, the topmost one with round corners. */
function shape(x: number, y: number, w: number, h: number, round: boolean): string {
  const r = round ? Math.min(4, w / 2, h) : 0;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
