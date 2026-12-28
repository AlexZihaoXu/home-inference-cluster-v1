import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { askedWords, byCall, groupWords, isAsking, nowWords, partsOf, stateOfAsked, stepsOf, unreadOf, writing } from "./helpers.ts";
import { HasHelpersContext, HelpersContext, HelperSteps } from "./HelperSteps.tsx";
import { atWork, ended, isHelper, place, several } from "./running.ts";
import { EMPTY, follow } from "./session.ts";
import type { Helper, Item, Placed, PlacedHelper, ToolItem } from "./types.ts";
import { type Detail, helperCount, helperWords } from "./words.ts";

const h = (id: string, state: Helper["state"] = "running", more: Partial<PlacedHelper> = {}): PlacedHelper => ({ id, task: `Task of ${id}`, state, ms: 1000, steps: 0, tokens: 0, began: 0, ...more });
const asks = (id: string, more: Partial<ToolItem> = {}): ToolItem => ({ kind: "tool", id, at: 1, tool: "other", name: "agent", what: `Task ${id}`, state: "running", ...more });
const read: ToolItem = { kind: "tool", id: "r", at: 1, tool: "read", name: "read", what: "a.ts", state: "ok" };
const thinks: Item = { kind: "thinking", id: "t", at: 1, text: "x" };

test("which steps ask a subagent, and those side by side are one part", () => {
  expect([asks("1"), read, { ...asks("2"), name: "Agent" }, { ...asks("3"), tool: "run" } as ToolItem, thinks].map(isAsking)).toEqual([true, false, false, false, false]);
  const keys = (helpers: boolean) => partsOf([asks("1"), asks("2"), read, asks("3"), thinks, asks("4")] as Item[], helpers).map((p) => ("asked" in p ? p.asked.map((i) => i.id).join("+") : `-${p.key}`));
  expect(keys(true)).toEqual(["1+2", "-r", "3", "-t", "4"]);
  expect(keys(false)).toEqual(["-1", "-2", "-r", "-3", "-t", "-4"]); // a package without them: another tool with that name
});

test("while it works, the text at the end of its steps is still being written", () => {
  const text: Item = { kind: "text", id: "x", at: 1, text: "So" };
  expect(writing([read, text])).toEqual([read, { ...text, open: true }]);
  expect(writing([text, thinks])).toEqual([text, { ...thinks, open: true } as Item]);
  for (const all of [[], [text, read], [{ ...thinks, ms: 900 } as Item]]) expect(writing(all)).toBe(all);
});

test("a session has them once pi tells, only from a package that has them, and until it's told again", () => {
  const { began: _, ...one } = h("a1", "running", { ms: 5000 });
  const l = follow(EMPTY, [{ t: "replies", allowed: true, agents: true }, { t: "agents", list: [one] }]);
  expect([l.agents, l.helpers!.map((x) => x.id)]).toEqual([true, ["a1"]]);
  expect(follow(l, [{ t: "gone", why: "lost" }, { t: "state", state: "idle" }, { t: "replies", allowed: true, agents: true }]).helpers!.length).toBe(1);
  expect(follow(l, [{ t: "replies", allowed: true }])).toMatchObject({ agents: false, helpers: null });
  expect(EMPTY.helpers).toBeNull();
  expect([EMPTY.steer, l.steer, follow(l, [{ t: "replies", allowed: true, agents: true, steer: true }]).steer]).toEqual([false, false, true]);
});

test("the time of one that waited begins when it does", () => {
  const waits = place([h("a", "waiting", { ms: 0 })], null, 100_000);
  expect(place([h("a", "running", { ms: 0 })], waits, 102_000)[0]!.began).toBe(102_000);
});

test("words for how one is", () => {
  const w = (more: Partial<PlacedHelper>, detail?: Detail) => helperWords(h("a", "running", more), 100_000, detail);
  expect(w({ state: "waiting" })).toBe("Waiting for its turn");
  expect([w({ began: 68_000, steps: 4 }), w({ began: 68_000, steps: 1, tokens: 18_200 }, "all"), w({ began: 99_000 })]).toEqual(["Working for 32 s, 4 steps", "Working for 32 s, 1 step, 18k tokens", "Working for 1 s"]);
  expect([w({ state: "stopping" }), w({ state: "done", ms: 84_000, steps: 12 }), w({ state: "failed", ms: 3000 }), w({ state: "stopped", ms: 9000, steps: 2 }), w({ state: "stopped", ms: 0 }), w({ state: "done", ms: 9000, steps: 2 }, "state")])
    .toEqual(["Stopping…", "Finished after 1 min, 12 steps", "Failed after 3 s", "Stopped after 9 s, 2 steps", "Stopped before it began", "Finished after 9 s"]);
  expect([helperCount({ steps: 0 }, 0), helperCount({ steps: 1 }, 32_000), helperCount({ steps: 7 }, 84_000)]).toEqual(["1 s", "1 step, 32 s", "7 steps, 1 min 24 s"]);
  const mind = { model: "Nano", level: "high", speed: 62 };
  expect([w({ began: 68_000, steps: 4, ...mind }), w({ state: "waiting", ...mind }), w({ state: "done", ms: 9000, ...mind }, "state"), helperCount({ steps: 1, speed: 62 }, 32_000)]).toEqual(["Working for 32 s, 4 steps, 62 tok/s, Nano (high)", "Waiting for its turn, Nano (high)", "Finished after 9 s", "1 step, 32 s, 62 tok/s"]);
  // While a command runs it writes nothing; once it's over it's the average.
  const now = { tool: "bash" as const, what: "npm test" };
  expect([w({ began: 68_000, steps: 4, now, ...mind }), helperCount(h("a", "running", { steps: 1, speed: 62, now }), 32_000), w({ state: "done", ms: 9000, ...mind })]).toEqual(["Working for 32 s, 4 steps, Nano (high)", "1 step, 32 s", "Finished after 9 s, 62 tok/s, Nano (high)"]);
});

