// The reply's timeline: thinking, text and steps per model turn, in order (run with `bun test src`).

import { describe, expect, test } from "bun:test";
import type { Round, Step } from "./api";
import { askedIn, buildTimeline, foldSummary, groupRows, runsOf, seconds, type TimelineItem } from "./timeline";

const step = (id: string, turn: number, at: number, name = "web_search"): Step => ({ id, name, args: {}, at, status: "done", view: null, turn });
const show = (items: TimelineItem[]) =>
  items.map((i) => (i.kind === "steps" ? `steps:${i.steps.map((s) => s.id).join("+")}` : `${i.kind}${i.round}:${i.text}`));

// Thinking "Plan A." then "Plan B." (round 2 adds a separator); text "Let me look." then "Answer.".
const THINKING = "Plan A.\n\nPlan B.";
const TEXT = "Let me look.\n\nAnswer.";
const ROUNDS: Round[] = [
  { thinkingAt: 0, textAt: 0, thinkingMs: 2000 },
  { thinkingAt: 7, textAt: 12, thinkingMs: null }, // no thinking, no text: just a call
  { thinkingAt: 7, textAt: 12, thinkingMs: 1000 },
];
const STEPS = [step("a", 0, 12), step("b", 1, 12, "open_page"), step("c", 1, 12, "open_page")];
const base = { thinking: THINKING, text: TEXT, fullThinking: THINKING.length, steps: STEPS, rounds: ROUNDS, thinkingMs: 3000, thinkingNow: false };

describe("buildTimeline", () => {
  test("several rounds in order; a round without thinking; parallel calls together; the last text is the answer", () => {
    const t = buildTimeline(base);
    expect(show(t.items)).toEqual(["thinking0:Plan A.", "text0:Let me look.", "steps:a", "steps:b+c", "thinking2:Plan B."]);
    expect(t.answer).toEqual({ text: "Answer.", offset: 14 });
    const th2 = t.items[4] as Extract<TimelineItem, { kind: "thinking" }>;
    expect(th2.offset).toBe(9); // the separator is left out, the fade offset follows
    expect(th2.ms).toBe(1000);
  });

  test("mid-reveal: a round's steps wait for its thinking and the text before them", () => {
    // Round 1's text half revealed: no steps yet, nothing of later rounds.
    let t = buildTimeline({ ...base, thinking: "Plan A.", text: "Let me" });
    expect(show(t.items)).toEqual(["thinking0:Plan A."]);
    expect(t.answer.text).toBe("Let me");
    // Thinking still being revealed: no text, no steps.
    t = buildTimeline({ ...base, thinking: "Plan", text: "" });
    expect(show(t.items)).toEqual(["thinking0:Plan"]);
    expect(t.answer.text).toBe("");
  });

  test("the newest round thinking right now gets its block before its first letter", () => {
    const t = buildTimeline({ ...base, thinking: "Plan A.", fullThinking: 7, text: "Let me look.", rounds: ROUNDS.slice(0, 2), steps: STEPS.slice(0, 1), thinkingNow: true });
    expect(show(t.items)).toEqual(["thinking0:Plan A.", "text0:Let me look.", "steps:a", "thinking1:"]);
  });

  test("stopped during a tool call: no answer, everything is in the list", () => {
    const t = buildTimeline({ ...base, thinking: "Plan A.", fullThinking: 7, text: "Let me look.", rounds: ROUNDS.slice(0, 1), steps: [{ ...STEPS[0]!, status: "error" }] });
    expect(show(t.items)).toEqual(["thinking0:Plan A.", "text0:Let me look.", "steps:a"]);
    expect(t.answer.text).toBe("");
  });

  test("replies saved without rounds: all thinking first, then text and steps by position", () => {
    const t = buildTimeline({ ...base, rounds: null, steps: STEPS.map(({ turn: _, ...s }) => s) });
    expect(show(t.items)).toEqual(["thinking0:Plan A.\n\nPlan B.", "text0:Let me look.", "steps:a+b+c"]);
    expect(t.answer.text).toBe("Answer.");
  });

  test("no tools: one thinking block, then the answer", () => {
    const t = buildTimeline({ ...base, text: "Hi.", steps: [], rounds: [{ thinkingAt: 0, textAt: 0, thinkingMs: 900 }], thinking: "Hmm.", fullThinking: 4 });
    expect(show(t.items)).toEqual(["thinking0:Hmm."]);
    expect(t.answer.text).toBe("Hi.");
  });
});

const line = (p: Parameters<typeof foldSummary>[0]) => foldSummary(p).map((x) => x.text).join(" · ");
describe("foldSummary", () => {
  test("only the parts that apply, singular and plural", () => {
    expect(line({ thought: true, thinkingMs: 6200, steps: STEPS })).toBe("Thought for 6 s · 1 search · 2 pages");
    expect(line({ thought: false, thinkingMs: null, steps: [step("a", 0, 0), step("b", 0, 0), step("c", 0, 0)] })).toBe("3 searches");
    expect([59_400, 59_600, 125_000, 448_000].map(seconds)).toEqual(["59 s", "1 min", "2 min 5 s", "7 min 28 s"]);
    expect(line({ thought: true, thinkingMs: 300, steps: [step("a", 0, 0, "open_page")] })).toBe("Thought for 1 s · 1 page");
    expect(line({ thought: true, thinkingMs: null, steps: [step("a", 0, 0, "other_tool")] })).toBe("Thought · 1 step");
    expect(line({ thought: false, thinkingMs: null, steps: [step("a", 0, 0, "run_python"), step("b", 0, 0, "run_python"), step("c", 0, 0)] })).toBe("1 search · 2 Python runs");
  });
});

