// The widget catalog (INF-5): every tag the model may use, its properties and their types. The parser
// checks answers against it, and nothing that isn't here is drawn. The system prompt
// (server/src/widgets.ts) describes the same tags.

import { isRecord, record, toNumber, toText, type Rec, type Run, type Value } from "./expr";
import { readCircles, readMarkers, readPoint, readWay } from "./map/places";

export type PropType =
  | "text" // a string; numbers become text
  | "number"
  | "bool"
  | "name" // a plain string that names a variable
  | "options" // a list of texts, or of { label, value }
  | "columns" // a list of texts, or of { label } / { title }
  | "rows" // a list of lists (or of records, in column order)
  | "parts" // a list of { label, value }, or a record of numbers
  | "bars" // like parts, and a value may be a range [low, high]
  | "series" // a record of number lists, a list of { name, values }, or one list of numbers
  | "range" // two numbers, or a text such as "-5..5" (readRange in plot.ts)
  | "markers" // places on a map: { at, label, tone }, or only where (map/places.ts)
  | "circles" // the same with { km }
  | "way" // yes: through the markers; or a list of points
  | "point" // latitude and longitude
  | "any"
  | readonly string[]; // one of these words

export interface TagSpec {
  props: Record<string, PropType>;
  /** Other names the model may write for a property. */
  also?: Record<string, string>;
  /** Without these the element shows nothing. */
  needs?: readonly string[];
  /** Never has content: `<slider …>` without the slash is complete too. */
  single?: boolean;
  /** Its content is its own notation, not tags (lines of a graph). */
  raw?: boolean;
  /** An input: holds a value under its `name`. */
  input?: boolean;
}

const TONES = ["info", "warn", "good", "bad", "muted"] as const;
export type Tone = (typeof TONES)[number];

const INPUT = { name: "name", label: "text", note: "text" } as const;

