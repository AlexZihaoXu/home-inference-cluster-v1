import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { badOf, between, branchWords, FEW, fewOf, findIn, flowWords, isFlow, moveIn, nameOf, rowsOf, saidOf, topLevel, treeOf, type Twig, wrongOf } from "./flow.ts";
import { BranchCount } from "./FlowParts.tsx";
import { byCall } from "./helpers.ts";
import { HasHelpersContext, HelpersContext } from "./HelperSteps.tsx";
import type { FlowNode, Item, PlacedHelper, PlacedNode, ToolItem } from "./types.ts";

// (What a page keeps of its settings listens to the browser as soon as it's read. Another test may have left `window` there, but empty.)
const W = globalThis as Record<string, unknown>, added = ["window", "document"].filter((k) => W[k] === undefined);
for (const k of added) W[k] = { addEventListener: () => {} };
const { FlowStep } = await import("./FlowSteps.tsx");
for (const k of added) delete W[k];

const n = (id: string, parent: string | undefined, kind: FlowNode["kind"], state: FlowNode["state"] = "done", more: Partial<PlacedNode> = {}): PlacedNode => ({ id, parent, kind, state, title: "", ms: 0, began: 0, ...more });
const help = (id: string, parent: string | undefined, state: FlowNode["state"] = "done", more: Partial<PlacedNode> = {}) => n(id, parent, "helper", state, { title: `Task ${id}`, ...(state === "waiting" ? {} : { helper: `a-${id}` }), ...more });
const count = (total: number, done = 0, failed = 0, running = 0, waiting = 0) => ({ total, done, failed, running, waiting });
const flow = (state: PlacedHelper["state"], more: Partial<PlacedHelper> = {}): PlacedHelper => ({ id: "w1", task: "Check <b>all</b>", state, ms: 65_000, began: 0, steps: 0, tokens: 0, call: "c", flow: count(4, 2, 1, 1), ...more });

/** Two phases; in the second a pipeline of three steps with two items, the first at a step where two work together. */
const SHOP = [
  n("p1", undefined, "phase", "done", { title: "Look" }), help("1", "p1"),
  n("p2", undefined, "phase", "running", { title: "Check" }),
  n("g", "p2", "pipeline", "running", { steps: 3, n: 3 }),
  n("i1", "g", "item", "running", { title: "basket", step: 2 }), help("2", "i1", "done", { step: 1 }),
  n("gg", "i1", "parallel", "running", { step: 2, n: 2 }), n("x1", "gg", "item", "running"), help("3", "x1", "running"), n("x2", "gg", "item", "waiting"), help("4", "x2", "waiting"),
  n("i2", "g", "item", "stopped", { title: "sign-in", step: 1 }), help("5", "i2", "stopped", { step: 1 }),
];
const all = (tree: readonly Twig[]) => rowsOf(tree, () => true);
const line = (tree: readonly Twig[]) => all(tree).map((r) => `${"  ".repeat(r.depth)}${r.name}${r.twig.of ? ` ${r.twig.step}/${r.twig.of}` : r.twig.step ? ` ${r.twig.step}` : ""}: ${branchWords(r.twig)}`);

test("the tree in the order of the script, and an item with one subagent is that subagent, but not in a pipeline", () => {
  expect(line(treeOf(SHOP))).toEqual([
    "Look: 1 subagent", "  Task 1: ",
    "Check: 2 of 4 subagents", "  Step by step: 2 of 3 parts",
    "    basket 2/3: 1 of 3 subagents", "      Task 2 1: ", "      Together 2: 0 of 2 subagents", "        Task 3: ", "        Task 4: ",
    "    sign-in 1/3: 1 subagent", "      Task 5 1: ",
  ]);
  expect(treeOf(SHOP)[1]!.count).toEqual({ ...count(4, 1, 0, 1, 1), stopped: 1 });
  // Its id is the item's, so that nothing changes places when a second helper comes.
  expect(all(treeOf(SHOP))[7]!.id).toBe("x1");
  expect(treeOf([])).toEqual([]);
});