test("words for what one was asked and does", () => {
  expect((["waiting", "running", "stopping", "done", "failed", "stopped"] as const).map((s) => askedWords(s))).toEqual(["Asking a subagent", "Asking a subagent", "Asking a subagent", "Asked a subagent", "A subagent failed", "Stopped a subagent"]);
  expect([askedWords("done", "reviewer"), askedWords("failed", "reviewer")]).toEqual(["Asked reviewer", "reviewer failed"]);
  // In the background: pi doesn't wait for it.
  expect([askedWords("running", undefined, false), askedWords("waiting", "reviewer", false), groupWords(["done", "running"], false)]).toEqual(["Asked a subagent", "Asked reviewer", "Asked 2 subagents"]);
  expect([groupWords(["done", "waiting"]), groupWords(["done", "failed", "stopped"])]).toEqual(["Asking 2 subagents", "Asked 3 subagents"]);
  const now = (tool: NonNullable<Helper["now"]>["tool"]) => nowWords({ state: "running", now: { tool, what: "x" } }).verb;
  expect((["run", "read", "edit", "write", "list", "find", "search", "page", "other"] as const).map(now)).toEqual(["Running", "Reading", "Editing", "Writing", "Listing files", "Looking for", "Searching", "Reading", "Using"]);
  expect([nowWords({ state: "running" }).verb, nowWords({ state: "waiting", now: { tool: "run", what: "x" } })]).toEqual(["Thinking", { verb: "Waiting for its turn", what: "" }]);
  // What it still writes: the same words as in its own view.
  const writes = (w: Helper["writes"], more: Partial<Helper> = {}) => { const { verb, what } = nowWords({ state: "running", writes: w, ...more }); return what ? `${verb}: ${what}` : verb; };
  expect([writes(true), writes({ tool: "read", what: "src/a" }), writes({ tool: "run", what: "" }), writes({ tool: "write", what: "" }), writes(true, { now: { tool: "run", what: "make" } }), writes(true, { state: "waiting" })])
    .toEqual(["Writing", "Reading: src/a", "Writing a command", "Writing", "Running: make", "Waiting for its turn"]);
});

test("several, with commands: how many work, wait, and how they went", () => {
  const p = { id: "bg-1", command: "x", state: "running", ms: 1, began: 0 } as Placed;
  expect([isHelper(p), isHelper(h("a"))]).toEqual([false, true]);
  expect([several([p, h("a"), h("b", "waiting")]), several([h("b", "waiting")]), several([p, h("b", "stopping")])]).toEqual(["2 subagents, 1 command", "1 subagent waiting", "1 subagent, 1 command"]);
  const flow = h("w1", "running", { flow: { total: 3, done: 1, failed: 0, running: 1, waiting: 1 } });
  expect([several([h("a"), h("b", "stopping"), h("c", "waiting")]), several([flow, h("a")]), several([h("a"), h("b", "done")])]).toEqual(["2 subagents working, 1 waiting", "1 subagent, 1 workflow", "1 subagent working"]);
  expect([h("a"), h("a", "waiting"), h("a", "stopping"), flow, p, { ...p, state: "stopping" as const }].map(atWork)).toEqual(["Subagent working", "Subagent waiting", "Subagent stopping", "Workflow running", "Running", "Stopping"]);
  expect(ended([h("a", "failed"), h("b", "waiting"), { ...p, state: "done" }])).toEqual([{ words: "1 finished" }, { words: "1 failed", bad: true }]);
});

test("its own word counts, and its step's when the list doesn't have it", () => {
  expect([stateOfAsked(asks("1", { state: "ok" }), h("a", "running")), stateOfAsked(asks("1"), undefined), stateOfAsked(asks("1", { state: "ok" }), undefined), stateOfAsked(asks("1", { state: "error" }), undefined)]).toEqual(["running", "running", "done", "failed"]);
  expect([...byCall([h("a", "done", { call: "1" }), h("b"), h("c", "done", { call: "2", workflow: "w1" })]).keys()]).toEqual(["1"]);
});

