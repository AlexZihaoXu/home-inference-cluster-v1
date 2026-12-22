// Tokens over time: a column for each hour, day, week or month, stacked by category. Pointer, tap or arrow keys show a
// column's numbers; screen readers get a table.

import type { UsageReport } from "@/lib/api";
import { ticks } from "@/widgets/Charts";
import { useWidth } from "@/widgets/host";
import { textWidth } from "@/widgets/measure";
import { useEffect, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { colourOf, nameOf, stacked } from "./categories";
import { exact, short } from "./format";
import { spanLabels } from "./period";

const TOP = 8;
const AXIS = 24;
const MAX_COLUMN = 24;
const GAP = 2;
/** Thinner parts than this would only be a blur. */
const THINNEST = 0.75;

export function TimeChart({ report, height = 200 }: { report: UsageReport; height?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const { series, unit, tz } = report;
  const categories = useMemo(() => stacked(report.categories), [report.categories]);
  const labels = useMemo(() => series.map((s) => spanLabels(s, unit, tz)), [series, unit, tz]);
  const sums = useMemo(() => series.map((s) => Object.values(s.tokens).reduce((a, b) => a + b, 0)), [series]);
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
  const lines = most > 0 ? ticks(0, most, height < 180 ? 3 : 4).filter(Number.isInteger) : [0];
  const top = lines.at(-1) || 1;
  const left = Math.ceil(Math.max(...lines.map((v) => textWidth(short(v), 12)))) + 10;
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
      <div ref={ref} className="use-chart" style={{ height }} role="group" aria-label="Tokens over time; the arrow keys go through it" tabIndex={0} onKeyDown={onKey} onBlur={() => setAt(null)}>
        {width > 0 && (
          <svg width={width} height={height} aria-hidden onPointerMove={point} onPointerDown={point} onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)}>
            {lines.map((v) => (
              <g key={v}>
                <line x1={left} x2={width} y1={y(v)} y2={y(v)} className={v === 0 ? "use-base" : "use-grid"} shapeRendering="crispEdges" />
                {most > 0 && <text x={left - 10} y={y(v) + 4} textAnchor="end">{short(v)}</text>}
              </g>
            ))}
            {labels.map((l, i) => i % every === first && <text key={i} x={anchor(i)} y={height - 5} textAnchor="middle">{l.axis}</text>)}
            {at !== null && <rect x={left + band * at} y={TOP} width={band} height={bottom - TOP} className="use-hover" />}
            {series.map((s, i) => {
              let sum = 0;
              const parts = categories.filter((c) => s.tokens[c.id]);
              return parts.map((c, k) => {
                const low = y(sum);
                const high = y((sum += s.tokens[c.id]!));
                // Between two parts the page shows through, less for a thin one; the thinnest are only in the numbers.
                const from = k > 0 ? low - Math.min(GAP, (low - high) / 2) : low;
                if (from - high < THINNEST) return null;
                return <path key={c.id} d={shape(middle(i) - column / 2, high, column, from - high, k === parts.length - 1 || high - y(sum + s.tokens[parts[k + 1]!.id]!) < 2 * THINNEST)} fill={colourOf(c)} />;
              });
            })}
            {most === 0 && <text className="use-empty" x={width / 2} y={(TOP + bottom) / 2 + 5} textAnchor="middle">Nothing used in this period</text>}
          </svg>
        )}
        {at !== null && series[at] && (
          <div className="use-tip" style={{ left: middle(at), translate: middle(at) > width / 2 ? `calc(-100% - ${band / 2 + 8}px) 0` : `${band / 2 + 8}px 0` }}>
            <div className="text-muted-foreground">{labels[at]!.full}</div>
            <ul>
              <li>
                {exact(sums[at]!)} {sums[at] === 1 ? "token" : "tokens"}
              </li>
              {sums[at]! > 0 && categories.length > 1 && categories.filter((c) => series[at]!.tokens[c.id]).reverse().map((c) => (
                <li key={c.id}>
                  <i className="use-mark" style={{ background: colourOf(c) }} />
                  <span className="max-w-[140px] truncate text-muted-foreground">{nameOf(c)}</span>
                  <b>{exact(series[at]!.tokens[c.id]!)}</b>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <table className="sr-only">
        <caption>Tokens over time</caption>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">All</th>
            {categories.map((c) => <th key={c.id} scope="col">{nameOf(c)}</th>)}
          </tr>
        </thead>
        <tbody>
          {series.map((s, i) => (
            <tr key={s.start}>
              <th scope="row">{labels[i]!.full}</th>
              <td>{exact(sums[i]!)}</td>
              {categories.map((c) => <td key={c.id}>{exact(s.tokens[c.id] ?? 0)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** A part of a column: square at the bottom, the topmost one with round corners. */
function shape(x: number, y: number, w: number, h: number, round: boolean): string {
  const r = round ? Math.min(4, w / 2, h) : 0;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
