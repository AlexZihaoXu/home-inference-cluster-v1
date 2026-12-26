// From parsed widgets to what's on screen (INF-5): names, conditions, repeats and properties worked out
// for the current values. React draws the result (Widget.tsx); describeSet() reads the same for the note
// that goes to the model with a follow-up.

import { type Photo, photosMarkdown } from "@/lib/photos";
import { CITE, coerce, specOf, type Bar, type Cell, type Option, type Part, type Series, type Tone } from "./catalog";
import { bindScope, evaluate, HELPERS, NONE, num, money, Run, toText, toValue, type Node, type Pattern, type Scope, type Value } from "./expr";
import { formulaTex } from "./formula";
import { contentOf, type Circle, type MapContent, type Marker, type Places, type Point, type Way } from "./map/places";
import { short } from "./numeric";
import type { Attr, El, Piece, Segment, WNode, AppSource } from "./parse";
import { definedBy, definedValue, describePlot, dragPlace, parsePlot, readStrips, resolvePlot, spanText, type Definer } from "./plot";
import { readCards, readQuiz, rightOption } from "./quiz";
import type { WidgetState } from "./state";

/** The values of an element's properties; what's missing or invalid isn't there. */
export interface Props {
  title?: string; label?: string; value?: unknown; note?: string; unit?: string; detail?: string; tone?: Tone; name?: string;
  min?: number; max?: number; step?: number; target?: number; count?: number; columns?: number | string[]; options?: Option[]; items?: Option[];
  type?: string; placeholder?: string; time?: string; done?: boolean; both?: boolean; caption?: string; ask?: string; direction?: string;
  x?: unknown; y?: unknown; xlabel?: string; ylabel?: string; axes?: boolean; equal?: boolean; bins?: number;
  answer?: string; why?: string; front?: string; back?: string;
  rows?: Cell[][]; data?: Bar[]; parts?: Part[]; labels?: Option[]; series?: Series[]; start?: string; accept?: string; input?: string;
  markers?: Places<Marker>; line?: Way; circles?: Places<Circle>; center?: { at: Point | null }; zoom?: number;
}

export type Item =
  | { k: "el"; key: string; el: El; p: Props; scope: WScope }
  | { k: "text"; key: string; md: string; /** Its place in the answer, for the fade. */ at: number | null }
  | { k: "app"; key: string; app: AppSource };

/** What the widgets of one message share. */
export interface Doc {
  scopes: WScope[];
  state: WidgetState;
}

const patternNames = (p: Pattern): string[] =>
  p.t === "name" ? [p.name] : p.t === "list" ? [...p.items.flatMap((x) => (x ? patternNames(x) : [])), ...(p.rest ? [p.rest] : [])] : p.props.flatMap((x) => patternNames(x.p));

/** The names a widget (or one round of {#each}) defines, worked out when they're asked for. */
export class WScope implements Scope {
  private inputs = new Map<string, El>();
  private consts = new Map<string, Extract<WNode, { k: "const" }>>();
  /** What the lines of its graphs define: functions, points. */
  private lines = new Map<string, Definer>();
  private memo = new Map<string, Value>();
  private busy = new Set<string>();

  constructor(
    kids: WNode[],
    readonly doc: Doc,
    /** Where names go that aren't defined here; null for a widget (then: the message's other widgets). */
    private readonly parent: Scope | null,
    /** Goes before the state keys, so each round of {#each} has its own. */
    readonly prefix = "",
  ) {
    const walk = (ns: WNode[]) => {
      for (const n of ns) {
        if (n.k === "const") for (const name of patternNames(n.p)) this.consts.set(name, n);
        else if (n.k === "if") n.arms.forEach((a) => walk(a.kids));
        else if (n.k === "el") {
          const name = specOf(n.tag)?.input || n.tag === "checklist" ? fixedName(n.attrs.name) : null;
          if (name && !this.inputs.has(name)) this.inputs.set(name, n);
          if (n.tag === "plot") for (const [k, l] of definedBy(parsePlot(n.source, n.done))) if (!this.lines.has(k)) this.lines.set(k, l);
          walk(n.kids);
        }
      }
    };
    walk(kids);
  }

  has(name: string) {
    return this.inputs.has(name) || this.consts.has(name) || this.lines.has(name);
  }

