import { describe, expect, test } from "bun:test";
import type { EngineOption } from "@/lib/api";
import { changesShown, gigabytes, memoryFor, numberIn, said, shown, sizesShown, slotSizes, withSizes, wrongWith } from "./text";

describe("the engine's settings", () => {
  test("numbers as people type them", () => {
    const cases: Array<[string, number | null]> = [["307200", 307200], [" 307,200 ", 307200], ["307 200", 307200], ["1,5", 1.5], ["1.5", 1.5], ["0", 0], ["", null], ["12k", null], ["1e5", null], ["-1", -1]];
    for (const [text, n] of cases) expect([text, numberIn(text)]).toEqual([text, n]);
  });
  test("what is wrong with a value", () => {
    const ctx: EngineOption = { type: "integer", minimum: 4096, maximum: 1048576 };
    expect(wrongWith(8192, ctx)).toBeNull();
    expect(wrongWith(100, ctx)).toBe("Use 4,096 to 1,048,576.");
    expect(wrongWith(8192.5, ctx)).toBe("Enter a whole number.");
    expect(wrongWith(null, ctx)).toBe("Enter a number.");
    expect(wrongWith("4:x", { type: "string", pattern: "^$|^\\d+:\\d+$" })).toBe("This doesn't have the right form.");
    expect(wrongWith("anything", { type: "string", pattern: "(?<broken" })).toBeNull();
  });
  test("one this app doesn't know shows the node's words, under Advanced", () => {
    expect(said("new_thing", { type: "boolean", description: "Something new (--new)" })).toEqual({ group: "advanced", title: "new_thing", text: "Something new (--new)" });
    expect(said("toString", { type: "boolean" }).title).toBe("toString");
    expect(shown(307200, said("ctx", { type: "integer" }))).toBe("307,200 tokens");
  });
  test("slots of different sizes are one thing, though they are three settings", () => {
    const now = { ctx: 307200, slots: 2, slot_ctx: "", kv: "q8_0" };
    const next = withSizes(now, [196608, 196608, 196608, 393216]);
    expect(next).toEqual({ ctx: 393216, slots: 4, slot_ctx: "196608,196608,196608,393216", kv: "q8_0" });
    expect([slotSizes(now), slotSizes(next)]).toEqual([[307200, 307200], [196608, 196608, 196608, 393216]]);
    expect(withSizes(next, [8192, 8192, 8192])).toEqual({ ctx: 8192, slots: 3, slot_ctx: "", kv: "q8_0" }); // equal ones the old way
    expect(slotSizes({ ctx: 4096, slots: 1 })).toEqual([4096]); // an older node
    expect(sizesShown(slotSizes(next))).toBe("3 of 196,608 and 1 of 393,216 tokens");
    expect(sizesShown([64000, 393216, 192000, 64000])).toBe("2 of 64,000, 1 of 192,000 and 1 of 393,216 tokens");
    const schema: Record<string, EngineOption> = { ctx: { type: "integer" }, slots: { type: "integer" }, slot_ctx: { type: "string" }, kv: { type: "string" } };
    expect(changesShown(now, { ...next, kv: "q4_0" }, schema)).toBe("Slots: 3 of 196,608 and 1 of 393,216 tokens, Precision of the context q4_0");
    const { slot_ctx: _, ...older } = schema;
    expect(changesShown({ ctx: 8192, slots: 2 }, { ctx: 8192, slots: 3 }, older)).toBe("Replies at the same time 3");
  });
  test("what other sizes do to the memory, with a warning close to the watchdog's limit", () => {
    const GB = 2 ** 30;
    const cost = { token: 6400, slot: 200_000_000 };
    const now = [307200, 307200];
    const four = [196608, 196608, 196608, 393216];
    const machine = (free: number) => ({ memoryFree: free * GB, memoryLimit: 2.5 * GB });
    expect(memoryFor(four, now, cost, machine(9))).toEqual({ text: "Takes about 2.6 GB more memory than now, so about 6.4 GB stays free.", close: false });
    expect(memoryFor(four, now, cost, machine(5.8))).toEqual({ text: "Takes about 2.6 GB more memory than now, so about 3.2 GB stays free. That's close: the watchdog stops the engine when less than 2.5 GB is left.", close: true });
    expect(memoryFor(four, now, cost, machine(4))!.text).toContain("This will probably not work.");
    expect(memoryFor(now, four, cost, machine(4))).toEqual({ text: "Takes about 2.6 GB less memory than now.", close: false });
    expect(memoryFor(four, now, cost, null)).toEqual({ text: "Takes about 2.6 GB more memory than now.", close: false });
    expect(memoryFor(four, now, null, machine(4))).toBeNull(); // a node that doesn't say
    expect(memoryFor(now, now, cost, machine(4))).toBeNull();
  });
  test("sizes", () => expect([gigabytes(0.4 * 2 ** 30), gigabytes(63.7 * 2 ** 30)]).toEqual(["0.4", "64"]));
});
