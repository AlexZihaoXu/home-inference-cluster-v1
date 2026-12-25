// Tokens over time, stacked by category, with what they would have cost as a line over the columns.

import type { UsageReport } from "@/lib/api";
import { textWidth } from "@/widgets/measure";
import { useMemo } from "react";
import { colourOf, nameOf, stacked } from "./categories";
import { ColumnChart } from "./ColumnChart";
import { exact, money, short } from "./format";

/** Whether there is an estimate to draw. */
export const hasCost = (r: UsageReport) => (r.total.value.usd ?? 0) > 0;
/** The line's entry in the legend. */
export const CostMark = ({ report }: { report: UsageReport }) => (hasCost(report) ? <li><i className="use-line-mark" />Estimated cost, adding up</li> : null);
export const CostKey = ({ report }: { report: UsageReport }) => (hasCost(report) ? <ul className="use-keys mt-3" aria-hidden><CostMark report={report} /></ul> : null);
/** Room above the line's highest point, for its label. */
const LABEL = 18;

export function TimeChart({ report, height }: { report: UsageReport; height?: number }) {
  const { series, unit, tz } = report;
  const parts = useMemo(() => stacked(report.categories).map((c) => ({ id: c.id, name: nameOf(c), colour: colourOf(c) })), [report.categories]);
  // What it would have cost, added up over the period, up to now: it ends at the sum in the headline. It has no axis (its
  // scale has nothing to do with the tokens'), only its end is labelled; the rest is a hover away.
  const cost = useMemo(() => {
    if (!hasCost(report)) return [];
    let sum = 0;
    const now = Date.now();
    return series.filter((s) => s.start <= now).map((s) => (sum += s.usd ?? 0));
  }, [report, series]);
  return (
    <ColumnChart
      title="Tokens over time"
      series={series}
      unit={unit}
      tz={tz}
      parts={parts}
      valueOf={(i, id) => series[i]!.tokens[id] ?? 0}
      height={height}
      whole
      axis={short}
      exact={exact}
      sum={(n) => `${exact(n)} ${n === 1 ? "token" : "tokens"}`}
      empty="Nothing used in this period"
      over={({ middle, top, bottom, width, at }) => cost.length > 0 && <CostLine points={cost.map((c, i) => [middle(i), bottom - (c / cost.at(-1)!) * (bottom - top - LABEL)] as const)} at={at} label={money(cost.at(-1)!)} width={width} />}
      tip={(at) => cost[at] !== undefined && (
        <ul className="use-tip-cost">
          <li><i className="use-line-mark" /><span className="text-muted-foreground">Estimated cost</span><b>{money(series[at]!.usd ?? 0)}</b></li>
          <li><i /><span className="text-muted-foreground">So far</span><b>{money(cost[at]!)}</b></li>
        </ul>
      )}
      extra={cost.length > 0 ? { name: "Estimated cost", of: (i) => money(series[i]!.usd ?? 0) } : null}
    />
  );
}

function CostLine({ points, at, label, width }: { points: ReadonlyArray<readonly [number, number]>; at: number | null; label: string; width: number }) {
  const [x, y] = points.at(-1)!;
  const half = textWidth(label, 12) / 2;
  const on = at !== null ? points[at] : undefined;
  return (
    <g className="use-cost">
      {points.length > 1 && <path d={`M${points.map((p) => p.join(",")).join("L")}`} />}
      {points.length > 1 && <circle cx={points[0]![0]} cy={points[0]![1]} r={3.5} />}
      {on && on !== points[0] && <circle cx={on[0]} cy={on[1]} r={3.5} />}
      <circle cx={x} cy={y} r={3.5} />
      <text x={Math.min(width - half, x)} y={y - 9} textAnchor="middle">{label}</text>
    </g>
  );
}
