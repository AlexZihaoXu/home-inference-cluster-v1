import { describe, expect, test } from "bun:test";
import { MAX_SAVED, prepareHtml, readFrameMessage } from "./frame-protocol";
import { withUnit } from "./resolve";
import { LIMITS, packStore, parseStore, STATE_KEY, WidgetState, type Area } from "./state";
import { valuesToSend } from "./values";

const memory = (): Area & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};

describe("saved values", () => {
  test("survive a reload, message by message", () => {
    const area = memory();
    const a = new WidgetState("m1", area);
    a.set("guests", 7);
    a.save();
    const b = new WidgetState("m2", area);
    b.set("#0.1", ["+x"]);
    b.save();
    expect(new WidgetState("m1", area).get("guests")).toBe(7);
    expect(new WidgetState("m2", area).get("#0.1")).toEqual(["+x"]);
    expect(new WidgetState("m3", area).empty).toBe(true);
    a.set("guests", undefined);
    a.save();
    expect(Object.keys(parseStore(area.getItem(STATE_KEY)))).toEqual(["m2"]);
  });
  test("malformed storage is as good as none", () => {
    for (const raw of [null, "", "{", "null", "[]", "5", '{"m":5}', '{"m":{"t":"x","v":{}}}', '{"m":{"t":1,"v":[]}}']) expect(parseStore(raw)).toEqual({});
  });
  test("names of an object's own don't come from its prototype", () => {
    const s = new WidgetState("m", memory());
    for (const k of ["constructor", "__proto__", "toString"]) expect(s.get(k)).toBeUndefined();
    s.set("__proto__", 5);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
  test("limits: the newest messages stay, a huge one isn't kept", () => {
    const store = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`m${i}`, { t: i, v: { a: "x".repeat(100) } }]));
    const kept = parseStore(packStore({ ...store, big: { t: 999, v: { a: "x".repeat(LIMITS.message) } } }));
    expect(Object.keys(kept).length).toBe(LIMITS.messages);
    expect(kept.m299).toBeDefined();
    expect(kept.m0).toBeUndefined();
    expect(kept.big).toBeUndefined();
    const many = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`m${i}`, { t: i, v: { a: "x".repeat(10_000) } }]));
    expect(packStore(many).length).toBeLessThanOrEqual(LIMITS.total);
  });
  test("a blocked or full storage isn't fatal", () => {
    const s = new WidgetState("m", { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("full"); } });
    s.set("a", 1);
    s.save();
    expect(s.get("a")).toBe(1);
  });
});

describe("values that go along with a message", () => {
  const widget = '<widget title="Exam">\n<slider name="ll" label="LL(1)" value={50} min={0} max={100} unit="%"/>\n<slider name="ra" label="Regex" value={50} min={0} max={100} unit="%"/>\n<stat label="Grade" value={pct((ll + ra) / 2)}/>\n</widget>';
  const states = new Map<string, WidgetState>();
  const stateOf = (id: string) => states.get(id) ?? states.set(id, new WidgetState(id, null)).get(id)!;
  const user = (id: string, widgetValues: unknown = null) => ({ id, role: "user" as const, content: "q", widgetValues: widgetValues as never });
  const reply = (id: string) => ({ id, role: "assistant" as const, content: widget });
  test("nothing while nothing is changed", () => expect(valuesToSend([user("u1"), reply("a1")], false, stateOf)).toBeUndefined());
  test("the changed widget, once", () => {
    stateOf("a1").set("ll", 75);
    const v = valuesToSend([user("u1"), reply("a1")], false, stateOf)!;
    expect(v).toEqual([{ message: "a1", widget: "Exam", set: [["LL(1)", "75%"], ["Regex", "50%"]], shows: [["Grade", "62.5%"]] }]);
    // Sent with u2; for u3 there's nothing new …
    const path = [user("u1"), reply("a1"), user("u2", v), reply("a2")];
    expect(valuesToSend(path, false, stateOf)).toBeUndefined();
    // … until something changes, also back to how it was.
    stateOf("a1").set("ll", 50);
    expect(valuesToSend(path, false, stateOf)![0]!.set[0]).toEqual(["LL(1)", "50%"]);
    // An edit of u2 looks only at what came before it.
    stateOf("a1").set("ll", 80);
    expect(valuesToSend(path.slice(0, 2), false, stateOf)![0]!.set[0]).toEqual(["LL(1)", "80%"]);
  });
});

test("numbers with their units", () => {
  const t = (n: number, u?: string, step?: number) => withUnit(n, u, step);
  expect([t(500, "$"), t(1234.5, "$"), t(12.5, "$"), t(5, "%"), t(2.5, "%"), t(30, "years"), t(1, "years"), t(1, "class"), t(1500), t(4.57, "×"), t(20, "°C"), t(0.17, "$/kWh", 0.01), t(3, "$/gal"), t(7, "CAD")]).toEqual(
    ["$500", "$1,235", "$12.50", "5%", "2.5%", "30 years", "1 year", "1 class", "1,500", "4.57×", "20°C", "$0.17/kWh", "$3/gal", "CA$7"]);
});

describe("messages from an app's frame", () => {
  test("only the known shapes", () => {
    for (const v of [null, 5, "ready", [], {}, { w: "x" }, { w: "height" }, { w: "height", h: "5" }, { w: "height", h: NaN }, { w: "height", h: -1 }, { w: "ask" }, { w: "ask", text: "  " }, { w: "ask", text: { a: 1 } }, { w: "save", data: [1] }, { w: "save", data: { a: 1 } }, { w: "save", data: { a: "x".repeat(MAX_SAVED) } }, { w: "error" }, { w: "pong" }, { type: "ready" }]) expect(readFrameMessage(v)).toBe(null);
    expect(readFrameMessage({ w: "height", h: 1e9, extra: 1 })).toEqual({ w: "height", h: 20_000 });
    expect((readFrameMessage({ w: "ask", text: "x".repeat(5000) }) as { text: string }).text.length).toBe(1000);
    expect(readFrameMessage({ w: "save", data: { best: "12" } })).toMatchObject({ data: { best: "12" } });
  });
  test("heights in vh don't follow the frame", () => {
    expect(prepareHtml("min-height:100vh;height: 50.5dvh; .vhx{} 10vw")).toBe("min-height:calc(var(--vh, 6.4px) * 100);height: calc(var(--vh, 6.4px) * 50.5); .vhx{} 10vw");
  });
});
