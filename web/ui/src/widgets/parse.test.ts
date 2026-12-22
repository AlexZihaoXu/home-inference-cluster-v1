import { describe, expect, test } from "bun:test";
import { WIDGET_SAMPLES } from "../../../dev/widget-samples.ts";
import { parseAnswer, type El, type Segment, type WNode } from "./parse";
import { describeSet, expand, makeDoc, toMarkdown } from "./resolve";
import { Run } from "./expr";
import { WidgetState } from "./state";
import { widgetSpans, maskWidgets } from "./spans";

const w = (inner: string, final = true) => parseAnswer(`<widget title="T">\n${inner}\n</widget>`, final)[0] as Extract<Segment, { kind: "widget" }>;
const kinds = (text: string, final = true) => parseAnswer(text, final).map((s) => s.kind);
const tags = (kids: WNode[]): string[] => kids.map((k) => (k.k === "el" ? k.tag : k.k));

/** Everything an answer would draw, as data. */
function resolved(text: string, final = true, state = new WidgetState("m", null)) {
  const segs = parseAnswer(text, final);
  const doc = makeDoc(segs, state);
  const run = new Run(600_000);
  let i = 0;
  const go = (el: El, scope: (typeof doc.scopes)[number], path: string): unknown[] =>
    expand(el.kids, scope, path, run).map((it) => (it.k === "el" ? { tag: it.el.tag, p: it.p, kids: go(it.el, it.scope, it.key.slice(it.scope.prefix.length)) } : it.k === "text" ? it.md : "app"));
  return segs.map((s) => (s.kind === "md" ? s.text : s.kind === "app" ? { app: s.app.title } : go(s.el, doc.scopes[i++]!, "0")));
}
const first = (inner: string) => (resolved(`<widget>\n${inner}\n</widget>`)[0] as Array<{ tag: string; p: Record<string, unknown> } | string>);

describe("finding widgets", () => {
  test("Markdown around them stays exactly as it was", () => {
    const a = "Before **this**.\n\n";
    const b = "\n\nAfter `that`.";
    const segs = parseAnswer(`${a}<widget>\n<note>x</note>\n</widget>${b}`, true);
    expect(segs.map((s) => s.kind)).toEqual(["md", "widget", "md"]);
    expect((segs[0] as { text: string }).text).toBe(a);
    expect((segs[2] as { text: string }).text).toBe(b);
  });
  test("no widgets: one piece, the whole text", () => {
    for (const t of ["Plain.", "a < b and c > d", "<div>html</div>", "Use `<widget>` like so", "x\n<table>\n</table>", "<details>\nhi\n</details>"]) expect(parseAnswer(t, true)).toEqual([{ kind: "md", text: t, start: 0, end: t.length }]);
  });
  test("tags in code are code", () => {
    for (const t of ["```html\n<widget title=\"a\">\n<slider/>\n</widget>\n```", "~~~\n<app title=\"x\">\n</app>\n~~~", "- item\n  ```\n  <widget>\n  ```", "````md\n```\n<widget>\n```\n````", "In a line <widget> is a word", "    <widget>"]) expect(kinds(t)).toEqual(["md"]);
  });
  test("a widget right after a code block", () => expect(kinds("```\ncode\n```\n<widget>\n<note>x</note>\n</widget>")).toEqual(["md", "widget"]));
  test("elements without <widget> around them become one", () => {
    const segs = parseAnswer('Here:\n\n<stepper name="a" value={1}/>\n\n{@const b = a * 2}\n\n<stat label="B" value={b}/>\n<note>n</note>\n\nMore text.', true);
    expect(segs.map((s) => s.kind)).toEqual(["md", "widget", "md"]);
    expect(tags((segs[1] as { el: El }).el.kids)).toEqual(["stepper", "const", "stat", "note"]);
  });
  test("an app keeps its HTML untouched", () => {
    const html = "<style>a{b:c}</style>\n<div id=\"x\">{not} <b>an</b> {expression}</div>\n<script>if (a < b) { x = `${y}`; }</script>";
    const s = parseAnswer(`<app title="Game" height={300}>\n${html}\n</app>\nDone.`, true);
    expect(s[0]).toMatchObject({ kind: "app", done: true, app: { title: "Game", height: 300, html } });
    expect(s[1]).toMatchObject({ kind: "md", text: "\nDone." });
  });
  test("a web page in <widget> is an app: the model mixes them up", () => {
    const html = "<style>.a{color:red}</style>\n<div class=\"a\">Hi</div>\n<script>let n = 1;</script>";
    const s = parseAnswer(`Text.\n\n<widget title="Spring">\n${html}\n</widget>\nDone.`, true);
    expect(s.map((x) => x.kind)).toEqual(["md", "app", "md"]);
    expect(s[1]).toMatchObject({ done: true, app: { title: "Spring", html } });
    expect(parseAnswer(`<widget title="S">\n<div>\n<canvas id="c"></canvas>\n</div>\n<script>\nrun()\n</script>\n</widget>`, true)[0]).toMatchObject({ kind: "app", app: { title: "S" } });
    // While it's written it's never a widget first.
    const whole = `<widget title="Spring">\n${html}\n</widget>`;
    for (let i = 1; i < whole.length; i++) for (const p of parseAnswer(whole.slice(0, i), false)) expect(p.kind).toBe("app");
    expect(parseAnswer('<widget title="W">\n<note>About &lt;style> and <b>scripts</b></note>\n</widget>', true)[0]).toMatchObject({ kind: "widget" });
  });
  test("an app in a code block inside its tag", () => expect(parseAnswer("<app title='x'>\n```html\n<p>hi</p>\n```\n</app>", true)[0]).toMatchObject({ app: { html: "<p>hi</p>" } }));
  test("cut off for good: what's there is used", () => {
    expect(parseAnswer("<widget title=\"A\">\n<note>half a", true)[0]).toMatchObject({ kind: "widget", done: false });
    expect(parseAnswer("<app title=\"A\">\n<p>half", true)[0]).toMatchObject({ kind: "app", done: false });
    expect(kinds("text\n<widget title=\"never", true)).toEqual(["md"]);
  });
});