export const CATALOG: Record<string, TagSpec> = {
  widget: { props: { title: "text" }, also: { label: "title", name: "title" } },
  section: { props: { title: "text", note: "text" }, also: { label: "title", heading: "title" } },
  grid: { props: { columns: "number" }, also: { cols: "columns" } },
  tabs: { props: { name: "name" } },
  tab: { props: { title: "text" }, also: { label: "title", name: "title" } },
  stat: { props: { label: "text", value: "text", note: "text", unit: "text", tone: TONES }, also: { title: "label", caption: "note" }, needs: ["value"], single: true },
  row: { props: { label: "text", value: "text", note: "text", unit: "text", tone: TONES }, also: { title: "label" }, needs: ["label"], single: true },
  note: { props: { tone: TONES, title: "text" }, also: { type: "tone", variant: "tone" } },
  divider: { props: {}, single: true },

  stepper: { props: { ...INPUT, value: "number", min: "number", max: "number", step: "number", unit: "text", detail: "text" }, input: true, single: true },
  slider: { props: { ...INPUT, value: "number", min: "number", max: "number", step: "number", unit: "text", detail: "text" }, input: true, single: true },
  input: { props: { ...INPUT, value: "any", type: ["text", "number", "date"], unit: "text", min: "number", max: "number", step: "number", placeholder: "text" }, input: true, single: true },
  select: { props: { ...INPUT, value: "any", options: "options" }, needs: ["options"], input: true, single: true },
  choice: { props: { ...INPUT, value: "any", options: "options" }, needs: ["options"], input: true, single: true },
  switch: { props: { ...INPUT, value: "bool" }, also: { checked: "value" }, input: true, single: true },

  checklist: { props: { title: "text", name: "name" }, also: { label: "title" } },
  timeline: { props: { title: "text" }, also: { label: "title" } },
  item: { props: { time: "text", title: "text", done: "bool" }, also: { label: "title", name: "title", when: "time", date: "time", checked: "done" } },

  table: { props: { columns: "columns", rows: "rows", title: "text" }, also: { headers: "columns", header: "columns", data: "rows", label: "title" }, needs: ["rows"], single: true },
  bars: { props: { data: "bars", unit: "text", title: "text", max: "number" }, also: { bars: "data", items: "data", parts: "data", label: "title" }, needs: ["data"], single: true },
  split: { props: { parts: "parts", unit: "text", title: "text" }, also: { data: "parts", segments: "parts", items: "parts", label: "title" }, needs: ["parts"], single: true },
  progress: { props: { label: "text", value: "number", target: "number", max: "number", unit: "text", note: "text", tone: TONES }, also: { title: "label" }, needs: ["value"], single: true },
  chart: { props: { type: ["line", "bar", "pie", "histogram"], bins: "number", labels: "options", series: "series", unit: "text", title: "text" }, also: { x: "labels", data: "series", values: "series", label: "title" }, needs: ["series"], single: true },
  button: { props: { ask: "text", label: "text" }, also: { prompt: "ask", text: "label" } },

  plot: {
    props: { title: "text", x: "range", y: "range", xlabel: "text", ylabel: "text", axes: "bool", equal: "bool" },
    also: { label: "title", caption: "title", xrange: "x", yrange: "y", xRange: "x", yRange: "y", domain: "x", range: "y", xlim: "x", ylim: "y", xLabel: "xlabel", yLabel: "ylabel", axis: "axes" },
    raw: true,
  },
  numberline: { props: { title: "text", x: "range", min: "number", max: "number" }, also: { label: "title", caption: "title", from: "min", to: "max", range: "x" }, raw: true },
  formula: { props: { title: "text" }, also: { label: "title", caption: "title" }, raw: true },
  quiz: { props: { title: "text", name: "name" }, also: { label: "title" } },
  question: { props: { ask: "text", options: "options", answer: "text", why: "text" }, also: { question: "ask", text: "ask", q: "ask", title: "ask", label: "ask", prompt: "ask", choices: "options", correct: "answer", explanation: "why" }, needs: ["ask", "options"] },
  flashcards: { props: { title: "text", name: "name" }, also: { label: "title" } },
  flashcard: { props: { front: "text", back: "text" }, also: { question: "front", term: "front", q: "front", answer: "back", definition: "back", a: "back" }, needs: ["front"] },

  machine: { props: { start: "text", accept: "text", input: "text", title: "text" }, also: { final: "accept", accepting: "accept", initial: "start", caption: "title", label: "title" }, raw: true },
  graph: { props: { direction: ["down", "right"], title: "text" }, also: { dir: "direction", caption: "title", label: "title" }, raw: true },
  sequence: { props: { title: "text" }, also: { caption: "title", label: "title" }, raw: true },
  tree: { props: { title: "text" }, also: { caption: "title", label: "title" }, raw: true },
  diagram: { props: { caption: "text" }, also: { title: "caption", label: "caption" } },
  box: { props: { title: "text", tone: TONES, items: "options", count: "number", columns: "number" }, also: { label: "title", name: "title" } },
  arrow: { props: { label: "text", both: "bool", tone: TONES }, also: { title: "label", bidirectional: "both" } },

  map: {
    props: { caption: "text", markers: "markers", line: "way", circles: "circles", center: "point", zoom: "number" },
    also: { title: "caption", label: "caption", points: "markers", places: "markers", pins: "markers", marker: "markers", data: "markers", route: "line", path: "line", lines: "line", circle: "circles", centre: "center", at: "center" },
    single: true,
  },
};

/** Tags the model may write out of habit → ours, with fixed properties. */
export const ALIASES: Record<string, { tag: string; props?: Record<string, string> }> = {
  card: { tag: "section" }, group: { tag: "section" }, columns: { tag: "grid" }, hr: { tag: "divider" }, separator: { tag: "divider" },
  metric: { tag: "stat" }, kpi: { tag: "stat" }, number: { tag: "input", props: { type: "number" } }, date: { tag: "input", props: { type: "date" } },
  textarea: { tag: "input" }, radio: { tag: "choice" }, segmented: { tag: "choice" }, toggle: { tag: "switch" }, checkbox: { tag: "switch" },
  callout: { tag: "note", props: { tone: "info" } }, alert: { tag: "note", props: { tone: "warn" } }, steps: { tag: "timeline" }, step: { tag: "item" }, li: { tag: "item" },
  plane: { tag: "plot" }, coordinates: { tag: "plot" }, cartesian: { tag: "plot" }, axes: { tag: "plot" }, function: { tag: "plot" }, functionplot: { tag: "plot" }, mathgraph: { tag: "plot" }, desmos: { tag: "plot" }, scatter: { tag: "plot" },
  geometry: { tag: "plot", props: { axes: "false" } }, "number-line": { tag: "numberline" }, interval: { tag: "numberline" }, equation: { tag: "formula" }, math: { tag: "formula" }, latex: { tag: "formula" }, katex: { tag: "formula" },
  bar: { tag: "bars" }, flowchart: { tag: "graph" }, sequencediagram: { tag: "sequence" }, statemachine: { tag: "machine" }, automaton: { tag: "machine" }, fsm: { tag: "machine" }, dfa: { tag: "machine" }, nfa: { tag: "machine" },
};

