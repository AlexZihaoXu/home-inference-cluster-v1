// Splitting an answer's text at its tool steps (run with `bun test src` in web/ui).

import { describe, expect, test } from "bun:test";
import { hostOf, segments } from "./steps";
import type { Step } from "./api";

const step = (id: string, at: number): Step => ({ id, name: "web_search", args: { query: id }, at, status: "done", view: null });

describe("segments", () => {
  test("no steps: just the text", () => {
    expect(segments("Hello", [])).toEqual([{ kind: "text", text: "Hello" }]);
  });
  test("steps before any text, grouped; then the answer", () => {
    const s = segments("Answer.", [step("a", 0), step("b", 0)]);
    expect(s.map((p) => (p.kind === "text" ? p.text : p.steps.map((x) => x.id).join("+")))).toEqual(["a+b", "Answer."]);
  });
  test("text, steps, more text, steps, answer", () => {
    const text = "Let me look.\n\nFound it.\n\nThe answer.";
    const s = segments(text, [step("a", 12), step("b", 23)]);
    expect(s.map((p) => (p.kind === "text" ? p.text : p.steps.map((x) => x.id).join("+")))).toEqual(["Let me look.", "a", "\n\nFound it.", "b", "\n\nThe answer."]);
  });
  test("positions past the end (text still streaming) are clamped", () => {
    const s = segments("Hi", [step("a", 50)]);
    expect(s).toEqual([{ kind: "text", text: "Hi" }, { kind: "steps", steps: [step("a", 50)] }, { kind: "text", text: "" }]);
  });
  test("hosts", () => {
    expect(hostOf("https://www.example.com/a")).toBe("example.com");
    expect(hostOf("not a url")).toBe("not a url");
  });
});
