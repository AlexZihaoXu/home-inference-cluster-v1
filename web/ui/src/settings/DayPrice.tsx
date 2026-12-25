// What a kWh costs over a day, with everything in the price: steps that follow while the prices are being edited.

import { useWidth } from "@/widgets/host";
import { ticks } from "@/widgets/Charts";
import { textWidth } from "@/widgets/measure";
import { useState, type PointerEvent } from "react";
import { centsText, clock, type Step } from "./electricity-plan";

const HEIGHT = 168;
const [TOP, AXIS] = [22, 24];
const DAY = 1440;

export function DayPrice({ steps }: { steps: Step[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const most = Math.max(...steps.map((s) => s.cents));
  const lines = most > 0 ? ticks(0, most, 3) : [0];
  const top = lines.at(-1) || 1;
  const left = Math.ceil(Math.max(...lines.map((v) => textWidth(centsText(v), 12)))) + 10;
  const [right, bottom] = [width - 1, HEIGHT - AXIS];
  const x = (m: number) => left + (m / DAY) * (right - left);
  const y = (c: number) => bottom - (c / top) * (bottom - TOP);
  const line = `M${steps.map((s) => `${x(s.from)},${y(s.cents)}H${x(s.to)}`).join("L")}`;
  const fits = (s: Step) => textWidth(centsText(s.cents), 12) + 12 <= x(s.to) - x(s.from);
  // Where the price is written over the step, there's nothing more to say.
  const under = at === null ? undefined : steps.find((s) => at < s.to);
  const on = under && !fits(under) ? under : undefined;
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const m = ((e.clientX - e.currentTarget.getBoundingClientRect().left - left) / (right - left)) * DAY;
    setAt(m < 0 || m >= DAY ? null : m);
  };
  const times = right - left < 300 ? [0, 720, DAY] : [0, 360, 720, 1080, DAY];
  return (
    <div ref={ref} className="use-chart set-day" style={{ height: HEIGHT }} role="img" aria-label={`Price of a kWh over the day: ${steps.map((s) => `from ${clock(s.from)} ${centsText(s.cents)}`).join(", ")}`}>
      {width > 0 && (
        <svg width={width} height={HEIGHT} aria-hidden onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(null)}>
          {lines.map((v) => (
            <g key={v}>
              <line x1={left} x2={right} y1={y(v)} y2={y(v)} className={v === 0 ? "use-base" : "use-grid"} shapeRendering="crispEdges" />
              <text x={left - 10} y={y(v) + 4} textAnchor="end">{centsText(v)}</text>
            </g>
          ))}
          {times.map((m) => <text key={m} x={x(m)} y={HEIGHT - 5} textAnchor={m === 0 ? "start" : m === DAY ? "end" : "middle"}>{clock(m)}</text>)}
          {on && <rect x={x(on.from)} y={TOP} width={x(on.to) - x(on.from)} height={bottom - TOP} className="use-hover" />}
          <path d={`${line}V${bottom}H${left}Z`} className="set-day-area" />
          <path d={line} className="set-day-line" />
          {steps.map((s) => fits(s) && <text key={s.from} x={(x(s.from) + x(s.to)) / 2} y={y(s.cents) - 8} textAnchor="middle" className="set-day-price">{centsText(s.cents)}</text>)}
        </svg>
      )}
      {on && (
        <div className="use-tip min-w-0!" style={x(on.from) > width / 2 ? { left: x(on.from) - 8, translate: "-100% 0" } : { left: x(on.to) + 8 }}>
          <div className="text-muted-foreground">{clock(on.from)} – {clock(on.to)}</div>
          <div className="font-semibold tabular-nums">{centsText(on.cents)}</div>
        </div>
      )}
    </div>
  );
}