  get(name: string, run: Run): Value | typeof NONE {
    if (this.memo.has(name)) return this.memo.get(name);
    if (!this.has(name)) {
      if (this.parent) return this.parent.get(name, run);
      const other = this.doc.scopes.find((s) => s !== this && s.has(name));
      return other ? other.get(name, run) : NONE;
    }
    // A value that needs itself: not known.
    if (this.busy.has(name)) return HELPERS.has(name) ? NONE : undefined;
    this.busy.add(name);
    try {
      let v: Value;
      const input = this.inputs.get(name);
      if (input) v = input.tag === "checklist" ? ticks(this, stateKey(this, input, "")).length : inputValue(input, this, stateKey(this, input, ""), run).value;
      else if (!this.consts.has(name)) v = definedValue(this.lines.get(name)!, this, run, this.doc.state.get(this.prefix + name));
      else {
        const c = this.consts.get(name)!;
        const s = bindScope(c.p, evaluate(c.v, this, run), this, run);
        for (const n of patternNames(c.p)) this.memo.set(n, s.get(n, run) as Value);
        v = this.memo.get(name);
      }
      this.memo.set(name, v);
      return v;
    } finally {
      this.busy.delete(name);
    }
  }

  /** One round of {#each}. */
  round(kids: WNode[], item: Pattern, v: Value, index: string | null, i: number, path: string, run: Run): WScope {
    const names = bindScope(item, v, this, run, index ? [[index, i]] : []);
    return new WScope(kids, this.doc, names, `${path}.${i}/`);
  }
}

const fixedName = (a: Attr | undefined): string | null => {
  const s = a && "parts" in a && a.parts.length === 1 && typeof a.parts[0] === "string" ? a.parts[0] : a && "expr" in a && (a.expr.t === "lit" || a.expr.t === "id") ? String(a.expr.t === "lit" ? a.expr.v : a.expr.name) : null;
  return s?.trim() || null;
};

/** What to draw for a graph now. `near`: the stretch of x in which roots and crossings are looked for. */
export function plotOf(el: El, scope: WScope, near: { x0: number; x1: number } | null = null) {
  return resolvePlot(parsePlot(el.source, el.done), scope, (name) => scope.doc.state.get(scope.prefix + name), near);
}
const pointText = (p: [number, number]) => `(${short(p[0], 3)}, ${short(p[1], 3)})`;

export type ElItem = Extract<Item, { k: "el" }>;
/** The questions of a quiz, the cards of a set. */
export const children = (it: ElItem, tag: string, at: string, run: Run): ElItem[] => expand(it.el.kids, it.scope, at, run).filter((x): x is ElItem => x.k === "el" && x.el.tag === tag);

/** Where an element's value is kept: under its name, else under its place in the widget. */
export function stateKey(scope: WScope, el: El, path: string): string {
  return scope.prefix + (fixedName(el.attrs.name) ?? `#${path}`);
}