test("what was left out still counts, and so do parts that needed no subagent", () => {
  const cut = treeOf([n("g", undefined, "parallel", "running", { n: 9, count: count(8, 5, 1, 1, 1) }), n("a", "g", "item", "done", { title: "One", count: count(3, 3) }), n("b", "g", "item", "done", { title: "Two", count: count(1, 1) }), help("1", "g", "running")]);
  expect(cut[0]!.count).toEqual({ ...count(8, 5, 1, 1, 1), stopped: 0 });
  expect(line(cut)).toEqual(["Together: 8 of 9 parts", "  One: 3 subagents", "  Two: ", "  Task 1: "]);
  // One helper each: they're counted as helpers, also those that were left out.
  expect(branchWords(treeOf([n("g", undefined, "parallel", "running", { n: 200, count: count(200, 90, 0, 3, 107) }), n("a", "g", "item", "done", { count: count(1, 1) }), help("1", "g", "running")])[0]!)).toBe("90 of 200 subagents");
});

test("a part that went wrong after its subagent was done says why, once", () => {
  const bad = (kid: PlacedNode) => treeOf([n("g", undefined, "parallel"), n("a", "g", "item", "failed", { title: "One", error: "TypeError: x" }), kid])[0]!.kids[0]!;
  const own = bad(help("1", "a", "done"));
  expect([own.n.kind, wrongOf(own), renderToStaticMarkup(<BranchCount t={own} />).includes("TypeError: x")]).toEqual(["item", "TypeError: x", true]);
  const its = bad(help("1", "a", "failed", { error: "No answer" }));
  expect([its.n.kind, its.n.error, wrongOf(its)]).toEqual(["helper", "No answer", ""]);
  // Of a group whose parts are counted, those that failed are parts too.
  const group = treeOf([n("g", undefined, "pipeline", "done", { steps: 2 }), n("a", "g", "item", "failed", { error: "TypeError: x" }), help("1", "a"), n("b", "g", "item", "failed"), help("2", "b", "failed"), n("c", "g", "item"), help("3", "c")])[0]!;
  expect([branchWords(group), badOf(group), group.count.failed]).toEqual(["3 parts", 2, 1]);
  expect(wrongOf(treeOf([n("a", undefined, "item", "failed", { error: "No answer", count: count(2, 1, 1) })])[0]!)).toBe("No answer"); // its helpers were left out
});

test("a subagent is found with all that it hangs on", () => {
  const tree = treeOf(SHOP), found = findIn(tree, "a-3")!;
  expect([found.twig.id, found.above.map((t) => t.id)]).toEqual(["x1", ["p2", "g", "i1", "gg"]]);
  expect(findIn(tree, "a-4")).toBeNull();
});

test("keys: up and down through what is there, right into a branch, left out of it", () => {
  const rows = rowsOf(treeOf(SHOP), (t) => t.id !== "p1" && t.id !== "i2");
  expect(rows.map((r) => r.id).join(" ")).toBe("p1 p2 g i1 2 gg x1 x2 i2");
  expect([["p1", "ArrowUp"], ["p1", "ArrowDown"], ["p1", "ArrowRight"], ["p2", "ArrowRight"], ["p2", "ArrowLeft"], ["x2", "ArrowLeft"], ["x2", "ArrowRight"], ["p1", "End"], ["i2", "Home"], ["i2", "End"], ["p1", "a"]].map(([id, key]) => moveIn(rows, id!, key!))).toEqual([
    null, { to: "p2" }, { toggle: "p1" }, { to: "g" }, { toggle: "p2" }, { to: "gg" }, null, { to: "i2" }, { to: "p1" }, null, null,
  ]);
  expect(rows.filter((r) => r.above === "g").map((r) => [r.at, r.of])).toEqual([[1, 2], [2, 2]]);
});

test("only the rows between two places", () => {
  const tops = [0, 36, 66, 112, 158];
  expect([between(tops, -900, 10), between(tops, 36, 66), between(tops, 40, 60), between(tops, 100, 9000), between(tops, 9000, 9500), between([0], 0, 500)]).toEqual([[0, 1], [1, 3], [1, 2], [2, 4], [4, 4], [0, 0]]);
});

