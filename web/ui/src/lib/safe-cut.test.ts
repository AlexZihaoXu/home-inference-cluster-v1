// SafeCut looks at a part of the text; safeCut at all of it. They have to agree everywhere.

import { expect, test } from "bun:test";
import { LONG_KINDS, longText } from "../../../dev/long-samples.ts";
import { SAMPLES } from "../../../dev/samples.ts";
import { AnswerReader, parseAnswer } from "@/widgets/parse";
import { SafeCut } from "./safe-cut";
import { safeCut } from "./smooth";
import { TRICKY } from "./tricky";

const texts: Array<[string, string]> = [
  ...Object.entries(TRICKY),
  ...SAMPLES.filter((s) => s.answer).map((s): [string, string] => [s.key, s.answer]),
  ...LONG_KINDS.map((k): [string, string] => [`long ${k}`, longText(k, 9000)]),
];
let seed = 3;
const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

for (const [name, t] of texts) {
  test(`cuts of ${name}`, () => {
    const s = new SafeCut();
    // The text arrives in clumps; the shown part follows up to a few hundred letters behind.
    for (let got = 1; got < t.length; got += 1 + Math.floor(random() * (t.length > 3000 ? 60 : 12))) {
      const text = t.slice(0, got);
      const n = Math.max(0, got - Math.floor(random() * random() * 300)) + (random() < 0.3 ? 0.5 : 0);
      const a = s.at(text, n, false);
      const b = safeCut(text, n, false);
      if (a !== b) throw new Error(`${name}, ${got} letters there, cut at ${n}: ${a}, not ${b}\n${JSON.stringify(text.slice(Math.max(0, Math.min(a, b) - 200)))}`);
    }
    for (let k = 0; k < 40; k++) {
      const n = Math.floor(t.length - random() * 300);
      expect(s.at(t, n, true)).toBe(safeCut(t, n, true));
    }
  }, 60_000);
}

test("an answer read as it grows is the same as one read whole", () => {
  for (const s of SAMPLES) {
    const r = new AnswerReader();
    for (let i = 1; i <= s.answer.length; i += 1 + Math.floor(random() * 25)) expect(r.read(s.answer.slice(0, i), false)).toEqual(parseAnswer(s.answer.slice(0, i), false));
    expect(r.read(s.answer, true)).toEqual(parseAnswer(s.answer, true));
  }
}, 60_000);