describe("tags and properties", () => {
  test("kinds of values", () => {
    const [el] = first(`<slider name='x' label="From {1 + 1} to \${3}" value={2 + 3} min=1 max="10" unit="$" step={0.5}/>`);
    expect(el).toMatchObject({ tag: "slider", p: { name: "x", label: "From 2 to $3", value: 5, min: 1, max: 10, unit: "$", step: 0.5 } });
  });
  test("quotes and braces inside values", () => {
    expect(first(`<row label="It's {true ? "a" : "b"}" value={"}" + '"' + \`{\${1}}\`}/>`)[0]).toMatchObject({ p: { label: "It's a", value: '}"{1}' } });
    expect(first(`<row label="A > B" value="x/y"/>`)[0]).toMatchObject({ p: { label: "A > B", value: "x/y" } });
  });
  test("a property without a value", () => expect(first(`<arrow both label="x"/>`)[0]).toMatchObject({ p: { both: true } }));
  test("inputs don't need the slash", () => expect(tags(w('<slider name="a" value={1}>\n<row label="b" value={a}>\n</row>').el.kids)).toEqual(["slider", "row"]));
  test("wrong things are dropped, the rest stays", () => {
    const s = w('<slider name="a" value="lots" colour="red" min={0} max={5}/><bogus>text</bogus><stat label="no value"/><chart type="line"/>');
    expect(s.problems.map((p) => p.kind)).toEqual(["prop", "prop", "tag"]);
    const out = first('<slider name="a" value="lots" min={0} max={5}/><bogus>text</bogus><stat label="no value"/>');
    expect(out).toMatchObject([{ tag: "slider", p: { min: 0, max: 5 } }, "text"]);
    expect((out[0] as { p: object }).p).not.toHaveProperty("value");
  });
  test("other names for the same thing", () => {
    expect(first('<metric title="A" value={1}/><toggle name="t" checked={true}/><bar items={[{ name: "x", value: 3 }]}/>')).toMatchObject([
      { tag: "stat", p: { label: "A", value: "1" } }, { tag: "switch", p: { value: true } }, { tag: "bars", p: { data: [{ label: "x", value: 3 }] } },
    ]);
  });
  test("bars: ranges, records, pairs, money as text", () => {
    const data = (src: string) => ((first(`<bars data={${src}}/>`)[0] as { p: { data: unknown } }).p.data as Array<{ label: string; low: number; value: number }>).map((b) => [b.label, b.low, b.value]);
    expect(data('[{label: "a", value: [100, 130]}, {label: "b", value: "$550–$750"}, {label: "c", value: "$1,200"}]')).toEqual([["a", 100, 130], ["b", 550, 750], ["c", 1200, 1200]]);
    expect(data("{ a: 1, b: 2 }")).toEqual([["a", 1, 1], ["b", 2, 2]]);
    expect(data('[["a", 1], ["b", 2]]')).toEqual([["a", 1, 1], ["b", 2, 2]]);
    expect(data('[{label: "bad", value: "n/a"}, {label: "ok", value: 1}]')).toEqual([["ok", 1, 1]]);
  });
  test("series in the shapes models write", () => {
    const s = (src: string) => (first(`<chart series={${src}}/>`)[0] as { p: { series: unknown } }).p.series;
    expect(s("{ A: [1, 2] }")).toEqual([{ name: "A", values: [1, 2] }]);
    expect(s("[1, 2]")).toEqual([{ name: "", values: [1, 2] }]);
    expect(s('[{ name: "A", data: [1, 2] }]')).toEqual([{ name: "A", values: [1, 2] }]);
    expect(s("{ A: 1, B: 2 }")).toEqual([{ name: "", values: [1, 2] }]);
  });
  test("diagram lines are kept as they are", () => {
    const s = w('<graph>\nA[x] --> B{y < 3?}\nB -->|"no"| C\n</graph>');
    expect((s.el.kids[0] as El).source).toBe('\nA[x] --> B{y < 3?}\nB -->|"no"| C\n');
    expect(s.problems).toEqual([]);
  });
});

