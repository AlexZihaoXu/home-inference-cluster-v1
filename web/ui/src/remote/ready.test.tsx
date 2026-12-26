// Helpers that are done and stay for messages: not among those that are over, wherever they stand.

import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { hears } from "./helpers.ts";
import { HelpersContext, HasHelpersContext, HelperSteps } from "./HelperSteps.tsx";
import { atWork, isReady, runs, several } from "./running.ts";
import { EMPTY, follow } from "./session.ts";
import type { PlacedHelper, ToolItem } from "./types.ts";
import { helperWords } from "./words.ts";

const h = (id: string, state: PlacedHelper["state"], more: Partial<PlacedHelper> = {}): PlacedHelper => ({ id, task: `Task of ${id}`, state, ms: 9000, steps: 2, tokens: 0, began: 0, ...more });
const ready = h("r", "done", { ready: true, tells: true });

test("it neither works nor is it over", () => {
  expect([isReady(ready), runs(ready), isReady(h("a", "done")), isReady(h("a", "running", { ready: true }))]).toEqual([true, false, false, false]);
  expect([atWork(ready), helperWords(ready), helperWords(h("a", "done"))]).toEqual(["Subagent ready", "Ready for messages, 2 steps", "Finished after 9 s, 2 steps"]);
  const a = h("a", "running"), w = h("w", "waiting"), command = { id: "bg-1", command: "x", state: "running" as const, ms: 1, began: 0 };
  expect([several([ready, ready]), several([a, ready]), several([w, ready, ready]), several([a, w, ready]), several([ready, command]), several([ready, h("x", "done")])])
    .toEqual(["2 subagents ready", "1 subagent working, 1 ready", "1 subagent waiting, 2 ready", "1 subagent working, 1 waiting, 1 ready", "1 subagent, 1 command", "1 subagent ready"]);
});

test("which can be written to: pi says so, an older one only takes messages for those at work", () => {
  const of = (tells: "work" | "all" | null) => [ready, h("a", "done", { tells: true }), h("a", "running"), h("a", "waiting", { tells: true }), h("a", "stopping")].map((x) => hears(x, tells));
  expect([of("all"), of("work"), of(null)]).toEqual([[true, true, false, true, false], [false, false, true, true, false], [false, false, false, false, false]]);
  const live = (more: object) => follow(EMPTY, [{ t: "replies", allowed: true, agents: true, steer: true, ...more }]).ready;
  expect([live({ ready: true }), live({}), EMPTY.ready]).toEqual([true, false, false]);
});

test("its step in the conversation says it", () => {
  const item: ToolItem = { kind: "tool", id: "1", at: 1, tool: "other", name: "agent", what: "x", state: "ok" };
  const step = (x: PlacedHelper) => renderToStaticMarkup(<HasHelpersContext.Provider value><HelpersContext.Provider value={{ session: "s", byCall: new Map([["1", x]]), still: false, open: () => {} }}><HelperSteps items={[item]} fresh={false} /></HelpersContext.Provider></HasHelpersContext.Provider>);
  expect([step(ready).includes("ready for messages"), step(h("a", "done")).includes("ready for messages")]).toEqual([true, false]);
});
