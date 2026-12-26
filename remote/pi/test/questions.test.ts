import { expect, test } from "bun:test";
import { Questions } from "../hic-core/src/questions.ts";

const tick = (ms = 1) => new Promise((r) => setTimeout(r, ms));
function setup(whole = true) {
  const open: { resolve: (v: any) => void; opts: any }[] = [];
  const dialog = (none: unknown) => (_a: string, _b?: any, opts?: any) => new Promise<any>((resolve) => { open.push({ resolve, opts }); opts?.signal?.addEventListener("abort", () => resolve(none)); });
  const ui = { select: dialog(undefined), confirm: dialog(false), input: dialog(undefined) } as any;
  const before = { ...ui }, told: any[] = [], waits: boolean[] = [], answers: any[] = [];
  const q = new Questions({ tell: (x) => told.push(x), whole: () => whole, waiting: (s) => waits.push(s !== undefined), answered: (a) => answers.push(a) });
  q.wrap(ui);
  return { ui, before, told, waits, answers, q, open };
}

test("answered in pi: HIC hears it, and that it's over", async () => {
  const { ui, told, waits, q, open } = setup();
  const r = ui.select("Where?", ["Here", "There"]);
  expect(told[0]).toMatchObject({ title: "Where?", options: ["Here", "There"], input: false });
  open[0]!.resolve("There");
  expect(await r).toBe("There");
  expect(told[1]).toMatchObject({ id: told[0].id, answer: "There", by: "pi" });
  expect(waits.at(-1)).toBe(false);
  expect(q.answer(told[0].id, { choice: 0 })).toBe("answered");
});

test("answered in HIC: pi's dialog closes, two in a row", async () => {
  const { ui, told, answers, q, open } = setup();
  const r = ui.select("Where?", ["Here", "There"], { timeout: 5 });
  expect(open[0]!.opts.timeout).toBe(5);
  expect(q.answer(told[0].id, { choice: 7 })).toBe("answered");
  expect(q.answer(told[0].id, { text: "Here" })).toBe("answered");
  expect(q.answer(told[0].id, { choice: 1 })).toBeUndefined();
  expect(await r).toBe("There");
  expect(open[0]!.opts.signal.aborted).toBe(true);
  const c = ui.confirm("Sure?", "Really");
  expect(told.at(-1)).toMatchObject({ title: "Sure?", text: "Really", options: ["Yes", "No"] });
  q.answer(told.at(-1).id, { choice: 0 });
  expect(await c).toBe(true);
  // What is typed isn't told to anyone.
  const i = ui.input("Token?");
  q.answer(told.at(-1).id, { text: "abc" });
  expect(await i).toBe("abc");
  expect(JSON.stringify([told, answers])).not.toContain("abc");
  expect(answers).toEqual(["There", "Yes", undefined]);
});

test("the extension's own way to close it still works, and dismiss is Escape", async () => {
  const { ui, told, q } = setup();
  const a = new AbortController(), r = ui.confirm("A", "", { signal: a.signal });
  a.abort();
  expect(await r).toBe(false);
  expect(told.at(-1)).toMatchObject({ answer: "No", by: "pi" });
  const s = ui.select("B", ["x"]);
  q.dismiss();
  expect(await s).toBeUndefined();
});

test("a dialog of its own making is told without a way to answer, but not what only loads", async () => {
  const { told, q } = setup();
  q.began("custom", undefined);
  await tick();
  q.ended();
  expect(told).toEqual([]);
  q.began("editor", "Edit");
  expect(told[0]).toMatchObject({ title: "Edit", options: [], input: false });
  expect(q.answer(told[0].id, { text: "x" })).toBe("answered");
  q.ended();
  expect(told.length).toBe(2);
});

test("ours aren't told, everything is as it was in the end, and a ui that can't be changed is left alone", async () => {
  const { ui, before, told, q, open } = setup();
  q.own = true;
  void ui.select("ours", ["a"]);
  expect(told).toEqual([]);
  q.own = false;
  const r = ui.select("open", ["a"]);
  q.close();
  expect(ui).toEqual(before);
  open[1]!.resolve("a");
  expect(await r).toBe("a");
  const ice = Object.freeze({ ...before });
  new Questions({ tell: () => {}, whole: () => true, waiting: () => {}, answered: () => {} }).wrap(ice as any);
  // Somebody wrapped it after us: theirs stays.
  const s = setup(), theirs = (...x: unknown[]) => s.ui;
  s.ui.select = theirs;
  s.q.close();
  expect(s.ui.select).toBe(theirs);
});

test("a question that HIC doesn't show in full can only be answered in pi", async () => {
  const { ui, told, q, open } = setup(false);
  const r = ui.confirm("Run it?", "TOKEN=…");
  expect(told[0].there).toBe(true);
  expect(q.answer(told[0].id, { choice: 0 })).toBe("there");
  expect(open[0]!.opts.signal.aborted).toBe(false);
  open[0]!.resolve(false);
  expect(await r).toBe(false);
  expect(told.at(-1)).toMatchObject({ there: true, answer: "No", by: "pi" });
});