/** Names only a widget would use: on a line of their own they start one even without <widget>. */
export const BARE = new Set(["tabs", "stat", "stepper", "slider", "choice", "checklist", "timeline", "chart", "bars", "split", "progress", "machine", "graph", "tree", "sequence", "diagram", "plot", "geometry", "numberline", "formula", "quiz", "flashcards", "map"]);

export const specOf = (tag: string): TagSpec | undefined => (Object.hasOwn(CATALOG, tag) ? CATALOG[tag] : undefined);

export interface Option {
  label: string;
  value: Value;
}
export interface Part {
  label: string;
  value: number;
  tone: Tone | null;
}
export interface Bar extends Part {
  /** The lower end of a range; the same as `value` for a single number. */
  low: number;
  /** What the model wants shown instead of the number. */
  text: string | null;
}
export interface Series {
  name: string;
  values: number[];
}
/** A table cell: its text, and a colour with a meaning. */
export interface Cell {
  text: string;
  tone: Tone | null;
}

/** A citation ("[S2]", "[S2, S5]"): it becomes a chip in text; a label or a value can't hold one. */
export const CITE = /\s*\[S\d{1,6}(?:\s*[,;]\s*S\d{1,6})*\](?!\()/g;
const name = (v: Value, run: Run) => toText(v, run).replace(CITE, "");

const field = (r: Rec, ...keys: string[]): Value => {
  for (const k of keys) if (Object.hasOwn(r, k)) return r[k];
  return undefined;
};

/** "1,200", "$5" and "20%" as numbers; NaN when it isn't one. */
export function looseNumber(v: Value): number {
  if (typeof v !== "string") return typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : NaN;
  const s = v.replace(/[,\s_]/g, "").replace(/^[−–]/, "-").replace(/^(-?)[$€£¥₹]/, "$1").replace(/%$/, "");
  return s === "" ? NaN : Number(s);
}

const TONE_WORDS: Record<string, Tone> = {
  warning: "warn", caution: "warn", medium: "warn", orange: "warn", yellow: "warn", danger: "bad", error: "bad", negative: "bad", red: "bad",
  success: "good", positive: "good", green: "good", tip: "info", blue: "info", accent: "info", primary: "info", neutral: "muted", gray: "muted", grey: "muted", default: "muted",
};
const WORDS: Record<string, string> = { ...TONE_WORDS, area: "line", column: "bar", donut: "pie", doughnut: "pie", tel: "text", string: "text", td: "down", tb: "down", vertical: "down", lr: "right", horizontal: "right" };

export function toneOf(v: Value): Tone | null {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return (TONES as readonly string[]).includes(s) ? (s as Tone) : Object.hasOwn(TONE_WORDS, s) ? TONE_WORDS[s]! : null;
}

/** `v` as the property's type, or undefined when it can't be. */
export function coerce(type: PropType, v: Value, run: Run): unknown {
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(type)) {
    const s = toText(v, run).toLowerCase().trim();
    if (type.includes(s)) return s;
    return Object.hasOwn(WORDS, s) && type.includes(WORDS[s]!) ? WORDS[s] : undefined;
  }
  const entries = (x: Value): Rec[] => {
    // A record of numbers, a list of records or pairs, or a list of numbers.
    if (isRecord(x)) return Object.entries(x).map(([k, y]) => (isRecord(y) ? record([["label", k], ...Object.entries(y)]) : record([["label", k], ["value", y]])));
    if (!Array.isArray(x)) return [];
    return x.map((y) => (isRecord(y) ? y : Array.isArray(y) ? record([["label", y[0]], ["value", y.length > 2 ? y.slice(1) : y[1]]]) : record([["value", y]])));
  };
  switch (type) {
    case "text":
      if (Array.isArray(v)) return v.map((x) => toText(x, run)).join(", ");
      return typeof v === "object" ? undefined : toText(v, run);
    case "name":
      return typeof v === "string" && v.trim() ? v.trim().slice(0, 60) : undefined;
    case "number": {
      const n = looseNumber(v);
      return Number.isFinite(n) ? n : undefined;
    }
    case "bool":
      return typeof v === "string" ? !/^(false|no|off|0|)$/i.test(v.trim()) : !!v;
    case "range":
      return typeof v === "object" && !Array.isArray(v) ? undefined : v;
    case "any":
      return typeof v === "object" ? undefined : v;
    case "markers":
      return readMarkers(v, run, toneOf);
    case "circles":
      return readCircles(v, run, toneOf, looseNumber);
    case "way":
      return readWay(v, run);
    case "point":
      return { at: readPoint(v) };
    case "options": {
      const list = typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : isRecord(v) ? Object.entries(v).map(([k, x]) => record([["value", k], ["label", x]])) : Array.isArray(v) ? v : null;
      if (!list || list.length === 0) return undefined;
      return list.slice(0, 1000).flatMap((x): Option[] => {
        run.spend();
        if (Array.isArray(x)) return [{ value: x[0], label: name(x[1] ?? x[0], run) }];
        if (isRecord(x)) {
          const value = field(x, "value", "id", "key", "label", "name", "title");
          return value === undefined ? [] : [{ value, label: name(field(x, "label", "name", "title", "text", "value"), run) }];
        }
        return [{ value: x, label: name(x, run) }];
      });
    }
    case "columns": {
      const list = typeof v === "string" ? v.split(/[,|]/).map((s) => s.trim()) : Array.isArray(v) ? v : null;
      return list?.slice(0, 20).map((x) => (isRecord(x) ? name(field(x, "label", "title", "header", "name", "key"), run) : name(x, run)));
    }
    case "rows": {
      if (!Array.isArray(v)) return undefined;
      const cell = (c: Value): Cell =>
        isRecord(c) ? { text: toText(field(c, "text", "value", "label"), run), tone: toneOf(field(c, "tone", "color")) } : { text: toText(c, run), tone: null };
      return v.slice(0, 500).map((r) => (Array.isArray(r) ? r : isRecord(r) ? Object.values(r) : [r]).slice(0, 20).map(cell));
    }
    case "parts": {
      const ok = entries(v).slice(0, 12)
        .map((x): Part => ({ label: name(field(x, "label", "name", "title"), run), value: Math.max(0, looseNumber(field(x, "value", "amount", "size"))), tone: toneOf(field(x, "tone", "color")) }))
        .filter((p) => Number.isFinite(p.value));
      return ok.length ? ok : undefined;
    }
    case "bars": {
      const ok = entries(v).slice(0, 30).flatMap((x): Bar[] => {
        const raw = field(x, "value", "range", "amount", "values");
        const range = typeof raw === "string" ? /^([^–—]*\d)\s*[–—-]\s*(\D?\s*\d.*)$/.exec(raw) : null;
        const pair = Array.isArray(raw) ? raw : range ? [range[1]!, range[2]!] : null;
        const nums = (pair ?? [raw]).map(looseNumber);
        const low0 = looseNumber(field(x, "low", "min", "from"));
        const high0 = looseNumber(field(x, "high", "max", "to"));
        if (!nums.every(Number.isFinite) && !(Number.isFinite(low0) && Number.isFinite(high0))) return [];
        const all = nums.every(Number.isFinite) ? nums : [low0, high0];
        const text = field(x, "text", "display");
        return [{ label: name(field(x, "label", "name", "title"), run), low: Math.min(...all), value: Math.max(...all), tone: toneOf(field(x, "tone", "color")), text: text === undefined ? null : toText(text, run) }];
      });
      return ok.length ? ok : undefined;
    }
    case "series": {
      const nums = (x: Value): number[] => (Array.isArray(x) ? x.slice(0, 1000).map((y) => (isRecord(y) ? looseNumber(field(y, "y", "value")) : Array.isArray(y) ? looseNumber(y[1]) : looseNumber(y))) : []);
      let out: Series[];
      if (Array.isArray(v)) {
        out = v.some((x) => isRecord(x) && ["values", "data"].some((k) => Object.hasOwn(x, k)))
          ? v.filter(isRecord).map((x) => ({ name: name(field(x, "name", "label", "title"), run), values: nums(field(x, "values", "data")) }))
          : [{ name: "", values: nums(v) }];
      } else if (isRecord(v)) {
        const flat = Object.values(v).every((x) => typeof x === "number");
        out = flat ? [{ name: "", values: Object.values(v).map((x) => toNumber(x)) }] : Object.entries(v).map(([k, x]) => ({ name: k, values: nums(x) }));
      } else return undefined;
      out = out.slice(0, 6).filter((s) => s.values.some(Number.isFinite));
      return out.length ? out : undefined;
    }
  }
  return undefined;
}