describe("text, conditions, repeats, names", () => {
  test("text keeps its lines, without the indentation, and escapes values", () => {
    expect(first('    - one\n    - two\n      more')).toEqual(["- one\n- two\n  more"]);
    expect(first('Now {"*_[x](y)"} and ${money(5)}')).toEqual(["Now \\*\\_\\[x\\](y) and $5"]);
    expect(first("a <b>bold</b> word<br/>next")).toEqual(["a **bold** word\n\nnext"]);
  });
  test("if, else if, else", () => {
    const t = (n: number) => first(`{@const n = ${n}}{#if n > 5}big{:else if n > 2}mid{:else}small{/if}`);
    expect([t(9), t(3), t(1)]).toEqual([["big"], ["mid"], ["small"]]);
  });
  test("each: with an index, a pattern, a key, nested, empty", () => {
    expect(first('{#each ["a", "b"] as x, i (x)}{i}{x}{/each}')).toEqual(["0a", "1b"]);
    expect(first('{#each [{n: "a", v: 1}] as { n, v }}{n}={v}{/each}')).toEqual(["a=1"]);
    expect(first("{#each [1, 2] as x}{#each [1, 2] as y}{x * y}{/each}{/each}")).toEqual(["1", "2", "2", "4"]);
    expect(first("{#each [] as x}a{:else}none{/each}")).toEqual(["none"]);
  });
  test("names work in any order, and across the widgets of an answer", () => {
    expect(first('<stat label="t" value={total}/>{@const total = a * 2}<stepper name="a" value={4}/>')[0]).toMatchObject({ p: { value: "8" } });
    expect(resolved('<widget>\n<stepper name="a" value={4}/>\n</widget>\n\ntext\n\n<widget>\n<stat value={a + 1}/>\n</widget>')[2]).toMatchObject([{ p: { value: "5" } }]);
  });
  test("a circle of names stops", () => expect(first("{@const a = b + 1}{@const b = a + 1}<stat value={a}/>")).toMatchObject([{ tag: "stat" }]));
  test("rounds of each keep their own inputs", () => {
    const st = new WidgetState("m", null);
    const text = '<widget>\n{#each ["x", "y"] as n}<stepper name="k" label={n} value={1}/><row label={n} value={k}/>{/each}\n</widget>';
    const names = resolved(text, true, st)[0] as Array<{ p: { value: string } }>;
    expect(names.map((x) => x.p.value) as unknown[]).toEqual([1, "1", 1, "1"]);
    st.set("0.0.1/k", 5);
    expect((resolved(text, true, st)[0] as Array<{ p: { value: string } }>).map((x) => x.p.value) as unknown[]).toEqual([1, "1", 1, "5"]);
  });
  test("unbalanced blocks don't swallow the answer", () => {
    for (const t of ["{#if true}<note>a</note>", "<note>a{/if}</note>", "</note><note>a</note>", "<section title=\"s\"><note>a</note>", "{#each [1] as x}<note>a</note>{/if}"]) {
      const out = parseAnswer(`<widget>\n${t}\n</widget>\n\nAfter.`, true);
      expect(JSON.stringify(out)).toContain('"a"');
      expect(out.at(-1)).toMatchObject({ kind: "md", text: "\n\nAfter." });
    }
  });
});

