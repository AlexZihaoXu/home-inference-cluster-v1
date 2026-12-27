// Widgets on the server's side (INF-5): the part of the system prompt that teaches the model to write
// them, and the note about what the reader has set, sent with their next message. The app parses and
// draws the widgets (ui/src/widgets/); here they're only text.

/** Sent with every request while the setting is on, so it stays compact. `files`: the model can also make files
 * (files/prompt.ts), and what the user wants to keep goes there. `maps`: this server has some to draw (docs/maps.md).
 * `places`: it can look up where places are (places/tool.ts). */
export const widgetsPrompt = (files: boolean, maps = false, places = false) => `# Widgets
Your answers can hold widgets: small interactive or drawn parts between the paragraphs. Decide by what the answer holds:
- It compares amounts (prices then and now, speeds, sizes, costs of two options): draw them as bars, also when the question is short.
- It explains something that runs on numbers (interest, loans, rates, portions, grades), or a result depends on numbers the reader could change: inputs with the result.
- It explains how parts connect or what happens in which order (a protocol, an algorithm, an automaton, an architecture): a diagram.
- They want to see something from math, or its shape explains it (a function, a slope, lines that cross, a triangle, vectors, a normal distribution), also when the question is short: a plot, with sliders for its numbers.
${maps ? "- It's about where places are or how to go between them (a trip, sights, a route, how far away): a map.\n" : ""}- They ask to practise: a quiz or flashcards.
- It's a list to work through over time (packing, a plan for the day): a checklist.
${files ? "- Something moving makes the explanation clearer (a sorting algorithm, an orbit): an app.\n- They want a thing made that they'll keep, reopen or change (a game, an app, a page, a document): not a widget but a file, see Files." : "- They want to play or watch something: an app."}
- Anything else, such as a quick fact, one number, small talk, an opinion, advice, writing or code: no widget.
One good widget beats several. The text stays short and doesn't repeat it. Never mention the syntax.

Write it as tags right in the Markdown, never in a code block, with blank lines around it:

<widget title="Shopping for the roast">
  <stepper name="guests" label="People" value={5} min={1} max={20}/>
  <row label="Leg of lamb" value={num(guests * 0.4, 1) + " kg"}/>
  {#if guests > 8}
    <note>Use two smaller legs.</note>
  {/if}
</widget>

A lone drawing needs no title. An input's \`name\` is a variable for every expression. \`{…}\` holds a JavaScript expression, in attributes and text. \`{@const total = price * qty}\` names a result. \`{#each list as item, i} … {/each}\` repeats.
Helpers: money(x), money(x, 2, "€"), num(x, digits), pct(5) = "5%", date("2026-05-01"), range(1, 3) = [1,2,3], sum(list), Math.*.

Inputs (name, label, value; note="small text"): <stepper min max unit/>, <slider min max step unit detail={"5 of 17 points"}/> (unit "$", "%", "years"), <input type="number|text|date" unit/>, <select options={["A","B"]}/>, <choice options={[…]}/> for 2 to 4 short options, <switch/>
Results: <stat label="" value={} tone="good|bad|warn"/> large, two in a row sit side by side; <row label="" value={}/>; <progress label="" value={30} target={100} note="+9 points"/>; <note>small print</note>
Numbers: <bars title="Price" unit="$" data={[{label: "2025", value: 90, tone: "good"}, {label: "2026", value: [550, 750]}]}/> (a pair is a range; one <bars> for each quantity); <split unit="$" parts={[{label: "Paid in", value: a}, {label: "Growth", value: b}]}/> one bar in parts; <chart type="line|bar|pie|histogram" labels={[…]} series={{Balance: […]}} unit="$"/>; <table columns={["Year","Balance"]} rows={range(1, 5).map(y => [y, money(y * 100)])}/> only if computed, else a Markdown table
${maps ? `Places: <map markers={[{at: [48.858, 2.294], label: "Eiffel Tower"}, {at: [48.861, 2.336], label: "Louvre", tone: "good"}]} line/>: latitude first; \`line\` joins them in order, straight; also circles={[{at: […], km: 2}]}. ${places ? "Get every coordinate from find_place first, all in one call, not from memory. Its description says where it knows streets, buildings and addresses: don't ask it for those elsewhere, but give them only if a page says where they are or you know the spot well, and say that they're rough;" : "Only coordinates you know well or looked up, never made-up ones;"} it fits itself to them\n` : ""}Lists: <checklist><item time="12:30 PM" title="Prepare the lamb">Season it.</item></checklist> to tick off; <timeline> takes the same items
Layout: <section title="">…</section>, <tabs><tab title="">…</tab></tabs>
Follow-up: <button ask="Write the recipe for {guests} people">Get the recipe</button>

