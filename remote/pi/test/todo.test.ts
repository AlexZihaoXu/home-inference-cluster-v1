// The to-do list: what the model may write, what people see of it, and when it's reminded.

import { expect, test } from "bun:test";
import "./pi.ts";
import { Mapping } from "../hic-core/src/items.ts";
import { todoLines } from "../hic-todos/src/look.ts";

const { EVERY, lastList, listOf, REMINDER, TODO, TodoList } = await import("../hic-todos/src/todo.ts");

type Json = Record<string, any>;
const item = (content: string, status = "pending", activeForm?: string): Json => ({ content, status, ...(activeForm ? { activeForm } : {}) });
const LIST = [item("Find it", "completed"), item("Fix it", "in_progress", "Fixing it"), item("Test it")];

function make(o: { waits?: boolean } = {}) {
  const tools = new Map<string, Json>(), branch: Json[] = [];
  const pi: Json = { registerTool: (t: Json) => tools.set(t.name, t) }, ctx: Json = { sessionManager: { getBranch: () => branch } };
  let changes = 0;
  const t = new TodoList(pi as never, { waits: () => o.waits === true, changed: () => { changes++; } });
  t.begin(ctx as never);
  const write = async (todos: unknown) => {
    const r = await tools.get(TODO)!.execute("c", { todos });
    branch.push({ type: "message", message: { role: "toolResult", toolName: TODO, isError: false, ...structuredClone(r) } });
    t.turn({ outcome: "completed", toolResults: [{ toolName: TODO }] });
    return r;
  };
  const step = (n = 1, outcome = "completed") => t.turn({ outcome, entries: [], toolResults: Array.from({ length: n }, () => ({ toolName: "bash" })) })?.entries as Json[] | undefined;
  return { t, tools, branch, ctx, write, step, end: (outcome = "completed") => t.settles({ outcome, entries: [] }) as Json | undefined, changes: () => changes };
}

test("a list is taken whole, or not at all with the reason", async () => {
  expect(listOf(LIST)).toEqual([{ text: "Find it", state: "done" }, { text: "Fix it", now: "Fixing it", state: "now" }, { text: "Test it", state: "open" }]);
  expect(listOf([item("a\n\u001b[31mb")])).toEqual([{ text: "a b", state: "open" }]);
  for (const [bad, why] of [["x", "whole list"], [[item(" ")], "Item 1 has no content"], [[item("a"), item("b", "toString")], "Item 2: status"], [Array(51).fill(item("a")), "At most 50"], [[item("a", "blocked")], "Item 1 is blocked: say in reason"]] as const) expect(listOf(bad)).toContain(why);
  const m = make();
  await m.write(LIST);
  expect(m.write([item("")])).rejects.toThrow("The list stays as it was");
  expect(m.t.list).toHaveLength(3);
});

test("what changed is said in a few words, and the page gets it instead of the call", async () => {
  const m = make(), said = async (l: Json[]) => (await m.write(l)).details.said;
  expect(await said(LIST)).toBe("Wrote a to-do list");
  expect(await said([...LIST, item("Write it down")])).toBe("Updated the to-do list");
  expect(await said(LIST.map((t) => ({ ...t, status: "completed" })))).toBe("Done: Fix it, Test it");
  expect(await said([item("Another thing")])).toBe("Wrote a to-do list");
  expect(await said([])).toBe("Cleared the to-do list");
  const map = new Mapping(), call = { role: "assistant", timestamp: 5, content: [{ type: "toolCall", id: "x", name: TODO, arguments: { todos: LIST } }] };
  expect(map.message(call as never)).toMatchObject([{ kind: "tool", name: TODO, what: "", state: "running" }]);
  const done = map.tool("x", { content: [{ type: "text", text: "Saved" }], details: { said: "Done: Fix it" } } as never, "ok")!;
  expect(done).toMatchObject({ what: "Done: Fix it", state: "ok" });
  expect(done.out).toBeUndefined();
});