describe("while it's being written", () => {
  test("nothing shows of an unfinished tag, name or expression", () => {
    for (const cut of ["<", "<w", "<widget", "<widget ti", '<widget title="Ha', "<ap", "<app title='x'"]) expect(parseAnswer(`Hi.\n\n${cut}`, false)).toEqual([{ kind: "md", text: "Hi.\n\n", start: 0, end: 5 }]);
    const open = (inner: string) => JSON.stringify(parseAnswer(`<widget>\n<note>ok</note>\n${inner}`, false)[0]);
    const base = JSON.parse(open("")) as { el: unknown };
    for (const cut of ["<", "</", "<row", "<row label=", '<row label="a', '<row label="a" value={b', '<row label="a" value={"}', "{", "{@const x = ", "{#if a >", "</wid"]) expect((JSON.parse(open(cut)) as { el: unknown }).el).toEqual(base.el);
  });
  for (const s of WIDGET_SAMPLES) {
    test(`every beginning of ${s.key}`, () => {
      const t = s.answer;
      const starts = new Map<number, string>();
      for (let i = 0; i <= t.length; i++) {
        const part = t.slice(0, i);
        const segs = parseAnswer(part, false);
        for (const g of segs) {
          // Pieces keep their place and kind from the moment they appear.
          if (starts.has(g.start)) expect(starts.get(g.start)).toBe(g.kind);
          else starts.set(g.start, g.kind);
          // No tag ever reaches the Markdown.
          if (g.kind === "md" && !s.key.includes("hang")) expect(g.text).not.toMatch(/<\/?(widget|app|row|slider|note|item)\b/);
        }
        if (i % 9 === 0 || i === t.length) resolved(part, false);
        const spans = widgetSpans(part);
        if (i % 50 === 0) expect(maskWidgets(part, spans).length).toBe(part.length);
      }
    });
  }
  test("elements keep their place while more arrives", () => {
    const t = WIDGET_SAMPLES.find((s) => s.key === "/parts")!.answer;
    const keys = (upTo: number) => {
      const segs = parseAnswer(t.slice(0, upTo), false);
      const doc = makeDoc(segs, new WidgetState("m", null));
      let i = 0;
      return segs.flatMap((s) => (s.kind === "widget" ? expand(s.el.kids, doc.scopes[i++]!, "0", new Run(600_000)).map((x) => `${s.start}:${x.key}:${x.k === "el" ? x.el.tag : x.k}`) : []));
    };
    let seen: string[] = [];
    for (let i = 0; i < t.length; i += 13) {
      const now = keys(i).filter((k) => !k.includes("?"));
      expect(now.slice(0, Math.max(0, seen.length - 1))).toEqual(seen.slice(0, Math.max(0, seen.length - 1)));
      seen = now;
    }
  });
});

describe("the samples", () => {
  for (const s of WIDGET_SAMPLES.filter((x) => !/broken|hang/.test(x.key))) {
    test(`${s.key} is read without a problem`, () => {
      expect(parseAnswer(s.answer, true).flatMap((g) => (g.kind === "widget" ? g.problems : []))).toEqual([]);
      expect(parseAnswer(s.answer, true).every((g) => g.kind === "md" || g.done)).toBe(true);
    });
  }
  test("the broken one keeps its text", () => {
    const out = JSON.stringify(resolved(WIDGET_SAMPLES.find((s) => s.key === "/brokenwidget")!.answer));
    for (const x of ["Still fine", "Text in an unknown tag stays.", "A tone that doesn't exist.", "After the widget that was never closed."]) expect(out).toContain(x);
    expect(out).not.toContain("Never shown");
  });
  test("random damage never throws", () => {
    let seed = 3;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    for (let k = 0; k < 1500; k++) {
      let t = WIDGET_SAMPLES[next(WIDGET_SAMPLES.length)]!.answer.slice(0, 3000);
      for (let j = 0; j < 4; j++) {
        const at = next(t.length);
        t = next(2) ? t.slice(0, at) + t.slice(at + next(30)) : t.slice(0, at) + ["{", "}", "<", ">", '"', "</", "/>", "{/if}", "{#each", "<widget>", "</widget>", "`"][next(12)] + t.slice(at);
      }
      resolved(t, next(2) === 0);
    }
  });
  test("a huge or deeply nested widget is cut, not fatal", () => {
    resolved(`<widget>\n${"<section title=\"a\">".repeat(3000)}x\n</widget>`);
    resolved(`<widget>\n${"{#if true}".repeat(3000)}x\n</widget>`);
    resolved(`<widget>\n${'<row label="a" value={1}/>'.repeat(9000)}\n</widget>`);
    resolved(`<widget>\n${"{#each range(1, 200) as x}".repeat(6)}{x}\n</widget>`);
  });
});

