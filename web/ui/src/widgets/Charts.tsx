// Bars, parts, progress and charts (INF-5), as our own HTML and SVG. Text is always in the text colours;
// a coloured mark beside it says which series it belongs to. Every value can be read without the colours:
// labels, a legend with numbers, and a table for screen readers.

import { cn } from "@/lib/utils";
import { useState, type PointerEvent } from "react";
import type { Bar, Part, Series, Tone } from "./catalog";
import { useAppear, useWidth } from "./host";
import { short } from "./numeric";
import { binsOf, withUnit, type Props } from "./resolve";

/** Series colours in a fixed order (checked for colour-blind readers on our surfaces, light and dark). */
const series = (i: number) => `var(--wg-s${(i % 6) + 1})`;
const TONE_FILL: Record<Tone, string> = { good: "var(--wg-good-fill)", bad: "var(--wg-bad-fill)", warn: "var(--wg-warn-fill)", info: "var(--wg-s1)", muted: "var(--wg-quiet)" };

const rangeText = (b: Bar, unit?: string) => {
  if (b.text) return b.text;
  if (b.low === b.value) return withUnit(b.value, unit);
  const [lo, hi] = [withUnit(b.low, unit), withUnit(b.value, unit)];
  // "100–130 km", "$100–$130"
  const tail = /\s\S+$/.exec(hi)?.[0];
  return `${tail && lo.endsWith(tail) ? lo.slice(0, -tail.length) : lo}–${hi}`;
};

