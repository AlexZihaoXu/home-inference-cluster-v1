// Cutting a text into parts (lib/split). What the parts look like together is tested in components/segments.test.ts.

import { describe, expect, test } from "bun:test";
import { LONG_KINDS, longText } from "../../../dev/long-samples.ts";
import { SAMPLES } from "../../../dev/samples.ts";
import { inlineClosed, type Part, Splitter } from "./split";
import { TRICKY } from "./tricky";

const flat = (g: Part[][]) => g.flat();
const cut = (t: string) => flat(new Splitter().update(t));
const kinds = (t: string) => cut(t).map((p) => (p.pieces.length > 1 ? `${p.kind}×${p.pieces.length}` : p.kind));
const T = "```";

describe("parts", () => {
  test("small blocks stay together; code, lists, tables and quotes stand alone", () => {
    expect(kinds(`# A\n\nText\n\n- a\n- b\n\nText\n\n${T}ts\nx\n${T}\n\n| a |\n|---|\n| 1 |\n\n> q\n\nText`)).toEqual(["md", "list", "md", "code", "table", "quote", "md"]);
  });
  test("paragraphs are cut once there's enough of them", () => {
    const p = cut(longText("paras", 50_000));
    expect(p.length).toBeGreaterThan(20);
    for (const x of p) expect(x.end - x.start).toBeLessThan(3500);
  });
  test("code", () => {
    const [p] = cut(`${T}ts startLine=3\na\n\nb\n${T}\n`);
    expect(p!.code).toEqual({ lang: "ts", meta: "startLine=3", text: "a\n\nb", closed: true });
    expect(cut(`${T}\na\n`)[0]!.code).toEqual({ lang: "", meta: "", text: "a\n", closed: false });
    expect(cut(T)[0]!.code).toEqual({ lang: "", meta: "", text: "", closed: false });
  });
  test("a long block has pieces", () => {
    for (const k of ["list", "table", "quote", "wall"] as const) {
      const long = cut(longText(k, 60_000)).reduce((a, b) => (a.pieces.length > b.pieces.length ? a : b));
      expect([k, long.pieces.length > 20 || long.pieces.length]).toEqual([k, true]);
      for (const x of long.pieces) expect(x.end - x.start).toBeLessThan(3000);
    }
  });
  test("nothing is cut inside a formula", () => {
    const t = `${"Words. ".repeat(300)}\n\n$$\na\n\n- b\n- c\n\nd\n$$\n\nText`;
    expect(cut(t).every((p) => (p.pieces.map((x) => x.text).join("").match(/\$\$/g) ?? []).length % 2 === 0)).toBe(true);
  });
  test("what may be cut in a paragraph", () => {
    for (const s of ["Plain. ", "**a** and `b*c` ", "snake_case a * b ", "[x](https://a.b) [S3] ", "\\(a_b\\) $x$ "]) expect([s, inlineClosed(s)]).toEqual([s, true]);
    for (const s of ["**a ", "`a ", "[a ", "a *b ", "<b ", "\\(a ", "_a "]) expect([s, inlineClosed(s)]).toEqual([s, false]);
  });
});

/** Everything about the parts, with their place in the text. */
const plain = (parts: Part[]) => JSON.stringify(parts);
const texts: Array<[string, string]> = [
  ...Object.entries(TRICKY),
  ...SAMPLES.filter((s) => s.answer).map((s): [string, string] => [s.key, s.answer]),
  ...LONG_KINDS.map((k): [string, string] => [`long ${k}`, longText(k, 12_000)]),
];

describe("letter by letter", () => {
  let seed = 5;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (const [name, t] of texts) {
    test(name, () => {
      const s = new Splitter();
      const step = t.length < 2500 ? () => 1 : () => 1 + Math.floor(random() * 90);
      for (let i = 0; i < t.length; i += step()) {
        const got = flat(s.update(t.slice(0, i), true));
        const fresh = cut(t.slice(0, i));
        if (plain(got) !== plain(fresh)) expect({ at: i, parts: got }).toEqual({ at: i, parts: fresh });
        // Nothing missing, nothing twice.
        let at = 0;
        for (const p of got) {
          expect(t.slice(at, p.start).trim()).toBe("");
          expect(p.pieces[0]!.start).toBe(p.start);
          expect(p.pieces.at(-1)!.end).toBe(p.end);
          at = p.end;
        }
        expect(t.slice(at, i).trim()).toBe("");
      }
    }, 60_000);
  }
});

test("finished parts stay the same objects, and the text before the last part isn't read again", () => {
  const t = longText("mix", 60_000);
  const s = new Splitter();
  const a = flat(s.update(t.slice(0, 40_000)));
  const b = flat(s.update(t.slice(0, 40_100)));
  const same = a.filter((p) => b.includes(p)).length;
  expect(a.length - same).toBeLessThan(4);
});
test("another text starts anew", () => {
  const s = new Splitter();
  s.update("- a\n- b\n\nText\n\n- c");
  expect(plain(flat(s.update("# Other\n\n1. x")))).toBe(plain(cut("# Other\n\n1. x")));
  expect(plain(flat(s.update("# Ot")))).toBe(plain(cut("# Ot")));
});
