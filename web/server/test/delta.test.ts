import { expect, test } from "bun:test";
import { delta, deltaSoFar } from "../src/files/delta.ts";

const t = (s: string) => s.split("").join("\n");
/** The longest common part the slow, sure way. */
function sure(a: string[], b: string[]) {
  const m = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i]![j] = a[i - 1] === b[j - 1] ? m[i - 1]![j - 1]! + 1 : Math.max(m[i - 1]![j]!, m[i]![j - 1]!);
  const same = m[a.length]![b.length]!;
  return { added: b.length - same, removed: a.length - same };
}

test("lines added and removed", () => {
  expect(delta("a\nb\n", "a\nb\n")).toEqual({ added: 0, removed: 0 });
  expect(delta("a\nb\n", "a\nb")).toEqual({ added: 0, removed: 0 }); // only the last newline
  expect(delta("", "a\nb\n")).toEqual({ added: 2, removed: 0 });
  expect(delta("a\nb\n", "")).toEqual({ added: 0, removed: 2 });
  expect(delta("a\nb\nc\n", "a\nX\nc\n")).toEqual({ added: 1, removed: 1 });
  expect(delta("a\nc\n", "a\nb\nc\n")).toEqual({ added: 1, removed: 0 });
});
test("as few as possible, for any two texts", () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let i = 0; i < 1500; i++) {
    const [a, b] = [0, 0].map(() => Array.from({ length: 1 + rnd(14) }, () => "abcd"[rnd(4)]!)) as [string[], string[]];
    expect(delta(a.join("\n"), b.join("\n"))).toEqual(sure(a, b));
  }
});
test("two large texts with nothing in common take no time", () => {
  const big = (p: string) => Array.from({ length: 20_000 }, (_, i) => `${p}${i}`).join("\n");
  const at = performance.now();
  expect(delta(big("a"), big("b"))).toEqual({ added: 20_000, removed: 20_000 });
  expect(performance.now() - at).toBeLessThan(2000);
});
test("an edit while it's written: the numbers only go up", () => {
  const whole = [{ oldText: t("abc"), newText: t("aXYc") }, { oldText: t("de"), newText: t("d") }];
  expect(deltaSoFar(undefined, false)).toEqual({ added: 0, removed: 0 });
  expect(deltaSoFar([{ oldText: t("abc") }], false)).toEqual({ added: 0, removed: 0 });
  expect(deltaSoFar([{ oldText: t("abc"), newText: "a\nX" }], false)).toEqual({ added: 1, removed: 0 });
  expect(deltaSoFar(whole, false)).toEqual({ added: 2, removed: 1 });
  expect(deltaSoFar(whole, true)).toEqual({ added: 2, removed: 2 });
});