test("the list is the one that the branch ends with", async () => {
  const m = make();
  await m.write(LIST);
  const other = make();
  other.branch.push(...m.branch, { type: "message", message: { role: "toolResult", toolName: TODO, isError: true, details: {} } }, { type: "message", message: { role: "user", content: "go on" } });
  other.t.begin(other.ctx as never);
  expect(other.t.list).toEqual(m.t.list);
  // Back to before it was written.
  other.branch.length = 0;
  other.t.begin(other.ctx as never);
  expect(other.t.list).toEqual([]);
  expect(lastList([{ type: "message", message: { role: "toolResult", toolName: TODO, details: { todos: "broken" } } }] as never)).toEqual([]);
});

test("reminded after so many steps without a change, and again, but only with something open", async () => {
  const m = make();
  expect(m.step(50)).toBeUndefined();
  await m.write(LIST);
  for (let i = 1; i < EVERY; i++) expect(m.step()).toBeUndefined();
  const [r] = m.step()!;
  expect(r).toMatchObject({ type: "custom_message", customType: REMINDER, display: false });
  expect(r!.content).toContain(`hasn't changed for ${EVERY} steps`);
  expect(r!.content).toContain("[x] Find it\n[in progress] Fix it\n[ ] Test it");
  expect(m.step(EVERY - 1)).toBeUndefined();
  expect(m.step()).toHaveLength(1);
  // A change begins the count anew.
  m.step(EVERY - 1);
  await m.write([...LIST, item("More")]);
  expect(m.step(EVERY - 1)).toBeUndefined();
  expect(m.step(1, "aborted")).toBeUndefined();
  await m.write(LIST.map((t) => ({ ...t, status: "completed" })));
  expect(m.step(EVERY * 2)).toBeUndefined();
});

test("after the conversation was summarized it's told with the next step", async () => {
  const m = make();
  await m.write(LIST);
  m.t.shortened();
  const [r] = m.step()!;
  expect(r!.content).toContain("was summarized");
  expect(m.step()).toBeUndefined();
});

test("asked once before it finishes with open items", async () => {
  const m = make();
  m.step();
  expect(m.end()).toBeUndefined();
  await m.write(LIST);
  expect(m.end("aborted")).toBeUndefined();
  m.step();
  expect(m.end()).toMatchObject({ continue: true, entries: [{ display: false, content: expect.stringContaining("about to finish") }] });
  // The same list isn't asked about again, also not after more work.
  m.step();
  expect(m.end()).toBeUndefined();
  await m.write([LIST[0]!, item("Fix it", "completed"), item("Test it")]);
  expect(m.end()).toMatchObject({ continue: true });
  // Only words: nothing was done since.
  await m.write([item("New")]);
  m.end();
  expect(m.end()).toBeUndefined();
  const waits = make({ waits: true });
  await waits.write(LIST);
  expect(waits.end()).toBeUndefined();
});

test("what is blocked says why, is no reason to ask before it finishes, and is asked about once something new came", async () => {
  const m = make(), stuck = [item("Find it", "completed"), { ...item("Fix it", "blocked", "Fixing it"), reason: "Waiting for\nyour choice" }, item("Test it")];
  await m.write(LIST);
  const r = await m.write(stuck);
  expect(r.details.said).toBe("Blocked: Waiting for your choice");
  expect(r.content[0].text).toContain("What is blocked waits");
  expect(m.t.list[1]).toEqual({ text: "Fix it", now: "Fixing it", state: "blocked", why: "Waiting for your choice" });
  expect(lastList(m.branch as never)).toEqual(m.t.list as never);
  // A reason is only for what is blocked.
  expect(listOf([{ ...item("a"), reason: "x" }])).toEqual([{ text: "a", state: "open" }]);
  m.step();
  expect(m.end()).toBeUndefined();
  // The user has answered: asked with the next step, once.
  m.t.prompted();
  const [q] = m.step()!;
  expect(q!.content).toContain("[blocked] Fix it (Waiting for your choice)");
  expect(m.step()).toBeUndefined();
  // Not if it says so by itself, and not without anything blocked.
  m.t.prompted();
  await m.write(LIST);
  expect(m.step()).toBeUndefined();
  m.t.prompted();
  expect(m.step()).toBeUndefined();
  // With another item in progress it's asked as always.
  await m.write([stuck[1], item("Test it", "in_progress")]);
  expect(m.end()).toMatchObject({ continue: true });
  expect(todoLines(m.t.list).map((l) => l.map((p) => p.text).join(""))).toEqual(["0 of 2 done", "! Fix it Waiting for your choice", "■ Test it"]);
});

