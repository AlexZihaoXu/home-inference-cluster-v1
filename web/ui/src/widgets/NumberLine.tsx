// A number line (INF-5): one set of numbers per row, open and closed ends, arrows where it goes on.

import { cn } from "@/lib/utils";
import { useMemo } from "react";
import { Run } from "./expr";
import { useAppear, useWidth } from "./host";
import { textWidth } from "./measure";
import { multiples, short, stepFor, tickText } from "./numeric";
import { inkOf } from "./PlotView";
import { prettyText, readRange, readStrips, spanText } from "./plot";
import type { ElItem } from "./resolve";

const ROW = 30;
export function NumberLine({ it, framed }: { it: ElItem; framed: boolean }) {
  const { el, p, scope } = it;
  const appear = useAppear();
  const [ref, width] = useWidth<HTMLDivElement>();
  const { strips, errors } = useMemo(() => readStrips(el.source, scope, new Run(1_000_000), el.done), [el, scope]);
  if (!strips.length && el.done && !errors.length) return null;
  const range = readRange(p.x as never, scope, new Run());
  const ends = strips.flatMap((s) => s.spans.flatMap((x) => [x.from, x.to])).filter(Number.isFinite);
  const [a, b] = ends.length ? [Math.min(...ends), Math.max(...ends)] : [-5, 5];
  const pad = Math.max(2, (b - a) * 0.3);
  const lo = p.min ?? range?.[0] ?? Math.floor(a - pad);
  const hi = Math.max(lo + 1e-6, p.max ?? range?.[1] ?? Math.ceil(b + pad));
  const M = 16;
  const X = (v: number) => M + ((v - lo) / (hi - lo)) * (width - 2 * M);
  const s = stepFor(hi - lo, Math.max(2, (width - 2 * M) / 46));
  const words = (r: (typeof strips)[number]) => `${r.label ? `${r.label}: ` : ""}${prettyText(r.src)}`;
  const top = strips.length * ROW * 1.35;
  const axis = top + 8;
  const color = (i: number) => (strips.length === 1 ? "var(--wg-fill)" : inkOf(i));
  return (
    <figure className={cn("wg-plot", framed && "wg-framed", appear)}>
      {p.title && <h5 className="wg-title">{p.title}</h5>}
      <div ref={ref}>
        {width > 0 && (
          <svg width={width} height={axis + 32} role="img" aria-label={`Number line from ${short(lo)} to ${short(hi)}: ${strips.map((r) => `${words(r)}, that is ${r.spans.map(spanText).join(" and ")}`).join("; ")}`} className="block wg-numbers">
            <path d={`M${M - 10},${axis}H${width - M + 10}M${M - 4},${axis - 5}L${M - 10},${axis}L${M - 4},${axis + 5}M${width - M + 4},${axis - 5}L${width - M + 10},${axis}L${width - M + 4},${axis + 5}`} className="wg-axisline" fill="none" />
            {multiples(lo, hi, s.step).map((v) => (
              <g key={v}>
                <path d={`M${X(v)},${axis - 5}V${axis + 5}`} className="wg-axisline" />
                {X(v) - textWidth(tickText(v, s), 12) / 2 >= 0 && X(v) + textWidth(tickText(v, s), 12) / 2 <= width && <text x={X(v)} y={axis + 21} textAnchor="middle">{tickText(v, s)}</text>}
              </g>
            ))}
            {strips.map((r, i) => {
              const y = (i + 1) * ROW * 1.35 - 8;
              const mid = r.spans.map((x) => (X(Math.max(lo, x.from)) + X(Math.min(hi, x.to))) / 2)[0] ?? width / 2;
              const w = textWidth(words(r), 13);
              return (
                <g key={i} stroke={color(i)}>
                  {/* Down to the numbers, so an end can be read off. */}
                  {r.spans.flatMap((x) => [x.from, x.to]).filter((v, k, all) => Number.isFinite(v) && v >= lo && v <= hi && all.indexOf(v) === k).map((v) => <path key={v} d={`M${X(v)},${y + 7}V${axis - 1}`} className="wg-drop" />)}
                  {r.spans.map((x, k) => {
                    const [l, m] = [X(Math.max(lo, x.from)), X(Math.min(hi, x.to))];
                    const [more, less] = [x.to > hi, x.from < lo];
                    return (
                      <g key={k} strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round" fill="none">
                        {m > l && <path d={`M${less ? l - 8 : l},${y}H${more ? m + 8 : m}`} />}
                        {more && <path d={`M${m + 2},${y - 6}L${m + 8},${y}L${m + 2},${y + 6}`} strokeWidth={2.5} />}
                        {less && <path d={`M${l - 2},${y - 6}L${l - 8},${y}L${l - 2},${y + 6}`} strokeWidth={2.5} />}
                      </g>
                    );
                  })}
                  {r.spans.flatMap((x) => (x.from === x.to ? [{ v: x.from, on: true }] : [{ v: x.from, on: x.fromIn }, { v: x.to, on: x.toIn }])).filter((e) => Number.isFinite(e.v) && e.v >= lo && e.v <= hi).map((e, k) => (
                    <circle key={k} cx={X(e.v)} cy={y} r={5.5} fill={e.on ? color(i) : "var(--wg-surface)"} strokeWidth={2.25} />
                  ))}
                  <text x={Math.min(width - w / 2 - 1, Math.max(w / 2 + 1, mid))} y={y - 13} textAnchor="middle" className="wg-note-text">{words(r)}</text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
      {errors.length > 0 && <p className="wg-sub">Not drawn: {errors.slice(0, 4).map((e, i) => <span key={i}>{i > 0 && ", "}<code title={e.why}>{e.src.slice(0, 60)}</code></span>)}</p>}
    </figure>
  );
}
