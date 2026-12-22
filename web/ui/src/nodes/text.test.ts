import { describe, expect, test } from "bun:test";
import type { EngineOption } from "@/lib/api";
import { gigabytes, numberIn, said, shown, wrongWith } from "./text";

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
  test("sizes", () => expect([gigabytes(0.4 * 2 ** 30), gigabytes(63.7 * 2 ** 30)]).toEqual(["0.4", "64"]));
});