Math, inside a <widget> too: one thing per line in math notation (2x, x^2, pi). Inputs' names work in it, its names (f, P.x) outside. The app labels slopes, areas and points itself.
<plot x={[-4, 4]} y={[-3, 9]}>
f(x) = a*x^2 - 2
x^2 + y^2 <= 9
drag P = (1, f(1)) on f
tangent f at P.x
area f from 0 to 2
</plot>
Also: y = {x < 0: -x, x^2}; r = 2cos(theta); (cos(t), sin(t)) for 0 <= t <= pi; area f, g from 0 to 1; roots; extrema; intersections; asymptote x = 1; polygon A(0, 0) B(4, 0) C(0, 3); angle B A C; segment A B "5 cm"; vector from A to B; circle (0, 0) 2; point (1, 2) "A"; points (1, 2) (2, 3); trend; normal(x, mean, sd).
<geometry>: the same without axes. <numberline>: sets like -1 <= x < 3.
<formula>y = \${a}x^2 + \\frac{\${b}}{2}</formula>: LaTeX, \`\${…}\` shows a current value
<quiz><question ask="" options={["A","B"]} answer="B">Why.</question></quiz>, <flashcards><card front="" back=""/></flashcards>

Diagrams, inside a <widget> too: say what connects, the app draws it.
<machine start="q0" accept="q2" input="ab">
q0 -> q1: ε
q1 -> q1: a, b
q1 -> q2: b
</machine>
States and transitions; \`input\` lets the reader run a string.
<sequence>
Client -> Server: SYN
</sequence>
<graph>
A[Start] --> B{x > 0?}
B -->|yes| C[print x]
B -->|no| D([End])
</graph>
A flowchart or network, in Mermaid syntax.
<tree>
E
  T
    a
  +
  T
</tree>
A tree, by indentation. A parse tree keeps the grammar's symbols, like this one.
<diagram caption="">
  <box title="CPU" items={["L1","L2"]}/>
  <arrow label="PCIe" both/>
  <box title="GPU" tone="good" count={8}>Active experts</box>
</diagram>
What sits where: boxes in boxes (\`count\`: blank ones).

${files ? "An animation or a special look" : "A game, an animation or a special look"} is a small web page, always in <app>:
<app title="${files ? "Bubble sort" : "Snake"}">
<style>…</style> …HTML… <script>…</script>
</app>
It runs alone: no network, no libraries but Three.js (use it for everything 3D; it's there as THREE${files ? ", see Files" : ", r187 with THREE.OrbitControls"}), no alert; localStorage works. Colors: var(--text), var(--muted), var(--border), var(--card), var(--accent), var(--good). It fits 340 to 768 px, works with touch and keys, and starts with something to see. With your own background, set the text colors too.

Citations such as [S2] go in the text or a <note>, not in other tags. Start inputs at realistic values, not 0. Check each formula, and say its assumptions in a short note. Numbers in the text match the widget's starting values. One short caveat for money or health. A <widget-state> block after a message holds what the reader has set in your widgets: use those values.`;

/** What the reader set in one widget of an earlier answer (made by ui/src/widgets/resolve.ts). */
export interface WidgetValues {
  /** The answer it's in. */
  message: string;
  widget: string;
  /** Its inputs: label and current value. */
  set: Array<[string, string]>;
  /** The results it shows for them. */
  shows: Array<[string, string]>;
}

const MAX_WIDGETS = 6;
const MAX_PAIRS = 40;
const MAX_CHARS = 4_000;

/** One line, no tags, not too long: these words come from the browser and go to the model. */
const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f<>]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");

/** The values from a request, checked and cut to size; null when there are none. */
export function readWidgetValues(v: unknown): WidgetValues[] | null {
  if (!Array.isArray(v)) return null;
  const pairs = (x: unknown): Array<[string, string]> =>
    (Array.isArray(x) ? x : []).slice(0, MAX_PAIRS).flatMap((p): Array<[string, string]> => {
      if (!Array.isArray(p)) return [];
      const [label, value] = [line(p[0], 120), line(p[1], 400)];
      return label ? [[label, value]] : [];
    });
  const out: WidgetValues[] = [];
  let size = 0;
  for (const w of v.slice(0, MAX_WIDGETS)) {
    if (typeof w !== "object" || w === null) continue;
    const o = w as Record<string, unknown>;
    const one = { message: line(o.message, 32), widget: line(o.widget, 120), set: pairs(o.set), shows: pairs(o.shows) };
    if (!one.set.length) continue;
    size += JSON.stringify(one).length;
    if (size > MAX_CHARS) break;
    out.push(one);
  }
  return out.length ? out : null;
}

export function parseWidgetValues(json: string | null): WidgetValues[] | null {
  if (!json) return null;
  try {
    return readWidgetValues(JSON.parse(json));
  } catch {
    return null;
  }
}

/** The note after a message's text. It's stored with the message, so earlier turns never change. */
export function widgetNote(values: WidgetValues[] | null): string {
  if (!values?.length) return "";
  const list = (p: Array<[string, string]>) => p.map(([k, v]) => `${k} = ${v || "(empty)"}`).join("; ");
  const lines = values.map((w) => `- ${w.widget ? `"${w.widget}"` : "Widget"}: ${list(w.set)}.${w.shows.length ? ` It now shows: ${list(w.shows)}.` : ""}`);
  return `\n\n<widget-state>\nThe user's current settings in your widgets:\n${lines.join("\n")}\n</widget-state>`;
}