/** Horizontal bars to compare a few things: name left, value right, the bar below. */
export function Bars({ title, data, unit, max }: { title?: string; data: Bar[]; unit?: string; max?: number }) {
  const appear = useAppear();
  const top = Math.max(max ?? 0, ...data.map((b) => b.value)) || 1;
  // One or more with a meaning: the others step back.
  const toned = data.some((b) => b.tone);
  return (
    <div className={cn("wg-bars", appear)}>
      {title && <h5 className="wg-title wg-group">{title}</h5>}
      <ul>
        {data.map((b, i) => {
          const fill = b.tone ? TONE_FILL[b.tone] : toned ? "var(--wg-quiet)" : "var(--wg-fill)";
          const pct = (n: number) => `${Math.max(0, Math.min(100, (n / top) * 100))}%`;
          return (
            <li key={i}>
              <div className="flex items-baseline justify-between gap-4">
                <span className="wg-name min-w-0">{b.label}</span>
                <span className="wg-value">{rangeText(b, unit)}</span>
              </div>
              <div className="wg-bar" aria-hidden>
                {/* A range: solid up to its low end, lighter from there to the high end. */}
                <span style={{ width: pct(b.value), background: fill, opacity: b.low < b.value ? 0.45 : 1 }} />
                {b.low < b.value && <span style={{ width: pct(b.low), background: fill }} />}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One bar in parts, with a legend that has the values. */
export function Split({ title, parts, unit }: { title?: string; parts: Part[]; unit?: string }) {
  const appear = useAppear();
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  const color = (p: Part, i: number) => (p.tone ? TONE_FILL[p.tone] : series(i));
  return (
    <div className={cn("wg-split", appear)}>
      {title && <h5 className="wg-title wg-group">{title}</h5>}
      <div className="wg-parts" aria-hidden>
        {parts.map((p, i) => p.value > 0 && <span key={i} style={{ flexGrow: p.value / total, background: color(p, i) }} />)}
      </div>
      <ul className="wg-legend" data-pair={parts.length === 2}>
        {parts.map((p, i) => (
          <li key={i}>
            <span className="wg-label"><i style={{ background: color(p, i) }} aria-hidden />{p.label}</span>
            <span className="wg-value">{withUnit(p.value, unit)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Progress({ p }: { p: Props }) {
  const appear = useAppear();
  const max = p.max && p.max > 0 ? p.max : 100;
  const unit = p.unit ?? (p.max === undefined ? "%" : undefined);
  const value = Math.max(0, p.value as number);
  const pct = (n: number) => Math.min(100, Math.max(0, (n / max) * 100));
  const up = p.target !== undefined && p.target > value;
  return (
    <div className={cn("wg-progress", appear)}>
      {(p.label || p.note) && (
        <div className="flex items-baseline justify-between gap-4">
          <span className="wg-name min-w-0">{p.label}</span>
          {p.target === undefined ? <span className="wg-value">{withUnit(value, unit)}{p.max !== undefined && ` of ${withUnit(max, unit)}`}</span> : p.note && <span className={cn("wg-value", up && "wg-good")}>{p.note}</span>}
        </div>
      )}
      <div className="wg-meter" role="meter" aria-label={p.label ?? "Progress"} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.min(value, max)}>
        <span style={{ width: `${pct(value)}%`, background: p.target !== undefined ? "var(--wg-quiet)" : p.tone ? TONE_FILL[p.tone] : "var(--wg-fill)" }} />
        {up && <span className="wg-toward" style={{ width: `calc(${pct(p.target!) - pct(value)}% - ${value > 0 ? 2 : 0}px)`, marginLeft: value > 0 ? 2 : 0 }} />}
      </div>
      {p.target !== undefined ? (
        <div className="wg-ends">
          <span>Current: {withUnit(value, unit)}</span>
          <span>Target: {withUnit(p.target, unit)}</span>
        </div>
      ) : (
        p.note && <div className="wg-sub">{p.note}</div>
      )}
    </div>
  );
}

// ---- line, bar and pie charts ----

/** Round numbers for an axis from min to max, about `n` of them. */
export function ticks(min: number, max: number, n = 4): number[] {
  if (!(max > min)) return [min];
  const raw = (max - min) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999) ?? 10 * p;
  const out: number[] = [];
  for (let v = Math.floor(min / step + 1e-9) * step; ; v += step) {
    out.push(Number(v.toPrecision(12)));
    if (v >= max - step * 1e-6 || out.length > 12) break;
  }
  return out;
}

/** Axis numbers: 12,000 as "12K" once an axis gets there. */
function axisText(v: number, top: number, unit?: string): string {
  const a = Math.abs(top);
  const [d, s] = a >= 1e9 ? [1e9, "B"] : a >= 1e6 ? [1e6, "M"] : a >= 1e4 ? [1e3, "K"] : [1, ""];
  const n = withUnit(Number((v / d).toPrecision(6)), unit && /^[$€£¥₹%]$/.test(unit) ? unit : undefined);
  return v === 0 ? n : s && n.endsWith("%") ? n : n + s;
}

const H = 200;
/** Room at the ends of a line chart, for the first and last label. */
const INSET = 10;

export function Chart({ p }: { p: Props }) {
  const appear = useAppear();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  // A histogram: the values counted in ranges, bars that touch, numbers at the ranges' ends.
  const bins = p.type === "histogram" ? binsOf(p.series!.flatMap((s) => s.values), p.bins) : null;
  const all = bins ? [{ name: "Count", values: bins.map((b) => b.n) }] : p.series!;
  const type = bins ? "bar" : p.type ?? "line";
  const labels = bins ? bins.map((b) => `${short(b.from)}–${short(b.to)}`) : (p.labels ?? []).map((o) => o.label);
  const unit = bins ? undefined : p.unit;
  if (type === "pie") return <Pie p={p} />;

  const n = Math.max(...all.map((s) => s.values.length));
  const name = (i: number) => labels[i] ?? String(i + 1);
  const values = all.flatMap((s) => s.values).filter(Number.isFinite);
  const hi = Math.max(0, ...values);
  const lo = Math.min(0, ...values);
  // A line far from zero (temperatures, prices) uses its own range; bars always start at zero.
  const near = type === "line" && Math.min(...values) > 0 && Math.min(...values) > (hi - Math.min(...values)) * 1.5;
  const yt = ticks(near ? Math.min(...values) : lo, hi === lo ? lo + 1 : hi);
  const [y0, y1] = [yt[0]!, yt[yt.length - 1]!];
  const yText = yt.map((v) => axisText(v, y1, unit));
  const left = Math.max(...yText.map((t) => t.length)) * 7.2 + 10;
  const plot = Math.max(40, width - left - (bins ? 14 : 6));
  const top = 8;
  const bottom = H - 26;
  const y = (v: number) => bottom - ((v - y0) / (y1 - y0 || 1)) * (bottom - top);
  const band = plot / Math.max(1, n);
  const x = (i: number) => left + (type === "bar" ? band * (i + 0.5) : n > 1 ? 4 + ((plot - 8) * i) / (n - 1) : plot / 2);
  const color = (i: number) => (all.length === 1 ? "var(--wg-fill)" : series(i));

  // As many x labels as fit, always with the first and the last.
  const widest = Math.max(...Array.from({ length: n }, (_, i) => name(i).length)) * 6.8 + 20;
  const every = Math.max(1, Math.ceil((n * widest) / plot));
  const shown = (i: number) => i % every === 0 && (i === 0 || i === n - 1 || n - 1 - i >= every * 0.6 || (n - 1) % every === 0);

  const barW = bins ? band - 2 : Math.min(24, (band * 0.72 - 2 * (all.length - 1)) / all.length);
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const i = type === "bar" ? Math.floor((px - left) / band) : Math.round(((px - left - INSET) / Math.max(1, plot - 2 * INSET)) * (n - 1));
    setAt(px < left - 12 ? null : Math.min(n - 1, Math.max(0, i)));
  };
  const line = (s: Series) => {
    let d = "";
    let pen = false;
    s.values.forEach((v, i) => {
      if (!Number.isFinite(v)) pen = false;
      else {
        d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
        pen = true;
      }
    });
    return d;
  };
  const bar = (v: number, cx: number, w: number) => {
    const a = y(Math.max(v, 0));
    const b = y(Math.min(v, 0));
    const r = Math.min(4, w / 2, b - a);
    const l = cx - w / 2;
    // Rounded at the value's end, square at zero.
    return v >= 0
      ? `M${l},${b}V${a + r}Q${l},${a} ${l + r},${a}H${l + w - r}Q${l + w},${a} ${l + w},${a + r}V${b}Z`
      : `M${l},${a}V${b - r}Q${l},${b} ${l + r},${b}H${l + w - r}Q${l + w},${b} ${l + w},${b - r}V${a}Z`;
  };

  return (
    <figure className={cn("wg-chart", appear)}>
      {p.title && <h5 className="wg-title wg-group">{p.title}</h5>}
      {all.length > 1 && (
        <ul className="wg-keys" aria-hidden>
          {all.map((s, i) => <li key={i}><i style={{ background: color(i) }} />{s.name}</li>)}
        </ul>
      )}
      <div ref={ref} className="relative">
        {width > 0 && (
          <svg width={width} height={H} aria-hidden onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} className="block touch-pan-y">
            {yt.map((v, i) => (
              <g key={v}>
                <line x1={left} x2={left + plot} y1={y(v)} y2={y(v)} className={v === 0 || (i === 0 && near) ? "wg-axis" : "wg-gridline"} />
                <text x={left - 8} y={y(v) + 4} textAnchor="end">{yText[i]}</text>
              </g>
            ))}
            {bins ? [...bins.map((b) => b.from), bins.at(-1)!.to].map((v, i, ends) => (i % Math.max(1, Math.ceil((ends.length * 44) / plot)) === 0) && (
              <text key={i} x={left + band * i} y={H - 6} textAnchor="middle">{short(v)}</text>
            )) : Array.from({ length: n }, (_, i) => shown(i) && (
              <text key={i} x={x(i)} y={H - 6} textAnchor="middle">{name(i)}</text>
            ))}
            {type === "bar" ? (
              <>
                {at !== null && <rect x={left + band * at} y={top} width={band} height={bottom - top} className="wg-hover" />}
                {all.map((s, k) => s.values.map((v, i) => Number.isFinite(v) && v !== 0 && (
                  <path key={`${k}-${i}`} d={bar(v, x(i) + (k - (all.length - 1) / 2) * (barW + 2), Math.max(2, barW))} fill={color(k)} />
                )))}
              </>
            ) : (
              <>
                {at !== null && <line x1={x(at)} x2={x(at)} y1={top} y2={bottom} className="wg-axis" />}
                {all.length === 1 && !near && <path d={`${line(all[0]!)}L${x(all[0]!.values.length - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill={color(0)} opacity={0.1} />}
                {all.map((s, k) => <path key={k} d={line(s)} fill="none" stroke={color(k)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
                {at !== null && all.map((s, k) => Number.isFinite(s.values[at]) && <circle key={k} cx={x(at)} cy={y(s.values[at]!)} r={4.5} fill={color(k)} className="wg-dot" />)}
              </>
            )}
          </svg>
        )}
        {at !== null && (
          <div className="wg-tip" style={{ left: x(at), translate: x(at) > width / 2 ? "calc(-100% - 12px) 0" : "12px 0" }}>
            <div className="wg-sub">{name(at)}</div>
            {all.map((s, k) => Number.isFinite(s.values[at]) && (
              <div key={k} className="flex items-center gap-2">
                {all.length > 1 && <i style={{ background: color(k) }} />}
                {s.name && all.length > 1 && <span className="text-muted-foreground">{s.name}</span>}
                <span className="wg-value ml-auto">{withUnit(s.values[at]!, unit)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <Data caption={p.title} head={["", ...all.map((s) => s.name || "Value")]} rows={Array.from({ length: n }, (_, i) => [name(i), ...all.map((s) => (Number.isFinite(s.values[i]) ? withUnit(s.values[i]!, unit) : ""))])} />
    </figure>
  );
}

/** For screen readers. In a box, as a table itself is never narrower than its words: it would make the page wider than the screen. */
function Data({ caption, head, rows }: { caption?: string; head: string[]; rows: string[][] }) {
  return (
    <div className="sr-only"><table>
      <caption>{caption ?? "Chart data"}</caption>
      <thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
      <tbody>{rows.slice(0, 100).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

function Pie({ p }: { p: Props }) {
  const appear = useAppear();
  // One series with a name per slice, or a series per slice.
  const all = p.series!;
  const labels = p.labels ?? [];
  const parts = (all.length > 1 ? all.map((s) => ({ label: s.name, value: s.values[0] ?? 0 })) : all[0]!.values.map((v, i) => ({ label: labels[i]?.label ?? "", value: v }))).filter((x) => x.value > 0).slice(0, 6);
  const total = parts.reduce((s, x) => s + x.value, 0) || 1;
  const R = 62;
  const C = 2 * Math.PI * R;
  let from = 0;
  return (
    <figure className={cn("wg-chart", appear)}>
      {p.title && <h5 className="wg-title wg-group">{p.title}</h5>}
      <div className="wg-pie">
        <svg width="156" height="156" viewBox="0 0 156 156" aria-hidden className="shrink-0 -rotate-90">
          {parts.map((x, i) => {
            const len = (x.value / total) * C;
            const gap = parts.length > 1 ? 2 : 0;
            const el = <circle key={i} cx="78" cy="78" r={R} fill="none" stroke={series(i)} strokeWidth="26" strokeDasharray={`${Math.max(0.5, len - gap)} ${C}`} strokeDashoffset={-from} />;
            from += len;
            return el;
          })}
        </svg>
        <ul className="wg-legend">
          {parts.map((x, i) => (
            <li key={i}>
              <span className="wg-label"><i style={{ background: series(i) }} aria-hidden />{x.label}</span>
              <span className="wg-value">{withUnit(x.value, p.unit)}{p.unit !== "%" && <span className="wg-sub"> · {Math.round((x.value / total) * 100)}%</span>}</span>
            </li>
          ))}
        </ul>
      </div>
    </figure>
  );
}
