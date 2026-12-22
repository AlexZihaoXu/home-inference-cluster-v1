// A formula with the current values in it, set by KaTeX (INF-5). KaTeX loads when it's first needed; until
// then the formula's place is kept.

import { cn } from "@/lib/utils";
import { loadMath, mathRenderer, subscribeMath } from "@/lib/math-loader";
import { createElement, useEffect, useMemo, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { Run } from "./expr";
import { formulaTex } from "./formula";
import { useAppear } from "./host";
import type { ElItem } from "./resolve";
import { SideScroll } from "./SideScroll";

type HNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HNode[] };

const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
/** KaTeX's markup as elements, drawn directly: a formula follows a slider without passing through Markdown. */
function toReact(n: HNode, key: number): ReactNode {
  if (n.type === "text") return n.value;
  if (n.type !== "element" || !n.tagName) return null;
  const { className, style, ...rest } = n.properties ?? {};
  const css = typeof style === "string" ? (Object.fromEntries(style.split(";").flatMap((d) => { const i = d.indexOf(":"); return i > 0 ? [[camel(d.slice(0, i).trim()), d.slice(i + 1).trim()]] : []; })) as CSSProperties) : undefined;
  return createElement(n.tagName, { key, className: Array.isArray(className) ? className.join(" ") : className, style: css, ...rest }, ...(n.children?.length ? [n.children.map(toReact)] : []));
}

export function FormulaView({ it }: { it: ElItem }) {
  const { el, p, scope } = it;
  const appear = useAppear();
  const math = useSyncExternalStore(subscribeMath, mathRenderer);
  useEffect(() => void loadMath().catch(() => {}), []);
  const tex = useMemo(() => (el.done ? formulaTex(el.source, scope, new Run()) : ""), [el, scope]);
  const nodes = useMemo(() => (math && tex ? (math.renderTex(tex, true) as HNode[] | null) : null), [math, tex]);
  if (el.done && !tex) return null;
  return (
    <div className={cn("wg-formula", appear)}>
      {p.title && <div className="wg-label">{p.title}</div>}
      <SideScroll>{math && tex ? nodes ? <div className="wg-tex">{nodes.map(toReact)}</div> : <code className="wg-sub">{tex}</code> : <div className="wg-formula-wait" aria-hidden />}</SideScroll>
    </div>
  );
}