test("describeSet: a changed widget with all its inputs and results", () => {
  const segs = parseAnswer(WIDGET_SAMPLES.find((s) => s.key === "/grade")!.answer, true);
  const st = new WidgetState("m", null);
  expect(describeSet(segs, st)).toEqual([]);
  st.set("ll", 75);
  st.set("mc", 30);
  const [v] = describeSet(segs, st);
  expect(v).toMatchObject({ widget: "ECE 351 final exam", changed: true });
  expect(v!.set).toEqual([["Multiple choice", "30%"], ["Grammars and parsing", "50%"], ["Regex and automata", "50%"], ["LL(1) proof", "75%"], ["Optimization and dataflow", "50%"], ["GC and visitor", "50%"]]);
  expect(v!.shows[0]).toEqual(["Predicted final exam grade", "49.9%"]); // 5.1 + 7.5 + 6.5 + 9.75 + 14.5 + 6.5 = 49.85
});

test("citations stay in text and never show in labels or values", () => {
  const text = 'Up a lot [S3].\n\n<widget title="RAM [S1]">\n<bars unit="$" data={[{label: "Now [S1]", value: 650}]}/>\n<row label="Now [S3, S5]" value="$650 [S3]"/>\n<note>From shops [S3, S5] and {"[S9]"}.</note>\nPlain [S2] text\n</widget>\n\n[S3]';
  const out = resolved(text) as [string, Array<{ p: Record<string, string>; kids: string[] }>, string];
  expect(out[0]).toContain("[S3]");
  expect(out[1][0]!.p.data as unknown).toMatchObject([{ label: "Now" }]);
  expect(out[1][1]!.p).toEqual({ label: "Now", value: "$650" });
  expect(out[1][2]!.kids[0]).toBe("From shops [S3, S5] and \\[S9\\]."); // a value isn't a citation
  expect(out[1][3] as unknown).toBe("Plain [S2] text");
  expect(out[2]).toContain("[S3]");
});

describe("copied as plain Markdown", () => {
  const copy = (key: string, state = new WidgetState("m", null)) => toMarkdown(parseAnswer(WIDGET_SAMPLES.find((s) => s.key === key)!.answer, true), state);
  test("no tags, the current values, every sample", () => {
    for (const s of WIDGET_SAMPLES) if (!/hang|game|clipboard/.test(s.key)) expect(copy(s.key)).not.toMatch(/<\/?(widget|row|slider|note|item|machine|graph|tree)\b|\{[#@/]/);
    const st = new WidgetState("m", null);
    st.set("guests", 10);
    st.set("#0.4", ["+0.4.0"]);
    const t = copy("/widget", st);
    expect(t).toContain("**Sunday lamb roast**\n\n- People: 10\n- Leg of lamb: 4.0 kg");
    expect(t).toContain("- [x] 15:45 Prep the lamb: Rub with olive oil");
    expect(t).toContain("- [ ] 16:15 Roast the lamb");
  });
  test("numbers as lists and tables, drawings as their lines", () => {
    expect(copy("/bars")).toContain("**Token generation (tokens/s)**\n\n- Strata: 41.6\n- llama.cpp: 9.1");
    expect(copy("/bars")).toContain("- Summer 2025: $100–$130");
    expect(copy("/chart")).toContain("| Rent | $1,450 | $1,450 |");
    expect(copy("/machine")).toContain("~~~\nq0 -> q0: a, b");
  });
  test("without widgets it's the text itself", () => expect(toMarkdown(parseAnswer("a\n\n**b**", true), new WidgetState("m", null))).toBe("a\n\n**b**"));
});