describe("foldSummary: only what worked", () => {
  test("skipped and failed calls aren't counted", () => {
    const skipped: Step = { ...step("s", 0, 0), skipped: true };
    const failed: Step = { ...step("f", 0, 0, "open_page"), view: { kind: "page", url: "https://x.test", finalUrl: null, title: "", chars: 0, cut: false, error: "timeout" } };
    const err: Step = { ...step("e", 0, 0), status: "error" };
    expect(line({ thought: true, thinkingMs: 9000, steps: [...STEPS, skipped, failed, err] })).toBe("Thought for 9 s · 1 search · 2 pages");
    expect(line({ thought: false, thinkingMs: null, steps: [skipped, failed] })).toBe("2 steps");
  });
});

describe("foldSummary: one's other chats", () => {
  const found = (name: string, ids: string[]): Step => ({ ...step(name, 0, 0, name), view: { kind: "chats", way: "search", ended: "found", count: ids.length, chats: ids.map((id) => ({ id, title: id, at: 1 })) } });
  test("each chat once, also when nothing was found, and not when it wasn't allowed", () => {
    expect(line({ thought: false, thinkingMs: null, steps: [found("search_chats", ["a", "b"]), found("open_chat", ["a"])] })).toBe("2 chats");
    expect(line({ thought: false, thinkingMs: null, steps: [found("search_chats", []), step("p", 0, 0, "open_page")] })).toBe("1 page · Searched chats");
    expect(line({ thought: false, thinkingMs: null, steps: [{ ...step("search_chats", 0, 0, "search_chats"), status: "error", view: { kind: "chats", way: "search", ended: "denied" } }] })).toBe("1 step");
  });
});

describe("groupRows", () => {
  const th = (k: number): TimelineItem => ({ kind: "thinking", key: `th${k}`, round: k, text: "t", offset: 0, end: 1, ms: 1 });
  const tx = (k: number): TimelineItem => ({ kind: "text", key: `tx${k}`, round: k, text: "x", offset: 0 });
  const st = (k: number, ...s: Step[]): TimelineItem => ({ kind: "steps", key: `s${s[0]!.id}`, round: k, steps: s });
  const shape = (items: TimelineItem[]) =>
    groupRows(items).map((g) => `${g.kind}:${g.rows.map((r) => (r.type === "step" ? r.step.id : r.item.key)).join(",")}`);

  test("next-to-each-other rows of the same kind group, across rounds", () => {
    const items = [
      th(0),
      st(0, step("a", 0, 0), step("b", 0, 0), step("c", 0, 0, "open_page")),
      st(1, step("d", 1, 0, "open_page"), step("e", 1, 0)),
      th(2),
      tx(2),
      st(2, step("f", 2, 0)),
    ];
    expect(shape(items)).toEqual(["thinking:th0", "search:a,b", "page:c,d", "search:e", "thinking:th2", "text:tx2", "search:f"]);
  });

  test("steps without a word or thought in between are one run, whatever their kinds; code stays by itself", () => {
    const items = [th(0), st(0, step("a", 0, 0), step("b", 0, 0, "open_page")), st(1, step("c", 1, 0)), tx(2), st(2, step("d", 2, 0), step("e", 2, 0, "run_python"), step("f", 2, 0, "find_place"))];
    const runs = runsOf(groupRows(items));
    expect(runs.map((r) => r.steps?.map((s) => s.id).join("") ?? r.groups[0]!.kind)).toEqual(["thinking", "abc", "text", "d", "python", "f"]);
    expect(runs[1]!.groups.map((g) => g.kind)).toEqual(["search", "page", "search"]);
    expect(runs[1]!.key).toBe("g-a"); // the same while it grows
  });

  test("thoughts and texts are groups of their own; failed page reads group with reads", () => {
    const bad: Step = { ...step("p2", 0, 0, "open_page"), status: "error" };
    expect(shape([th(0), th(1), tx(1), tx(2), st(2, step("p1", 2, 0, "open_page"), bad)])).toEqual([
      "thinking:th0", "thinking:th1", "text:tx1", "text:tx2", "page:p1,p2",
    ]);
  });

  test("keys stay the same as rows are added", () => {
    const a = groupRows([th(0), st(0, step("a", 0, 0))]).map((g) => g.key);
    const b = groupRows([th(0), st(0, step("a", 0, 0), step("b", 0, 0))]).map((g) => g.key);
    expect(b).toEqual(a);
  });
});

test("a question that ended the reply isn't one of its steps, nor what was called after it", () => {
  const step = (id: string, name: string, more: Partial<Step> = {}): Step => ({ id, name, args: {}, at: 0, status: "done", view: null, ...more });
  const view = { kind: "ask" as const, about: "choice" as const, question: "Which?", choices: ["A", "B"] };
  const search = step("1", "web_search"), bad = step("2", "ask_user", { status: "error" });
  expect(askedIn([search, bad, step("3", "ask_user", { view }), step("4", "web_search", { status: "error" })])).toEqual({ steps: [search, bad], question: { step: "3", view }, writing: null });
  const writing = step("3", "ask_location", { status: "running" });
  expect(askedIn([search, writing])).toEqual({ steps: [search], question: null, writing });
  expect(askedIn([search, bad])).toEqual({ steps: [search, bad], question: null, writing: null });
});
