// Very long replies for the mock node, to see that the page stays quick: "/big-code", "/big-list", … in a message.
// "size=50" sets the length in thousands of characters (default 200), "live=3000" how many characters at the end are
// written at the normal speed (what comes before arrives at once; "live=0": everything at once). "think" in the
// message puts the text into the thinking instead.

export const LONG_KINDS = ["think", "paras", "code", "list", "nested", "table", "wall", "math", "widgets", "notes", "quote", "mix"] as const;
export type LongKind = (typeof LONG_KINDS)[number];

/** The same numbers every time. */
function random(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

const WORDS =
  "the a of and to in is that it for on with as this by from or an be are at which one more when each part time value small large order point first last then also only over under between because while after before system model reader number result example network memory window letter simple steady quiet useful common early later short exact broken finished".split(" ");

type Rand = () => number;
const pick = <T>(r: Rand, list: readonly T[]) => list[Math.floor(r() * list.length)]!;
const words = (r: Rand, n: number) => Array.from({ length: n }, () => pick(r, WORDS)).join(" ");
const sentence = (r: Rand) => {
  const s = words(r, 6 + Math.floor(r() * 14));
  return s[0]!.toUpperCase() + s.slice(1) + pick(r, [".", ".", ".", "?", ", so it stays."]);
};
const rich = (r: Rand) => {
  const s = sentence(r);
  const k = r();
  if (k < 0.12) return `${s} **${words(r, 2)}** ${words(r, 4)}.`;
  if (k < 0.22) return `${s} The \`${words(r, 1)}_${words(r, 1)}\` ${words(r, 3)}.`;
  if (k < 0.28) return `${s} See [${words(r, 3)}](https://example.org/${words(r, 1)}).`;
  if (k < 0.34) return `*${words(r, 3)}* ${s}`;
  return s;
};
const para = (r: Rand, n = 2 + Math.floor(r() * 5)) => Array.from({ length: n }, () => rich(r)).join(" ");

const TICKS = "`".repeat(3);
const codeLine = (r: Rand, i: number) =>
  pick(r, [
    () => `  const ${words(r, 1)}${i} = compute(${i}, "${words(r, 2)}"); // ${words(r, 4)}`,
    () => `  if (${words(r, 1)}${i % 97} > ${i} && isReady(state)) {`,
    () => `    return { id: ${i}, name: "item ${words(r, 1)}", ok: true };`,
    () => "  }",
    () => "",
    () => `  for (let i = 0; i < ${i}; i++) total += values[i] * ${(r() * 9).toFixed(2)};`,
    () => `  /* ${words(r, 7)} */`,
  ])();

const fence = (r: Rand, lines: number, lang = "ts", indent = "") =>
  [indent + TICKS + lang, ...Array.from({ length: lines }, (_, i) => (indent + codeLine(r, i)).trimEnd()), indent + TICKS].join("\n");

const FORMULAS = [String.raw`\frac{a_{1}^2 + b}{\sqrt{c}}`, String.raw`\sum_{i=1}^{n} x_i^2`, String.raw`e^{i\pi} + 1 = 0`, String.raw`\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}`, String.raw`O(n \log n)`];

/** Pieces until the text is `size` characters long. */
function until(size: number, piece: (i: number) => string, glue: string): string {
  const out: string[] = [];
  for (let n = 0, i = 0; n < size; i++) {
    const p = piece(i);
    out.push(p);
    n += p.length + glue.length;
  }
  return out.join(glue);
}

const list = (r: Rand, n: number, mark: (i: number) => string) => Array.from({ length: n }, (_, i) => `${mark(i)} ${rich(r)}`).join("\n");

/** A bit of everything, in turn. */
function block(r: Rand, i: number): string {
  const k = i % 12;
  if (k === 0) return `## ${i / 12 + 1}. ${sentence(r).replace(/[.?]$/, "")}`;
  if (k === 3) return list(r, 5, () => "-");
  if (k === 5) return fence(r, 14);
  if (k === 7) return ["| Name | Count | Note |", "|---|---|---|", ...Array.from({ length: 5 }, (_, j) => `| ${words(r, 1)} | ${j * 37} | ${words(r, 5)} |`)].join("\n");
  if (k === 8) return `> ${rich(r)}\n> ${rich(r)}`;
  if (k === 10) return list(r, 4, (j) => `${j + 1}.`);
  return para(r);
}

export function longText(kind: LongKind, size = 200_000): string {
  const r = random(7);
  switch (kind) {
    case "think": return until(size, (i) => (i % 9 === 4 ? list(r, 4, () => "-") : i % 23 === 11 ? fence(r, 9) : para(r)), "\n\n");
    case "paras": return until(size, () => para(r), "\n\n");
    case "code": return `Here is the whole file:\n\n${TICKS}ts\n${until(size, (i) => codeLine(r, i), "\n")}\n${TICKS}\n\n${para(r)}`;
    case "list": return `All of them, in order:\n\n${until(size, (i) => `${i + 1}. ${rich(r)}`, "\n")}\n\n${para(r)}`;
    case "nested": return `Step by step:\n\n${until(size, (i) => `${i + 1}. ${rich(r)}\n\n   ${rich(r)}\n\n   - ${rich(r)}\n   - ${rich(r)}\n     - ${rich(r)}\n\n${fence(r, 6, "ts", "   ")}`, "\n\n")}\n\n${para(r)}`;
    case "table": return `The numbers:\n\n| # | Name | Price | What it is |\n|---|---|---:|---|\n${until(size, (i) => `| ${i + 1} | ${words(r, 2)} | $${(r() * 900).toFixed(2)} | ${words(r, 9)} |`, "\n")}\n\n${para(r)}`;
    case "wall": return until(size, () => rich(r), " ");
    case "math": return until(size, (i) => (i % 3 === 1 ? `\\[ ${pick(r, FORMULAS)} \\]` : `${sentence(r)} With \\(${pick(r, FORMULAS)}\\) and $x_{${i}}$ ${words(r, 8)}, so \\(${pick(r, FORMULAS)}\\) holds.`), "\n\n");
    case "widgets": return until(size, (i) => (i % 2 ? `<widget title="Shopping ${i}">\n  <stepper name="guests${i}" value={5}/>\n  {@const kg = guests${i} * 0.4}\n  <row label="Lamb" value={num(kg, 1) + " kg"}/>\n  <row label="Bread" value={guests${i} * 2}/>\n</widget>` : para(r)), "\n\n");
    case "notes": return `${until(size, (i) => `${para(r)} It is known[^${i % 40}] and [linked][ref${i % 9}].`, "\n\n")}\n\n${Array.from({ length: 40 }, (_, i) => `[^${i}]: ${sentence(r)}`).join("\n")}\n\n${Array.from({ length: 9 }, (_, i) => `[ref${i}]: https://example.org/${i}`).join("\n")}`;
    case "quote": return until(size, (i) => (i % 5 === 2 ? `> - ${rich(r)}\n> - ${rich(r)}\n>` : `> ${para(r)}\n>`), "\n");
    case "mix": return until(size, (i) => block(r, i), "\n\n");
  }
}

export interface LongReply {
  thinking: string;
  answer: string;
  /** How many characters at the end come at the normal speed. */
  live: number;
}

/** The long reply a message asks for. */
export function longReply(text: string): LongReply | null {
  const kind = LONG_KINDS.find((k) => new RegExp(`(^|\\s)/big-${k}(?![\\w-])`).test(text));
  if (!kind) return null;
  const n = (name: string, or: number) => Number(new RegExp(`\\b${name}=(\\d+)`).exec(text)?.[1] ?? or);
  const long = longText(kind, n("size", 200) * 1000);
  const think = kind === "think" || /(^|\s)think\b/.test(text);
  return { thinking: think ? long : "", answer: think ? "That's the short answer after a long thought." : long, live: n("live", 3000) };
}
