import { expect, test } from "bun:test";
import { effortOf, readEfforts, saveEfforts, withEffort } from "./chat-effort";

const store = (v: string | null = null) => {
  let s = v;
  return { getItem: () => s, setItem: (_: string, x: string) => void (s = x) };
};

test("each chat keeps its own effort; unknown chats have none", () => {
  const st = store();
  saveEfforts(st, withEffort(withEffort(withEffort([], "a", "high"), "b", "xhigh"), "a", "none"));
  const e = readEfforts(st);
  expect(effortOf(e, "a")).toBe("none");
  expect(effortOf(e, "b")).toBe("xhigh");
  expect(effortOf(e, "new")).toBeNull();
});

test("bad data is ignored and old chats are dropped", () => {
  expect(readEfforts(store("{oops"))).toEqual([]);
  expect(readEfforts(store('{"a":1}'))).toEqual([]);
  expect(readEfforts(store('[["a","low"],["b"],3,["c",4]]'))).toEqual([["a", "low"]]);
  let e: Array<[string, string]> = [];
  for (let i = 0; i < 250; i++) e = withEffort(e, `c${i}`, "high");
  expect(e).toHaveLength(200);
  expect(effortOf(e, "c0")).toBeNull();
  expect(effortOf(e, "c249")).toBe("high");
});