test("steps come whole each time: the same ones stay the same, and what pi leaves out since stays here", () => {
  const text = (id: string, text = id): Item => ({ kind: "text", id, at: 1, text });
  const one = stepsOf(null, { items: [text("1"), text("2")] });
  const two = stepsOf(one, { items: [text("1"), text("2", "more"), text("3")] });
  expect([two.items[0] === one.items[0], two.items[1] === one.items[1], two.items.length, two.cut]).toEqual([true, false, 3, false]);
  const three = stepsOf(two, { items: [text("3"), text("4")], cut: true });
  expect([three.items.map((i) => i.id).join(""), three.cut]).toEqual(["1234", false]);
  expect(stepsOf(null, { items: [text("3")], cut: true }).cut).toBe(true);
  expect(stepsOf(one, {})).toEqual({ items: [], cut: false });
  let all = stepsOf(null, { items: [] });
  for (let i = 0; i < 1000; i += 50) all = stepsOf(all, { items: Array.from({ length: 100 }, (_, n) => text(`${i + n}`)), cut: true });
  expect([all.items.length, all.cut, all.items.at(-1)!.id]).toEqual([400, true, "1049"]);
});

test("a message that waits is apart from the others until it's read, also when pi leaves out earlier steps", () => {
  const user = (id: string, waits?: true): Item => ({ kind: "user", id, at: 1, text: "And the tests", from: "hic", waits });
  const ids = (s: ReturnType<typeof stepsOf>) => { const { read, unread } = unreadOf(s.items); return [read, unread].map((l) => l.map((i) => i.id).join(" ")); };
  const one = stepsOf(null, { items: [thinks, read, user("w1", true), user("w2", true)] });
  expect(ids(one)).toEqual(["t r", "w1 w2"]);
  const next = stepsOf(one, { items: [read, user("u1"), asks("3"), user("w2", true)], cut: true });
  expect(ids(next)).toEqual(["t r u1 3", "w2"]);
  expect(unreadOf(next.items).read[1]).toBe(read);
});

const html = (items: ToolItem[], helpers: PlacedHelper[] | null, open = true) => renderToStaticMarkup(
  <HasHelpersContext.Provider value><HelpersContext.Provider value={{ session: "s", byCall: byCall(helpers), still: false, open: open ? () => {} : null }}><HelperSteps items={items} fresh={false} /></HelpersContext.Provider></HasHelpersContext.Provider>,
);
test("in the conversation: what it was asked, what it does now, and nothing of what pi sent as HTML", () => {
  const one = html([asks("1")], [h("a", "running", { call: "1", task: "Look <b>there</b>", steps: 4, now: { tool: "read", what: "src/auth.ts" }, began: Date.now() })]);
  expect(one).toContain("Asking a subagent:");
  expect(one).toContain("Look &lt;b&gt;there&lt;/b&gt;");
  expect(one).toMatch(/Reading:.*src.*\/auth\.ts.*4 steps, 1 s/);
  expect(html([asks("1", { state: "ok" })], [h("a", "done", { call: "1", ms: 84_000, steps: 6 })])).toMatch(/Asked a subagent:.*Task of a.*6 steps, <\/span>1 min 24 s/);
  expect(html([asks("1")], [h("a", "waiting", { call: "1" })])).toContain("Waiting for its turn");
  expect(html([asks("1")], [h("a", "waiting", { call: "1" })], false)).toContain("disabled");
  const away = html([asks("1", { state: "ok" })], [h("a", "running", { call: "1", now: { tool: "read", what: "src/auth.ts" }, began: Date.now() })]);
  expect([away.includes("Asked a subagent:"), away.includes("shimmer-text"), away.includes("Reading:")]).toEqual([true, false, true]);
  // The list doesn't know it: a plain step, without the tool's name.
  const plain = html([asks("1", { state: "ok", out: "It's done." })], []);
  expect([plain.includes("Asked a subagent:"), plain.includes("Task 1"), /\bagent\b/.test(plain)]).toEqual([true, true, false]);
});
test("several are one list, open while one of them works", () => {
  const list = [h("a", "running", { call: "1" }), h("b", "waiting", { call: "2" }), h("c", "failed", { call: "3" })];
  const live = html([asks("1"), asks("2"), asks("3", { state: "error" })], list);
  expect([live.includes("Asking 3 subagents"), live.includes("1 failed"), live.match(/<li>/g)?.length]).toEqual([true, true, 3]);
  const over = html([asks("1", { state: "ok" }), asks("2", { state: "ok" })], []);
  expect([over.includes("Asked 2 subagents"), over.includes("finished"), over.includes("<li>")]).toEqual([true, false, false]);
});
