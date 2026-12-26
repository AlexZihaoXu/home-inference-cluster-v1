import { expect, test } from "bun:test";
import { FRAME, Glide, step, type Moving } from "../hic-core/src/glide.ts";

test("a step: near in half a second, never past it, and the same way however often it's drawn", () => {
  const go = (from: number, to: number, fps: number, seconds: number) => { let m: Moving = { at: from, speed: 0 }; const way: number[] = []; for (let i = 0; i < Math.round(seconds * fps); i++) way.push((m = step(m, to, 1 / fps)).at); return way; };
  for (const [from, to] of [[100, 450], [450, 100], [3, 4]] as const) {
    const way = go(from, to, 30, 1), up = to > from;
    expect(way.every((v, i) => (up ? v <= to && v >= (way[i - 1] ?? from) : v >= to && v <= (way[i - 1] ?? from)))).toBe(true);
    expect(way.at(-1)).toBe(to);
    expect(Math.abs(go(from, to, 30, 0.5).at(-1)! - to)).toBeLessThanOrEqual(Math.max(1, Math.abs(to - from) * 0.02));
  }
  for (const s of [0.1, 0.2, 0.4]) expect(Math.abs(go(0, 1000, 30, s).at(-1)! - go(0, 1000, 120, s).at(-1)!)).toBeLessThan(0.01);
  // The computer was busy for 5 s: it doesn't jump.
  expect(step({ at: 0, speed: 0 }, 1000, 5).at).toBeLessThan(500);
  // Turned around on its way, it doesn't pass either.
  let m: Moving = { at: 0, speed: 0 };
  for (let i = 0; i < 5; i++) m = step(m, 400, 1 / 30);
  const low = m.at;
  for (let i = 0; i < 40; i++) { m = step(m, 0, 1 / 30); expect(m.at).toBeGreaterThanOrEqual(0); }
  expect([low > 20, m.at]).toEqual([true, 0]);
});

test("one timer for all, only while something moves; drawn only when it looks different", async () => {
  const g = new Glide(), draws: number[] = [], seen: number[] = [];
  let watts = 100, other = 5;
  const draw = () => { draws.push(performance.now()); seen.push(g.show("watts", watts, draw)!); g.show("temp", other, draw); };
  draw();
  expect([seen, g.moving]).toEqual([[100], false]); // the first time as it is
  [watts, other] = [450, 80];
  draw();
  expect([seen.at(-1), g.moving]).toEqual([100, true]);
  const timer = g["timer"], began = performance.now();
  while (g.moving && performance.now() - began < 3000) { expect(g["timer"]).toBe(timer); await Bun.sleep(5); }
  expect(seen.at(-1)).toBe(450);
  expect(performance.now() - began).toBeLessThan(1500);
  expect(draws.length - 2).toBeLessThanOrEqual(Math.ceil((draws.at(-1)! - began) / FRAME) + 1);
  const n = draws.length;
  await Bun.sleep(100);
  expect(draws).toHaveLength(n);
  // "12k" stays "12k".
  let count = 12_000, drawn = 0;
  const say = (x: number) => `${Math.round(x / 1000)}k`, tokens = () => g.show("tokens", count, () => { drawn++; tokens(); }, { say })!;
  tokens();
  count = 14_000;
  tokens();
  while (g.moving) await Bun.sleep(5);
  expect([drawn, tokens()]).toEqual([2, 14_000]);
  g.end();
});

test("what wasn't known, or not looked at for a while, is there at once", () => {
  let t = 0;
  const g = new Glide(() => t), show = (n: number | undefined) => g.show("n", n, () => {}, { rest: 3000 });
  expect([show(100), show(undefined), show(400)]).toEqual([100, undefined, 400]);
  t = 1000;
  expect([show(800), g.moving]).toEqual([400, true]);
  t = 5000;
  expect(show(900)).toBe(900);
  expect(show(NaN)).toBeUndefined();
  g.end();
  expect(g.moving).toBe(false);
  for (let i = 0; i < 600; i++) g.show(`${i}`, 1, () => {});
  expect(g["all"].size).toBe(500);
});