const textPieces = (parts: Piece[], scope: Scope, run: Run, escape: boolean): string =>
  parts.map((p, i) => {
    if (typeof p === "string") return p;
    try {
      let t = toText(evaluate(p, scope, run), run);
      // "${money(x)}": the text's own "$" and the helper's.
      const before = parts[i - 1];
      if (typeof before === "string" && /[$€£]$/.test(before) && t.startsWith(before.slice(-1))) t = t.slice(1);
      return escape ? t.replace(/[\\`*_[\]<>|~#$]/g, "\\$&") : t;
    } catch {
      return "";
    }
  }).join("");

function attrValue(a: Attr, scope: Scope, run: Run): Value {
  if ("flag" in a) return true;
  if ("expr" in a) return evaluate(a.expr, scope, run);
  if (a.parts.length === 1 && typeof a.parts[0] === "string") return a.parts[0];
  // value="{guests * 2}" is the expression's own value.
  if (a.parts.length === 1) return evaluate(a.parts[0] as Node, scope, run);
  return textPieces(a.parts, scope, run, false);
}

export function props(el: El, scope: Scope, run: Run): Props {
  const spec = specOf(el.tag)!;
  const out: Record<string, unknown> = {};
  for (const [k, a] of Object.entries(el.attrs)) {
    try {
      const v = coerce(spec.props[k]!, attrValue(a, scope, run), run);
      if (v !== undefined) out[k] = typeof v === "string" && spec.props[k] === "text" ? v.replace(CITE, "") : v;
    } catch {
      // an expression that failed: without this property
    }
  }
  return out as Props;
}

/** The elements to draw for `kids`, with conditions and repeats worked out. */
export function expand(kids: WNode[], scope: WScope, path: string, run: Run): Item[] {
  const out: Item[] = [];
  kids.forEach((n, i) => {
    const key = `${path}.${i}`;
    if (n.k === "text") {
      const md = textPieces(n.parts, scope, run, true);
      if (md.trim()) out.push({ k: "text", key: scope.prefix + key, md, at: n.at });
    } else if (n.k === "app") out.push({ k: "app", key: scope.prefix + key, app: n.app });
    else if (n.k === "el") {
      const p = props(n, scope, run);
      if ((specOf(n.tag)!.needs ?? []).every((x) => (p as Record<string, unknown>)[x] !== undefined)) out.push({ k: "el", key: scope.prefix + key, el: n, p, scope });
    } else if (n.k === "if") {
      const at = n.arms.findIndex((a) => {
        if (!a.c) return true;
        try {
          return !!evaluate(a.c, scope, run);
        } catch {
          return false;
        }
      });
      if (at >= 0) out.push(...expand(n.arms[at]!.kids, scope, `${key}?${at}`, run));
    } else if (n.k === "each") {
      let list: Value = [];
      try {
        list = evaluate(n.list, scope, run);
        if (typeof list === "number") list = Array.from({ length: Math.min(200, Math.max(0, Math.floor(list))) }, (_, x) => x + 1);
      } catch {
        // nothing to repeat
      }
      const items = Array.isArray(list) ? list.slice(0, 200) : [];
      if (!items.length) out.push(...expand(n.other, scope, `${key}!`, run));
      items.forEach((v, j) => {
        try {
          out.push(...expand(n.kids, scope.round(n.kids, n.item, v, n.index, j, scope.prefix + key, run), `${key}.${j}`, run));
        } catch {
          // this round is left out
        }
      });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Inputs

export interface InputValue {
  value: Value;
  /** What it is without the reader's change. */
  initial: Value;
  changed: boolean;
}

const same = (a: Value, b: Value) => a === b || (typeof a !== "object" && typeof b !== "object" && String(a) === String(b));

export function limits(p: Props): { min: number; max: number; step: number } {
  const min = p.min ?? 0;
  const max = Math.max(min, p.max ?? Math.max(100, typeof p.value === "number" ? p.value * 2 : 0));
  const span = max - min;
  const step = p.step && p.step > 0 ? p.step : span > 0 && span <= 2 && !Number.isInteger(p.value ?? 0) ? 0.1 : 1;
  return { min, max, step };
}
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function inputValue(el: El, scope: WScope, key: string, run: Run): InputValue {
  const p = props(el, scope, run);
  const saved = toValue(scope.doc.state.get(key));
  const pick = (initial: Value, ok: (v: Value) => Value | undefined): InputValue => {
    const v = saved === undefined ? undefined : ok(saved);
    return v === undefined ? { value: initial, initial, changed: false } : { value: v, initial, changed: !same(v, initial) };
  };
  switch (el.tag) {
    case "stepper": {
      const lo = p.min ?? 0;
      const hi = p.max ?? 1e9;
      return pick(clamp((p.value as number | undefined) ?? lo, lo, hi), (v) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : undefined));
    }
    case "slider": {
      const { min, max } = limits(p);
      return pick(clamp((p.value as number | undefined) ?? min, min, max), (v) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, min, max) : undefined));
    }
    case "input": {
      if (isNumberInput(p)) {
        const first = coerce("number", p.value as Value, run) as number | undefined;
        // An emptied field counts as 0 in the formulas.
        return pick(first ?? 0, (v) => (typeof v === "number" && Number.isFinite(v) ? v : v === "" ? 0 : undefined));
      }
      return pick(p.value === undefined ? "" : toText(p.value as Value, run), (v) => (typeof v === "string" ? v.slice(0, 2000) : undefined));
    }
    case "select":
    case "choice": {
      const has = (v: Value) => p.options?.find((o) => same(o.value, v) || o.label === v)?.value;
      const first = p.value === undefined ? undefined : has(p.value as Value);
      // Nothing chosen yet is right for a question with answers to pick from.
      return pick(first ?? (el.tag === "select" ? p.options?.[0]?.value : null) ?? null, (v) => has(v));
    }
    case "switch":
      return pick(p.value === true, (v) => (typeof v === "boolean" ? v : undefined));
  }
  return { value: undefined, initial: undefined, changed: false };
}

export const isNumberInput = (p: Props) => p.type === "number" || (p.type === undefined && typeof p.value === "number");

/** The ticked places of a checklist. */
export function ticks(scope: WScope, key: string): string[] {
  const v = scope.doc.state.get(key);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
/** Items the model ticked itself start ticked; the reader's own choice is stored as "+key" or "-key". */
export const isTicked = (list: string[], key: string, first: boolean) => (list.includes(`+${key}`) ? true : list.includes(`-${key}`) ? false : first);

/** "$500", "5%", "30 years", "1.5×": a number with its unit. */
export function withUnit(n: number, unit: string | undefined, step = 1): string {
  const digits = Math.min(4, (String(step).split(".")[1] ?? "").length);
  const plain = Number.isInteger(n) ? num(n, 0) : num(n, Math.max(digits, Math.abs(n) < 10 ? 2 : 1)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  const u = unit?.trim();
  if (!u) return plain;
  if (/^(?:[A-Z]{0,2}[$€£¥₹]|USD|EUR|GBP|CAD|AUD|JPY|INR)$/.test(u)) return money(n, Number.isInteger(n) || (Math.abs(n) >= 1000 && !digits) ? 0 : 2, u);
  // "$/kWh": $0.17/kWh
  const per = /^([$€£¥₹])\s*(\/.+)$/.exec(u);
  if (per) return money(n, Number.isInteger(n) && !digits ? 0 : Math.max(2, digits), per[1]!) + per[2]!;
  if (/^[%°×x″"']|^°/.test(u) && u.length <= 2) return `${plain}${u === "x" ? "×" : u}`;
  return `${plain} ${n === 1 && /[a-z]{2,}s$/.test(u) && !/ss$/.test(u) ? u.slice(0, -1) : u}`;
}

/** Values counted in ranges of a round width, for a histogram. */
export function binsOf(values: number[], wish?: number): Array<{ from: number; to: number; n: number }> {
  const v = values.filter(Number.isFinite);
  if (!v.length) return [];
  const [lo, hi] = [Math.min(...v), Math.max(...v)];
  const n = Math.min(40, Math.max(1, Math.round(wish ?? Math.min(20, Math.max(5, Math.ceil(Math.log2(v.length) + 1))))));
  if (hi === lo) return [{ from: lo - 0.5, to: lo + 0.5, n: v.length }];
  const raw = (hi - lo) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999)!;
  const from = Math.floor(lo / step + 1e-9);
  const count = Math.max(1, Math.floor(hi / step + 1e-9) - from + 1);
  const out = Array.from({ length: count }, (_, i) => ({ from: Number(((from + i) * step).toPrecision(12)), to: Number(((from + i + 1) * step).toPrecision(12)), n: 0 }));
  for (const x of v) out[Math.min(count - 1, Math.max(0, Math.floor(x / step + 1e-9) - from))]!.n++;
  // A last range that holds only the top value itself joins the one before.
  if (count > 1 && Math.abs(hi / step - Math.round(hi / step)) < 1e-9) {
    const last = out.pop()!;
    out.at(-1)!.n += last.n;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// The whole message

export function makeDoc(segments: Segment[], state: WidgetState): Doc {
  const doc: Doc = { scopes: [], state };
  for (const s of segments) if (s.kind === "widget") doc.scopes.push(new WScope(s.el.kids, doc, null));
  return doc;
}

/** A widget the reader changed, for the model: all its inputs as they are now, and what it shows. */
export interface SetValues {
  widget: string;
  set: Array<[string, string]>;
  shows: Array<[string, string]>;
  /** Something isn't as the answer had it. */
  changed: boolean;
}

/** The widgets with inputs in a message where the reader changed something. */
export function describeSet(segments: Segment[], state: WidgetState): SetValues[] {
  if (state.empty) return [];
  const doc = makeDoc(segments, state);
  const out: SetValues[] = [];
  let w = -1;
  for (const s of segments) {
    if (s.kind !== "widget") continue;
    w++;
    const run = new Run(600_000);
    const one: SetValues = { widget: "", set: [], shows: [], changed: false };
    const walk = (kids: WNode[], scope: WScope, path: string) => {
      for (const it of expand(kids, scope, path, run)) {
        if (it.k !== "el") continue;
        const { el, p } = it;
        const at = it.key.slice(it.scope.prefix.length);
        if (specOf(el.tag)!.input) {
          const v = inputValue(el, it.scope, stateKey(it.scope, el, at), run);
          if (v.changed) one.changed = true;
          if (v.value !== null || v.changed) {
            const opt = p.options?.find((o) => same(o.value, v.value));
            const text = opt ? opt.label : typeof v.value === "number" ? withUnit(v.value, p.unit, p.step) : typeof v.value === "boolean" ? (v.value ? "on" : "off") : toText(v.value, run);
            one.set.push([p.label ?? p.name ?? el.tag, text]);
          }
        } else if (el.tag === "checklist") {
          const list = ticks(it.scope, stateKey(it.scope, el, at));
          if (list.length) {
            one.changed = true;
            const items = expand(el.kids, it.scope, at, run).flatMap((x) => (x.k === "el" && x.el.tag === "item" ? [x] : []));
            const done = items.filter((x) => isTicked(list, x.key, x.p.done === true));
            one.set.push([p.title ?? "Checklist", `${done.length} of ${items.length} ticked${done.length ? `: ${done.map((x) => x.p.title ?? "item").join("; ")}` : ""}`]);
          }
        } else if (el.tag === "plot") {
          const drags = parsePlot(el.source).filter((l) => l.op === "drag");
          for (const l of drags) {
            try {
              const d = dragPlace(l, it.scope, run, it.scope.doc.state.get(it.scope.prefix + l.name));
              if (d.moved) one.changed = true;
              one.set.push([`Point ${l.name}`, pointText(d.at)]);
            } catch {
              // a point that can't be placed
            }
          }
          // The numbers it works out (slope, area).
          for (const s of plotOf(el, it.scope).shapes) if (s.legend && "text" in s.legend && /: /.test(s.legend.text)) one.shows.push([s.legend.text.replace(/: [^:]*$/, ""), s.legend.text.replace(/^.*: /, "")]);
        } else if (el.tag === "quiz") {
          const qs = children(it, "question", at, run);
          const st = readQuiz(it.scope.doc.state.get(stateKey(it.scope, el, at)), qs.map((q) => q.p.options!.length));
          const done = st.picks.filter((x) => x !== null).length;
          if (done) {
            one.changed = true;
            const wrong = qs.flatMap((q, i) => (st.picks[i] !== null && st.picks[i] !== rightOption(q.p.options!, q.p.answer) ? [`${q.p.ask} (picked ${q.p.options![st.picks[i]!]!.label})`] : []));
            one.set.push([p.title ?? "Quiz", `${done - wrong.length} of ${done} answered right, ${qs.length} questions${wrong.length ? `; wrong: ${wrong.join("; ")}` : ""}`]);
          }
        } else if (el.tag === "flashcards") {
          const cs = children(it, "flashcard", at, run);
          const st = readCards(it.scope.doc.state.get(stateKey(it.scope, el, at)), cs.length);
          if (st.known.length || st.again.length) {
            one.changed = true;
            const hard = st.again.flatMap((i) => (cs[i] ? [cs[i]!.p.front!] : []));
            one.set.push([p.title ?? "Flashcards", `${st.known.length} of ${cs.length} known${hard.length ? `; had to see again: ${hard.join("; ")}` : ""}`]);
          }
        } else if (el.tag === "stat" || (el.tag === "progress" && p.label)) {
          one.shows.push([p.label ?? "Result", el.tag === "stat" ? String(p.value) : withUnit(p.value as number, p.unit ?? (p.max === undefined ? "%" : undefined))]);
        }
        if (el.kids.length && el.tag !== "checklist" && el.tag !== "quiz" && el.tag !== "flashcards") walk(el.kids, it.scope, at);
      }
    };
    try {
      one.widget = props(s.el, doc.scopes[w]!, run).title ?? "";
      walk(s.el.kids, doc.scopes[w]!, "0");
    } catch {
      // too much to work out: what was found so far
    }
    if (one.set.length) out.push(one);
  }
  return out;
}

/** An answer as plain Markdown, for copying: widgets as they stand now, without tags. `photos`: the pictures of a query. */
export function toMarkdown(segments: Segment[], state: WidgetState, photos: (query: string) => Photo[] = () => []): string {
  const doc = makeDoc(segments, state);
  const code = (lang: string, s: string) => `~~~${lang}\n${s.replace(/^\n+|\s+$/g, "")}\n~~~`;
  const line = (label: string | undefined, value: string, note?: string) => `- ${label ? `${label}: ` : ""}${value}${note ? ` (${note})` : ""}`;
  const table = (head: string[], rows: string[][]) => {
    const cell = (c: string | undefined) => (c ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
    const n = Math.max(head.length, ...rows.map((r) => r.length));
    const row = (r: string[]) => `| ${Array.from({ length: n }, (_, i) => cell(r[i])).join(" | ")} |`;
    return [row(head), `|${" --- |".repeat(n)}`, ...rows.map(row)].join("\n");
  };
  let w = -1;
  const blocks = segments.map((s) => {
    if (s.kind === "md") return s.text.trim();
    if (s.kind === "app") return code("html", s.app.html);
    if (s.kind === "photos") return photosMarkdown(photos(s.tag.query));
    w++;
    const run = new Run(600_000);
    const walk = (kids: WNode[], scope: WScope, path: string): string[] =>
      expand(kids, scope, path, run).flatMap((it): string[] => {
        if (it.k === "text") return [it.md];
        if (it.k === "app") return [code("html", it.app.html)];
        const { el, p } = it;
        const at = it.key.slice(it.scope.prefix.length);
        const inside = () => walk(el.kids, it.scope, at);
        if (specOf(el.tag)!.input) {
          const { value } = inputValue(el, it.scope, stateKey(it.scope, el, at), run);
          const opt = p.options?.find((o) => same(o.value, value));
          return [line(p.label ?? p.name, opt ? opt.label : typeof value === "number" ? withUnit(value, p.unit, p.step) : typeof value === "boolean" ? (value ? "on" : "off") : toText(value, run))];
        }
        switch (el.tag) {
          case "stat": case "row":
            return [line(p.label, p.value === undefined ? "" : String(p.value) + (p.unit ? ` ${p.unit}` : ""), p.note)];
          case "progress":
            return [line(p.label, `${withUnit(p.value as number, p.unit ?? (p.max === undefined ? "%" : undefined))}${p.target !== undefined ? ` → ${withUnit(p.target, p.unit ?? "%")}` : p.max !== undefined ? ` of ${withUnit(p.max, p.unit)}` : ""}`, p.note)];
          case "bars":
            return [...(p.title ? [`**${p.title}**`] : []), ...p.data!.map((b) => line(b.label, b.text ?? (b.low === b.value ? withUnit(b.value, p.unit) : `${withUnit(b.low, p.unit)}–${withUnit(b.value, p.unit)}`)))];
          case "split":
            return [...(p.title ? [`**${p.title}**`] : []), ...p.parts!.map((b) => line(b.label, withUnit(b.value, p.unit)))];
          case "table":
            return [table(Array.isArray(p.columns) ? p.columns : [], p.rows!.map((r) => r.map((c) => c.text)))];
          case "chart": {
            if (p.type === "histogram") {
              const h = binsOf(p.series!.flatMap((x) => x.values), p.bins);
              return [table([p.unit ?? "Range", "Count"], h.map((b) => [`${short(b.from)}–${short(b.to)}`, String(b.n)]))];
            }
            const names = p.labels?.map((o) => o.label) ?? [];
            const n = Math.max(...p.series!.map((x) => x.values.length));
            return [table(["", ...p.series!.map((x) => x.name || "Value")], Array.from({ length: n }, (_, i) => [names[i] ?? String(i + 1), ...p.series!.map((x) => (Number.isFinite(x.values[i]) ? withUnit(x.values[i]!, p.unit) : ""))]))];
          }
          case "checklist": case "timeline": {
            const list = el.tag === "checklist" ? ticks(it.scope, stateKey(it.scope, el, at)) : null;
            const items = expand(el.kids, it.scope, at, run).flatMap((x) => (x.k === "el" && x.el.tag === "item" ? [x] : []));
            return [
              ...(p.title ? [`**${p.title}**`] : []),
              ...items.map((x) => {
                const more = walk(x.el.kids, x.scope, x.key.slice(x.scope.prefix.length)).join(" ").replace(/\n+/g, " ");
                return `- ${list ? (isTicked(list, x.key, x.p.done === true) ? "[x] " : "[ ] ") : ""}${[x.p.time, x.p.title].filter(Boolean).join(" ")}${more ? `${x.p.title || x.p.time ? ": " : ""}${more}` : ""}`;
              }),
            ];
          }
          case "machine": case "graph": case "tree": case "sequence":
            return [code("", el.source)];
          case "plot": {
            // What it shows, in words and numbers.
            const words = describePlot(plotOf(el, it.scope).shapes);
            return [...(p.title ? [`**${p.title}**`] : []), ...words.map((x) => `- ${x.replace(/([*_])/g, "\\$1")}`)];
          }
          case "numberline":
            return [...(p.title ? [`**${p.title}**`] : []), ...readStrips(el.source, it.scope, run).strips.map((x) => `- ${x.label ? `${x.label}: ` : ""}${x.src}, that is ${x.spans.map(spanText).join(" ∪ ")}`)];
          case "formula":
            return [`$$\n${formulaTex(el.source, it.scope, run)}\n$$`];
          case "map": {
            const c = contentOf(p);
            const where = (m: { at: Point; label: string }) => [m.label.replace(/([*_])/g, "\\$1"), `(${short(m.at[0], 5)}, ${short(m.at[1], 5)})`].filter(Boolean).join(" ");
            return [...(p.caption ? [`**${p.caption}**`] : []), ...c.markers.map((m) => `- ${where(m)}`), ...c.circles.map((m) => `- ${withUnit(m.km, "km")} around ${where(m)}`)];
          }
          case "quiz":
            return [
              ...(p.title ? [`**${p.title}**`] : []),
              ...children(it, "question", at, run).map((q, i) => {
                const right = q.p.options![rightOption(q.p.options!, q.p.answer)]?.label;
                const why = q.p.why ?? walk(q.el.kids, q.scope, q.key.slice(q.scope.prefix.length)).join(" ");
                return `${i + 1}. ${q.p.ask}\n${q.p.options!.map((o) => `   - ${o.label}`).join("\n")}${right ? `\n\n   Answer: ${right}${why ? `. ${why}` : ""}` : ""}`;
              }),
            ];
          case "flashcards":
            return [...(p.title ? [`**${p.title}**`] : []), table(["Front", "Back"], children(it, "flashcard", at, run).map((c) => [c.p.front!, c.p.back ?? walk(c.el.kids, c.scope, c.key.slice(c.scope.prefix.length)).join(" ")]))];
          case "box":
            return [`- ${[p.title, p.items?.map((o) => o.label).join(", "), p.count ? `${p.count}×` : ""].filter(Boolean).join(": ")}`, ...inside()];
          case "arrow":
            return [`- ${p.both ? "↕" : "↓"} ${p.label ?? ""}`.trimEnd()];
          case "button":
            return [];
          case "divider":
            return ["---"];
          default:
            return [...(p.title ? [`**${p.title}**`] : []), ...inside()];
        }
      });
    const title = props(s.el, doc.scopes[w]!, run).title;
    const parts = [...(title ? [`**${title}**`] : []), ...walk(s.el.kids, doc.scopes[w]!, "0")];
    // List lines stay together, other parts are paragraphs of their own.
    return parts.reduce((o, x) => (o ? `${o}${o.split("\n").at(-1)!.startsWith("- ") && x.startsWith("- ") ? "\n" : "\n\n"}${x}` : x), "");
  });
  return blocks.filter(Boolean).join("\n\n");
}
