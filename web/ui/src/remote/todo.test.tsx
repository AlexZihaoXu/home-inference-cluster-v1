import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { EMPTY, follow } from "./session.ts";
import { ToolLine } from "./Steps.tsx";
import { TodoBox, TodoStrip } from "./TodoStrip.tsx";
import type { Todo, ToolItem } from "./types.ts";

const LIST: Todo[] = [{ text: "Find it", state: "done" }, { text: "Fix it", now: "Fixing it", state: "now" }, { text: "Test it", state: "open" }];
const words = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\|[|\s]*/g, "|");
const box = (list: Todo[], open = false, still = false) => renderToStaticMarkup(<TodoBox list={list} open={open} still={still} onOpen={() => {}} />);

test("the list is the one that was told last", () => {
  expect(EMPTY.todos).toEqual([]);
  const l = follow(EMPTY, [{ t: "todos", list: LIST }]);
  expect(l.todos).toEqual(LIST);
  // It stays while the connection is away.
  expect(follow(l, [{ t: "gone", why: "lost" }]).todos).toEqual(LIST);
  expect(follow(l, [{ t: "todos", list: [] }]).todos).toEqual([]);
});

test("one line: how far, and what pi is at", () => {
  expect(words(box(LIST))).toBe("|1 of 3|Fixing it|");
  expect(words(box([LIST[0]!, LIST[2]!]))).toBe("|1 of 2|Test it|");
  expect(words(box([LIST[0]!]))).toBe("|1 of 1|All done|");
  expect(box(LIST)).toContain('aria-label="To-do list"');
});

test("unfolded: every item, with how it is also for who can't see it", () => {
  const html = box(LIST, true);
  expect(words(html)).toContain("|Find it|(done)|Fixing it|(in progress)|Test it|(to do)|");
  expect(html).toContain("animate-spin");
  expect(html).not.toContain("data-still");
  expect(box(LIST, true, true)).toContain("data-still");
});

test("when pi has stopped, what it was at has a pause sign, and nothing says that it's being done", () => {
  const html = renderToStaticMarkup(<TodoBox list={LIST} open still paused onOpen={() => {}} />);
  expect(words(html)).toContain("|Find it|(done)|Fix it|(paused)|Test it|(to do)|");
  expect([html.includes("animate-spin"), html.includes("lucide-circle-pause")]).toEqual([false, true]);
});

test("what is blocked has a sign and its reason, also in the line when nothing else is going on", () => {
  const list: Todo[] = [LIST[0]!, { text: "Fix it", now: "Fixing it", state: "blocked", why: "Waiting for your choice" }, LIST[2]!];
  expect(words(box(list))).toBe("|1 of 3|Waiting for your choice|");
  expect(words(box(list, true))).toContain("|Fix it|Waiting for your choice|(blocked)|");
  expect(box(list)).toContain("lucide-circle-alert");
  expect(words(box([...list, LIST[1]!]))).toBe("|1 of 4|Fixing it|");
});

test("only there with something to do", () => {
  const strip = (list: Todo[]) => renderToStaticMarkup(<TodoStrip list={list} still={false} />);
  expect([strip([]), strip([LIST[0]!])]).toEqual(["", ""]);
  expect(words(strip(LIST))).toBe("|1 of 3|Fixing it|");
});

test("its step in the conversation says what changed", () => {
  const step = (more: Partial<ToolItem>) => words(renderToStaticMarkup(<ToolLine fresh={false} item={{ kind: "tool", id: "a", at: 1, tool: "other", name: "todo_write", state: "ok", ...more }} />));
  expect(step({ what: "Done: Fix it: the form" })).toBe("|Done:|Fix it: the form|");
  expect(step({ what: "Blocked: Waiting for you" })).toBe("|Blocked:|Waiting for you|");
  expect(step({ what: "Wrote a to-do list" })).toBe("|Wrote a to-do list|");
  expect(step({ state: "running" })).toBe("|Updating the to-do list|");
  expect(step({ state: "error", out: "Item 1 has no content." })).toBe("|Couldn&#x27;t update the to-do list|");
  expect(step({})).toBe("|Updated the to-do list|");
});
