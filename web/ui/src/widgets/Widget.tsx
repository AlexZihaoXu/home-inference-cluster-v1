// Draws a widget's elements with the app's own look (INF-5). What to draw comes from resolve.ts; the
// inputs are in Inputs.tsx, charts in Charts.tsx, graphs in GraphView.tsx.

import { MessageResponse } from "@/components/ai-elements/message";
import { cn } from "@/lib/utils";
import { ArrowRightIcon, CheckIcon } from "lucide-react";
import { Tabs } from "radix-ui";
import { memo, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { AppFrame } from "./AppFrame";
import { Bars, Chart, Progress, Split } from "./Charts";
import type { Cell } from "./catalog";
import { Run } from "./expr";
import { GraphView } from "./GraphView";
import { useAppear, useHost } from "./host";
import { InputView } from "./Inputs";
import { FormulaView } from "./FormulaView";
import { MapView } from "./map/MapView";
import { NumberLine } from "./NumberLine";
import { PlotView } from "./PlotView";
import { Flashcards, Quiz } from "./Practice";
import { raised } from "./quiz";
import type { El } from "./parse";
import { expand, isTicked, props, stateKey, ticks, type Item, type WScope } from "./resolve";
import { SideScroll } from "./SideScroll";
import type { WidgetState } from "./state";

type ElItem = Extract<Item, { k: "el" }>;

/** Steps of work for drawing one widget once. */
const BUDGET = 600_000;

/** Tags that only show something; a widget with nothing else and no title needs no card. */
const PLAIN = new Set(["stat", "row", "note", "table", "bars", "split", "progress", "chart", "machine", "graph", "tree", "sequence", "diagram", "divider", "grid", "plot", "numberline", "formula", "map"]);
/** Drawings get a thin frame of their own when there's no card. */
const DRAWING = new Set(["machine", "graph", "tree", "sequence"]);

export function WidgetView({ el, state, makeScope }: { el: El; state: WidgetState; makeScope: () => WScope }) {
  useSyncExternalStore(state.subscribe, () => state.version);
  const scope = makeScope();
  const appear = useAppear();
  const run = new Run(BUDGET);
  const p = props(el, scope, run);
  const items = expand(el.kids, scope, "0", run);
  const els = items.filter((i) => i.k === "el");
  const title = p.title?.trim();
  if (el.done && !title && items.length === 0) return null;
  // While it's written, a widget without a title may still turn out to need a card: decided by what's
  // there; inputs come first in nearly all of them.
  const card = !!title || items.some((i) => i.k !== "el" || !PLAIN.has(i.el.tag));
  const inputs = els.filter((i) => i.p && ["stepper", "slider", "input", "select", "choice", "switch"].includes(i.el.tag));
  const lone = inputs.length === 1 && inputs[0]!.el.tag === "stepper" ? inputs[0]!.key : null;
  // A checklist that's all there is shows the widget's title next to its count.
  const only = els.length > 0 && ["checklist", "quiz", "flashcards"].includes(els[0]!.el.tag) && items[0] === els[0] && !els[0]!.p.title?.trim() ? els[0]!.key : null;
  return (
    <section className={cn("wg", card ? "wg-card" : "wg-plain", appear)} aria-label={title || undefined}>
      {title && !only && <h4 className="wg-title">{title}</h4>}
      <Kids items={items} run={run} ctx={{ lone, framed: !card, title: only ? title : undefined }} />
    </section>
  );
}

interface Ctx {
  /** The widget's only input, if it's a stepper: drawn large. */
  lone?: string | null;
  /** No card around: drawings frame themselves. */
  framed?: boolean;
  title?: string;
}

/** Elements in order; stats next to each other share a row. */
function Kids({ items, run, ctx = {} }: { items: Item[]; run: Run; ctx?: Ctx }) {
  const out: ReactNode[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (it.k === "el" && it.el.tag === "stat") {
      const group = [it];
      while (items[i + 1]?.k === "el" && (items[i + 1] as ElItem).el.tag === "stat") group.push(items[++i] as ElItem);
      out.push(
        <div key={it.key} className="wg-stats" data-n={Math.min(group.length, 4)}>
          {group.map((s) => (
            <Stat key={s.key} it={s} large={group.length === 1} />
          ))}
        </div>,
      );
    } else out.push(<One key={it.key} it={it} run={run} ctx={ctx} />);
  }
  return <>{out}</>;
}

function One({ it, run, ctx }: { it: Item; run: Run; ctx: Ctx }) {
  if (it.k === "text") return <Words md={it.md} at={it.at} />;
  if (it.k === "app") return <AppFrame app={it.app} stateKey={`app:${it.key}`} />;
  const { el, p } = it;
  const at = it.key.slice(it.scope.prefix.length);
  const inside = (c: Ctx = {}) => <Kids items={expand(el.kids, it.scope, at, run)} run={run} ctx={c} />;
  switch (el.tag) {
    case "stepper": case "slider": case "input": case "select": case "choice": case "switch":
      return <InputView it={it} id={stateKey(it.scope, el, at)} run={run} large={ctx.lone === it.key} />;
    case "row":
      return <Row it={it} />;
    case "note":
      return <Note tone={p.tone} title={p.title}>{inside()}</Note>;
    case "divider":
      return <hr className="wg-rule" />;
    case "section":
      return (
        <Box className="wg-section">
          {p.title && <h5 className="wg-caps">{p.title}</h5>}
          {p.note && <p className="wg-sub">{p.note}</p>}
          {inside()}
        </Box>
      );
    case "grid": {
      const n = Math.min(4, Math.max(1, Math.round(typeof p.columns === "number" ? p.columns : 2)));
      const items = expand(el.kids, it.scope, at, run);
      return (
        <Box className={items.every((x) => x.k === "el" && x.el.tag === "stat") ? "wg-stats" : "wg-grid"} n={n}>
          {items.map((x) => (x.k === "el" && x.el.tag === "stat" ? <Stat key={x.key} it={x} /> : <div key={x.key} className="wg-cell"><One it={x} run={run} ctx={{}} /></div>))}
        </Box>
      );
    }
    case "tabs":
      return <TabsView it={it} id={stateKey(it.scope, el, at)} run={run} at={at} />;
    case "checklist":
      return <Checklist it={it} id={stateKey(it.scope, el, at)} run={run} at={at} title={p.title?.trim() || ctx.title} />;
    case "timeline":
      return <Timeline it={it} run={run} at={at} />;
    case "table":
      return <Table title={p.title} columns={Array.isArray(p.columns) ? p.columns : []} rows={p.rows!} />;
    case "bars":
      return <Bars title={p.title} data={p.data!} unit={p.unit} max={p.max} />;
    case "split":
      return <Split title={p.title} parts={p.parts!} unit={p.unit} />;
    case "progress":
      return <Progress p={p} />;
    case "chart":
      return <Chart p={p} />;
    case "machine": case "graph": case "tree": case "sequence":
      return <GraphView el={el} p={p} id={stateKey(it.scope, el, at)} framed={!!ctx.framed && DRAWING.has(el.tag)} />;
    case "plot":
      return <PlotView it={it} framed={!!ctx.framed} />;
    case "numberline":
      return <NumberLine it={it} framed={!!ctx.framed} />;
    case "formula":
      return <FormulaView it={it} />;
    case "map":
      return <MapView it={it} />;
    case "quiz": case "flashcards": {
      const Practice = el.tag === "quiz" ? Quiz : Flashcards;
      return <Practice it={it} id={stateKey(it.scope, el, at)} at={at} run={run} title={p.title?.trim() || ctx.title} words={(md) => <Words md={raised(md)} className="wg-inline" />} inside={(x) => <Kids items={expand(x.el.kids, x.scope, x.key.slice(x.scope.prefix.length), run)} run={run} />} />;
    }
    case "question": case "flashcard":
      return null;
    case "diagram":
      return (
        <figure className={cn("wg-diagram", ctx.framed && "wg-framed")}>
          <BoxKids items={expand(el.kids, it.scope, at, run)} run={run} />
          {p.caption && <figcaption className="wg-caption">{p.caption}</figcaption>}
        </figure>
      );
    case "box": case "arrow":
      // Outside a diagram: the same boxes.
      return <BoxKids items={[it]} run={run} />;
    case "button":
      return <AskButton ask={p.ask ?? p.label ?? ""} label={p.label}>{el.kids.length ? inside() : null}</AskButton>;
    case "item": case "tab": case "widget":
      return (
        <Box>
          {p.title && <h5 className="wg-caps">{p.title}</h5>}
          {inside()}
        </Box>
      );
  }
  return null;
}

function Box({ className, n, children }: { className?: string; n?: number; children: ReactNode }) {
  const appear = useAppear();
  return <div className={cn(className, appear)} data-n={n}>{children}</div>;
}

/** Text from the answer: Markdown, with the same letter-by-letter fade as the rest. */
export const Words = memo(function Words({ md, at = null, className }: { md: string; at?: number | null; className?: string }) {
  const { clock, offset, live } = useHost();
  const fade = useMemo(() => (clock && at !== null ? { clock, offset: offset + at } : null), [clock, offset, at]);
  return (
    <div className={cn("wg-text", className)}>
      <MessageResponse isAnimating={live} fade={fade}>{md}</MessageResponse>
    </div>
  );
});

const toneClass = (t: string | null | undefined) => (t ? `wg-${t}` : "");
const joined = (v: unknown, unit: string | undefined) => {
  const s = String(v ?? "");
  if (!unit || s.includes(unit)) return s;
  return /^[$€£¥₹]$/.test(unit) ? unit + s : /^[%×°]/.test(unit) ? s + unit : `${s} ${unit}`;
};

function Stat({ it: { p }, large = false }: { it: ElItem; large?: boolean }) {
  const appear = useAppear();
  return (
    <div className={cn("wg-stat", large && "wg-stat-large", appear)}>
      {p.label && <div className="wg-label">{p.label}</div>}
      <output className={cn("wg-big", toneClass(p.tone))}>{joined(p.value, p.unit)}</output>
      {p.note && <div className="wg-sub">{p.note}</div>}
    </div>
  );
}

function Row({ it: { p, el } }: { it: ElItem }) {
  const appear = useAppear();
  // It was meant to have a value that couldn't be worked out.
  const missing = "value" in el.attrs;
  return (
    <div className={cn("wg-row", appear)}>
      <div className="min-w-0">
        {p.label}
        {p.note && <div className="wg-sub">{p.note}</div>}
      </div>
      <div className={cn("wg-value", toneClass(p.tone))}>{p.value === undefined ? (missing ? "–" : "") : joined(p.value, p.unit)}</div>
    </div>
  );
}

function Note({ tone, title, children }: { tone?: string; title?: string; children: ReactNode }) {
  const appear = useAppear();
  return (
    <div className={cn(tone && tone !== "muted" ? `wg-callout wg-callout-${tone}` : "wg-note", appear)} role={tone === "warn" || tone === "bad" ? "note" : undefined}>
      {title && <strong>{title}</strong>}
      {children}
    </div>
  );
}

function AskButton({ ask, label, children }: { ask: string; label?: string; children: ReactNode }) {
  const { ask: send } = useHost();
  const appear = useAppear();
  if (!ask.trim()) return null;
  return (
    <button type="button" className={cn("wg-ask", appear)} disabled={!send} onClick={() => send?.(ask.trim().slice(0, 4000))} title={ask}>
      {children ?? label ?? ask}
      <ArrowRightIcon aria-hidden className="size-4 shrink-0" />
    </button>
  );
}

// ---- lists ----

const items = (it: ElItem, at: string, run: Run) => expand(it.el.kids, it.scope, at, run).filter((x): x is ElItem => x.k === "el" && x.el.tag === "item");

function Checklist({ it, id, at, run, title }: { it: ElItem; id: string; at: string; run: Run; title?: string }) {
  const { state } = useHost();
  const list = ticks(it.scope, id);
  const all = items(it, at, run);
  const appear = useAppear();
  const done = all.filter((x) => isTicked(list, x.key, x.p.done === true)).length;
  if (!all.length && !title) return null;
  return (
    <div className={cn("wg-list", appear)}>
      <div className="wg-list-head">
        {title ? <h4 className="wg-title">{title}</h4> : <span className="wg-label">Checklist</span>}
        <span className="wg-sub tabular-nums" aria-live="polite">{done} of {all.length}</span>
      </div>
      <ul>
        {all.map((x) => {
          const on = isTicked(list, x.key, x.p.done === true);
          return (
            <Entry key={x.key}>
              <label className="wg-check" data-on={on}>
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={on}
                  onChange={() => state.set(id, [...list.filter((k) => k.slice(1) !== x.key), `${on ? "-" : "+"}${x.key}`])}
                />
                <span className="wg-tick" aria-hidden>
                  <CheckIcon className="size-3" strokeWidth={3} />
                </span>
                <EntryBody x={x} run={run} />
              </label>
            </Entry>
          );
        })}
      </ul>
    </div>
  );
}

function Entry({ children }: { children: ReactNode }) {
  return <li className={useAppear()}>{children}</li>;
}

function EntryBody({ x, run }: { x: ElItem; run: Run }) {
  const inner = expand(x.el.kids, x.scope, x.key.slice(x.scope.prefix.length), run);
  return (
    <span className="wg-entry">
      {x.p.time && <span className="wg-when">{x.p.time}</span>}
      {x.p.title && <span className="wg-what">{x.p.title}</span>}
      {inner.length > 0 && <span className={x.p.title ? "wg-more" : "wg-what-text"}><Kids items={inner} run={run} /></span>}
    </span>
  );
}

function Timeline({ it, at, run }: { it: ElItem; at: string; run: Run }) {
  const all = items(it, at, run);
  return (
    <div className="wg-list">
      {it.p.title && <h5 className="wg-caps">{it.p.title}</h5>}
      <ol className="wg-timeline">
        {all.map((x) => (
          <Entry key={x.key}>
            <EntryBody x={x} run={run} />
          </Entry>
        ))}
      </ol>
    </div>
  );
}

function TabsView({ it, id, at, run }: { it: ElItem; id: string; at: string; run: Run }) {
  const { state } = useHost();
  const tabs = expand(it.el.kids, it.scope, at, run).filter((x): x is ElItem => x.k === "el" && x.el.tag === "tab");
  if (!tabs.length) return null;
  const saved = state.get(id);
  const open = tabs.find((t) => t.key === saved)?.key ?? tabs[0]!.key;
  return (
    <Tabs.Root value={open} onValueChange={(v) => state.set(id, v)} className="wg-tabs">
      <Tabs.List className="wg-segments no-scrollbar">
        {tabs.map((t, i) => (
          <Tabs.Trigger key={t.key} value={t.key} className="wg-segment">{t.p.title ?? `Tab ${i + 1}`}</Tabs.Trigger>
        ))}
      </Tabs.List>
      {tabs.map((t) => (
        <Tabs.Content key={t.key} value={t.key} className="wg-tab">
          <Kids items={expand(t.el.kids, t.scope, t.key.slice(t.scope.prefix.length), run)} run={run} />
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}

// ---- tables ----

const NUMERIC = /^[−–+-]?\s*(?:[A-Z]{0,3}[$€£¥₹])?\s*[\d.,]+(?:\s*[–-]\s*[$€£¥₹]?[\d.,]+)?\s*(?:%|×|x|°|[kKMB]|[a-zA-Z/°²³]{1,8})?$/;

function Table({ title, columns, rows }: { title?: string; columns: string[]; rows: Cell[][] }) {
  const n = Math.max(columns.length, ...rows.map((r) => r.length));
  // Numbers line up on the right; the first column names the row.
  const right = Array.from({ length: n }, (_, c) => c > 0 && rows.filter((r) => r[c]?.text && !NUMERIC.test(r[c]!.text.trim())).length <= rows.length * 0.2);
  const appear = useAppear();
  return (
    <div className={cn("wg-table", appear)}>
      {title && <h5 className="wg-caps">{title}</h5>}
      <SideScroll>
        <table>
          {columns.length > 0 && (
            <thead>
              <tr>{columns.map((c, i) => <th key={i} scope="col" data-right={right[i]}>{c}</th>)}</tr>
            </thead>
          )}
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {Array.from({ length: n }, (_, c) => (
                  <td key={c} data-right={right[c]} className={toneClass(r[c]?.tone)}>{r[c] && <Inline text={r[c]!.text} />}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </SideScroll>
    </div>
  );
}

/** A cell's text; Markdown only when it has some (links, citations, bold). */
function Inline({ text }: { text: string }) {
  return /\[[^\]]+\]\(|\[S\d|\*\*|`/.test(text) ? <Words md={text} className="wg-inline" /> : <>{text}</>;
}

// ---- boxes and arrows ----

function BoxKids({ items: list, run }: { items: Item[]; run: Run }) {
  return (
    <>
      {list.map((x) => {
        if (x.k !== "el") return <One key={x.key} it={x} run={run} ctx={{}} />;
        const at = x.key.slice(x.scope.prefix.length);
        if (x.el.tag === "box") return <BoxView key={x.key} x={x} inner={expand(x.el.kids, x.scope, at, run)} run={run} />;
        if (x.el.tag === "arrow") return <ArrowView key={x.key} x={x}>{expand(x.el.kids, x.scope, at, run)}</ArrowView>;
        return <One key={x.key} it={x} run={run} ctx={{}} />;
      })}
    </>
  );
}

function BoxView({ x: { p, el }, inner, run }: { x: ElItem; inner: Item[]; run: Run }) {
  const appear = useAppear();
  const names = p.items ?? [];
  const blank = Math.min(60, Math.max(0, Math.round(p.count ?? 0)));
  const nested = inner.some((i) => i.k === "el" && i.el.tag === "box");
  const n = names.length || blank;
  // Named boxes share the width; small blank ones wrap in rows.
  const per = typeof p.columns === "number" ? Math.max(1, Math.round(p.columns)) : names.length ? Math.min(names.length, names.some((o) => o.label.length > 12) ? 3 : 6) : Math.min(12, n);
  return (
    <div className={cn("wg-box", p.tone && `wg-box-${p.tone}`, appear)}>
      {p.title && <div className="wg-box-title">{p.title}</div>}
      {n > 0 && (
        <div className={cn("wg-cells", !names.length && "wg-blank")} style={{ gridTemplateColumns: `repeat(${per}, minmax(0, ${names.length ? "1fr" : "44px"}))` }}>
          {names.length ? names.map((o, i) => <span key={i}>{o.label}</span>) : Array.from({ length: blank }, (_, i) => <span key={i} aria-hidden />)}
        </div>
      )}
      {el.kids.length > 0 && <div className={nested ? "wg-nested" : "wg-box-text"}><BoxKids items={inner} run={run} /></div>}
    </div>
  );
}

function ArrowView({ x: { p }, children }: { x: ElItem; children: Item[] }) {
  const appear = useAppear();
  const words = p.label ?? children.flatMap((c) => (c.k === "text" ? [c.md] : [])).join(" ");
  return (
    <div className={cn("wg-arrow", toneClass(p.tone), appear)}>
      <svg width="16" height="44" viewBox="0 0 16 44" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M8 2V42M2.5 36.5L8 42L13.5 36.5" />
        {p.both && <path d="M2.5 7.5L8 2L13.5 7.5" />}
      </svg>
      {words && <span>{words}</span>}
    </div>
  );
}