test("of many beside each other the conversation shows those at work, and counts the others", () => {
  const many = (states: FlowNode["state"][]) => treeOf(states.map((s, i) => help(`${i}`, undefined, s)));
  expect(fewOf(many(["done", "running", "waiting"]))).toMatchObject({ more: 0, waiting: 0, shown: { length: 3 } });
  const few = fewOf(many(["done", "failed", "stopped", "running", "done", "waiting", "waiting", "running"]));
  expect([few.shown.map((t) => t.id), few.over, few.more, few.waiting]).toEqual([["3", "7"], { ...count(4, 2, 1), stopped: 1 }, 0, 2]);
  const busy = fewOf(many(Array.from({ length: FEW + 3 }, () => "running")));
  expect([busy.shown.length, busy.more]).toEqual([FEW, 3]);
  // Of an item on its way only the step it's at, and for a moment one that has just ended.
  const steps = many(["done", "running"]);
  expect([fewOf(steps, true).shown.map((t) => t.id), fewOf(steps, true, () => true).shown.map((t) => t.id)]).toEqual([["1"], ["0", "1"]]);
});

test("a workflow is one entry in the lists, without its subagents beside it", () => {
  const h = (id: string, workflow?: string): PlacedHelper => ({ id, task: id, state: "running", ms: 0, began: 0, steps: 0, tokens: 0, workflow });
  expect(topLevel([flow("running"), h("a1", "w1"), h("a2"), h("a3", "w9")]).map((x) => x.id)).toEqual(["w1", "a2", "a3"]);
  expect([isFlow(flow("running")), isFlow(h("a1")), isFlow({ ...h("a1"), flow: undefined })]).toEqual([true, false, false]);
});

test("words", () => {
  const f = (state: PlacedHelper["state"], c = count(4, 2, 1, 1)) => flowWords({ ...flow(state), flow: c }, 12_000);
  expect([f("running"), f("running", count(0)), f("stopping"), f("done"), f("failed"), f("stopped")]).toEqual([
    "2 done, 1 working, 1 failed, 12 s", "Beginning, 12 s", "Stopping\u2026", "Finished after 1 min, 4 subagents, 1 failed", "Failed after 1 min, 4 subagents", "Stopped after 1 min, 2 of 4 subagents done",
  ]);
  expect((["phase", "parallel", "pipeline", "item", "helper"] as const).map((k) => nameOf(treeOf([n("a", undefined, k)])[0]!, 2))).toEqual(["Phase 2", "Together", "Step by step", "Part 2", "A subagent"]);
});

test("what the script said, without the phases, which are in the tree", () => {
  const note = (id: string, text: string, sort = "other") => ({ kind: "note", id, at: 1, sort, text }) as unknown as Item;
  const items = [note("1", "Look"), note("2", "4 parts"), note("3", "It broke", "error"), { kind: "text", id: "4", at: 1, text: "All good." } as Item];
  expect(saidOf(items, SHOP)).toEqual({ log: ["4 parts"], error: "It broke", result: "All good." });
  expect(saidOf([], [])).toEqual({ log: [], error: null, result: null });
});

test("in the conversation: what it's about, its phase and how many are how far; and a plain step when the list doesn't have it", () => {
  const step: ToolItem = { kind: "tool", id: "c", at: 1, tool: "other", name: "workflow", what: "Check all", state: "ok" };
  const html = (list: PlacedHelper[]) => renderToStaticMarkup(
    <HasHelpersContext.Provider value><HelpersContext.Provider value={{ session: "s", byCall: byCall(list), still: false, open: () => {} }}><FlowStep item={step} fresh={false} /></HelpersContext.Provider></HasHelpersContext.Provider>,
  );
  const live = html([flow("running", { flow: { phase: "Look", ...count(4, 2, 1, 1) } })]);
  expect(live).toMatch(/Running a workflow:.*Check &lt;b&gt;all&lt;\/b&gt;.*Look:.*2 done, 1 working.*1 failed/);
  expect(live).toContain("Show the workflow beside the conversation");
  expect(html([flow("done")])).toMatch(/Ran a workflow:.*4 subagents, .*1 failed, .*1 min/);
  const plain = html([]);
  expect([plain.includes("Check all"), plain.includes("Show the workflow")]).toEqual([true, false]);
});