test("a list that is done goes with the user's next word", async () => {
  const m = make();
  await m.write(LIST);
  m.t.prompted();
  expect(m.t.list).toHaveLength(3);
  await m.write(LIST.map((t) => ({ ...t, status: "completed" })));
  m.t.prompted();
  expect(m.t.list).toEqual([]);
});

test("in the terminal: what is around the current item, in at most six lines", () => {
  const lines = (n: number, done: number) => todoLines(Array.from({ length: n }, (_, i) => ({ text: `t${i + 1}`, ...(i === done ? { now: `doing t${i + 1}` } : {}), state: i < done ? "done" as const : i === done ? "now" as const : "open" as const }))).map((l) => l.map((p) => p.text).join(""));
  expect(lines(0, 0)).toEqual([]);
  expect(lines(3, 3)).toEqual(["✓ 3 of 3 done"]);
  expect(lines(3, 1)).toEqual(["1 of 3 done", "✓ t1", "■ doing t2", "□ t3"]);
  expect(lines(9, 0)).toEqual(["0 of 9 done", "■ doing t1", "□ t2", "□ t3", "□ t4", "  and 5 more"]);
  expect(lines(9, 4)).toEqual(["4 of 9 done", "✓ t4", "■ doing t5", "□ t6", "□ t7", "  and 2 more"]);
  expect(lines(9, 8)).toEqual(["8 of 9 done", "✓ t6", "✓ t7", "✓ t8", "■ doing t9"]);
});

test("above the input: drawn while there is a list, again when it's different, and gone with it", () => {
  let changes = 0, drawn = 0;
  const widgets: unknown[] = [], t = new TodoList({ registerTool: () => {} } as never, { waits: () => false, changed: () => { changes++; } }), branch = [{ type: "message", message: { role: "toolResult", toolName: TODO, isError: false, details: { todos: [item("Find it", "completed")] } } }];
  const ctx = { mode: "tui", sessionManager: { getBranch: () => branch }, ui: { setWidget: (_: string, w: unknown) => { widgets.push(w); if (typeof w === "function") w({ requestRender: () => { drawn++; } }, {}); } } } as never;
  t.begin(ctx);
  t.begin(ctx, false);
  expect([widgets.length, drawn]).toEqual([1, 1]);
  t.prompted();
  expect([widgets.length, widgets.at(-1), changes]).toEqual([2, undefined, 3]);
});

test("a list that only gets longer: finished items of earlier work are to go, unless the user wants them", async () => {
  const m = make(), said = async (l: Json[]) => (await m.write(l)).content[0].text as string, HINT = "leave them out with the next update, unless the user wants to keep them";
  const old = ["a", "b", "c"].map((t) => item(t, "completed"));
  expect(await said([...old.slice(0, 2), item("c", "in_progress"), item("d")])).not.toContain(HINT);
  expect(await said([...old, item("d", "in_progress")])).not.toContain(HINT); // the same work goes on
  expect(await said([...old, item("d", "in_progress"), item("e")])).toContain(HINT);
  expect(await said([...old, item("d", "completed"), item("e", "in_progress")])).not.toContain(HINT);
  expect(await said([item("e", "completed"), item("f", "in_progress")])).not.toContain(HINT);
  expect(await said([])).toBe("The list is empty now.");
});
