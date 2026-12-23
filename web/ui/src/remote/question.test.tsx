import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AnsweringContext, Question } from "./Question.tsx";
import type { QuestionItem } from "./types.ts";

const html = (q: Partial<QuestionItem>, answer = true) =>
  renderToStaticMarkup(
    <AnsweringContext.Provider value={{ answer: answer ? async () => {} : null, where: "Main PC", locked: !answer }}>
      <Question item={{ kind: "question", id: "q", at: 1, title: "Run this?\nReally?", options: ["Yes", "No"], input: false, ...q }} />
    </AnsweringContext.Provider>,
  );
const THERE = "Part of this is only shown on Main PC. Answer it there.";

test("a question has its choices, and its texts keep their lines", () => {
  const h = html({ text: "rm -r build\nrm -r dist" });
  expect(h.match(/<button/g)).toHaveLength(2);
  expect(h).toContain("Run this?\nReally?");
  expect(h).toContain("rm -r build\nrm -r dist");
  expect(h.match(/whitespace-pre-wrap/g)).toHaveLength(4);
  expect(h).not.toContain(THERE);
});

test("one that can't be seen whole says so and has nothing to press, whatever else came with it", () => {
  for (const answer of [true, false]) {
    const h = html({ there: true, input: true, text: "What is left of it" }, answer);
    expect(h).toContain("What is left of it");
    expect(h).toContain(THERE);
    expect(h).not.toMatch(/<(button|input|form)|allow replies/);
  }
  expect(html({ there: true, answer: "Yes", by: "pi" })).not.toContain(THERE);
});
