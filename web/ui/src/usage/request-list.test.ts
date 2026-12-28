import { expect, test } from "bun:test";
import type { ModelRequest, RequestPage } from "@/lib/api";
import { separatorDay } from "@/lib/time";
import { append, arrived, begin, mostly, partsOf, refresh, show, speedOf, spoken, state, timesOf, why } from "./request-list";

const req = (id: number, o: Partial<ModelRequest> = {}): ModelRequest => ({
  id, at: id * 1000, person: { id: "a", name: "Ada" }, category: "chat", key: null, model: "m", modelName: "M", node: "attic", counts: true,
  input: 1000, cached: 900, disk: 0, added: null, output: 100, thinking: null, estimated: false, source: "memory",
  outcome: "done", error: null, waited: 200, first: 1500, paused: 0, wrote: 2500, took: 4100, ...o,
});
const page = (ids: number[], more = false, also: ModelRequest[] = []): RequestPage => ({ requests: ids.map((id) => req(id)), more, also, choices: { people: [], removed: false, keys: [], nodes: [] } });
const ids = (l: { rows: ModelRequest[] }) => l.rows.map((r) => r.id);

test("the parts of a prompt add up to it, and an unknown source isn't guessed", () => {
  expect(partsOf(req(1, { disk: 300 }))).toEqual([{ part: "memory", n: 600 }, { part: "disk", n: 300 }, { part: "new", n: 100 }]);
  expect(partsOf(req(1, { disk: null }))).toEqual([{ part: "cached", n: 900 }, { part: "new", n: 100 }]);
  expect(partsOf(req(1, { input: 0, cached: 0, disk: null }))).toEqual([]);
  expect([mostly(req(1)), mostly(req(1, { disk: null, source: null })), mostly(req(1, { input: 0, source: null }))]).toEqual(["memory", "cached", null]);
});

test("where it is, or how it ended", () => {
  const runs = { outcome: "running" } as const;
  expect([state(req(1, { ...runs, waited: null, first: null })), state(req(1, { ...runs, first: null })), state(req(1, runs)), state(req(1)), state(req(1, { outcome: "failed" })), state(req(1, { outcome: null }))])
    .toEqual(["Waiting", "Reading", "Writing", "Done", "Failed", ""]);
  expect([why("unreachable"), why("something_else")]).toEqual(["The node couldn't be reached.", "The node said: something else."]);
});

test("times: only those that are known, and the wait apart from the reading", () => {
  const say = (r: ModelRequest) => timesOf(r).map((t) => `${t.name} ${t.value}`);
  expect(say(req(1, { paused: 300 }))).toEqual(["Waited in the queue 200 ms", "Read the prompt 1.3 s", "Time to first token 1.5 s", "Wrote 2.5 s", "Paused for others 300 ms", "Total 4.1 s"]);
  expect(say(req(1, { outcome: null, waited: null, first: null, paused: null, wrote: null, took: null }))).toEqual([]);
  expect(say(req(1, { outcome: "running", waited: null, first: null, wrote: null }))).toEqual(["So far 4.1 s"]);
  expect([speedOf(req(1)), speedOf(req(1, { wrote: null }))]).toEqual(["40.0 tok/s", null]);
  expect(spoken(req(1), "4:47 PM", "Ada", "Chat")).toBe("4:47 PM, Ada, Chat, 1000 tokens in, 90% hot cache, 100 tokens out, first token after 1.5 s, 4.1 s in all, Done");
  expect(spoken(req(1, { input: 0, output: 0, source: null, first: null, took: null, outcome: null }), "t", "Ada", "Chat")).toBe("t, Ada, Chat, nothing read, 0 tokens out");
});

test("new ones go in while nobody reads, and wait while someone does", () => {
  const l = begin(page([5, 4, 3], true));
  expect(ids(refresh(l, page([6, 5, 4], true), true))).toEqual([6, 5, 4, 3]);
  const held = refresh(l, page([7, 6, 5], true), false);
  expect([ids(held), held.held.map((r) => r.id), held.gap]).toEqual([[5, 4, 3], [7, 6], false]);
  const again = refresh(held, { ...page([8, 7, 6]), more: true, requests: [req(8), req(7), req(6), req(5, { output: 7 })] }, false);
  expect(again.held.map((r) => r.id)).toEqual([8, 7, 6]); // each once
  expect(ids(show(again))).toEqual([8, 7, 6, 5, 4, 3]);
  expect(show(again)).toMatchObject({ held: [], more: true });
  expect(again.rows[0]!.output).toBe(7); // a row gets its newer numbers where it stands
});

test("which rows came in above: not older ones that were loaded, nor all of a list that began anew", () => {
  const rows = (...n: number[]) => n.map((id) => req(id));
  expect([arrived(rows(5, 4), rows(7, 6, 5, 4)), arrived(rows(5, 4), rows(5, 4, 3, 2)), arrived(rows(5, 4), rows(12, 11)), arrived([], rows(1)), arrived(rows(1), [])]).toEqual([[7, 6], [], [], [1], []]);
});

test("more new ones than a page holds: the list starts anew instead of leaving a hole", () => {
  const l = refresh(begin(page([5, 4, 3], true)), page([12, 11, 10], true), false);
  expect([ids(l), l.gap]).toEqual([[5, 4, 3], true]);
  expect(show(l)).toMatchObject({ rows: [{ id: 12 }, { id: 11 }, { id: 10 }], more: true, gap: false });
  expect(ids(refresh(begin(page([5, 4, 3], true)), page([12, 11, 10], true), true))).toEqual([12, 11, 10]);
});

test("what a filter no longer lets through goes, but only while nobody reads; older pages stay", () => {
  const l = begin(page([5, 4, 3]));
  const now = page([5, 3], false, [req(4, { outcome: "stopped" })]);
  expect(ids(refresh(l, now, false))).toEqual([5, 4, 3]);
  expect(ids(refresh(l, now, true))).toEqual([5, 3]);
  const long = append(begin(page([9, 8], true)), page([8, 7, 6]));
  expect([ids(long), long.more]).toEqual([[9, 8, 7, 6], false]);
  expect(ids(refresh(long, page([10, 9], true), true))).toEqual([10, 9, 8, 7, 6]);
  // One that only now fits and is older than the first rows goes to its place.
  expect(ids(refresh(begin(page([9, 5], true)), page([9, 7, 5], true), true))).toEqual([9, 7, 5]);
});

test("the days over the rows", () => {
  const now = new Date(2026, 11, 22, 15, 0);
  expect([22, 21, 18].map((d) => separatorDay(new Date(2026, 11, d, 9).getTime(), now))).toEqual(["Today", "Yesterday", "Friday, Dec 18"]);
});
