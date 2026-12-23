import { describe, expect, test } from "bun:test";
import { Pace, REST_MS, type Round } from "../../../shared/pace";

/** A reply that writes for `burst` ms and pauses for `pause` ms, seen at 60 frames a second. */
function run(o: { burst: number; pause: number; rounds: number; round: Round | null; perMs?: number; from?: number }) {
  const p = new Pace();
  p.set(o.round);
  const per = o.perMs ?? 0.2;
  let sent = 0;
  let shown = 0;
  const seen: { t: number; shown: number; sent: number }[] = [];
  const total = (o.burst + o.pause) * o.rounds;
  for (let t = 0; t < total; t += 16) {
    if (t % (o.burst + o.pause) < o.burst) {
      const n = Math.round(per * (t + 16)) - Math.round(per * t);
      sent += n;
      p.put(n, t, () => (shown += n));
    }
    p.step(t);
    seen.push({ t, shown, sent });
  }
  return { p, seen, sent: () => sent, shown: () => shown };
}
const gaps = (seen: { t: number; shown: number }[], from: number) => {
  let last = from;
  let most = 0;
  let was = seen.find((s) => s.t >= from)!.shown;
  for (const s of seen) if (s.t > from && s.shown > was) [most, last, was] = [Math.max(most, s.t - last), s.t, s.shown];
  return most;
};

describe("an even pace", () => {
  test("nobody waits: everything at once", () => {
    const { seen } = run({ burst: 1000, pause: 0, rounds: 2, round: null });
    expect(seen.every((s) => s.shown === s.sent)).toBe(true);
  });

  test("four on two slots: from the first burst on it never stands still, at half the speed", () => {
    const { seen } = run({ burst: 4500, pause: 4500, rounds: 6, round: { ms: 9000, share: 0.5 } });
    expect(gaps(seen, 0)).toBeLessThan(400);
    expect(gaps(seen, 9000)).toBeLessThan(120);
    // Each second about as much as the others, once it goes evenly.
    const at = (t: number) => seen.find((s) => s.t >= t)!.shown;
    const each = Array.from({ length: 30 }, (_, i) => at(18_000 + (i + 1) * 1000) - at(18_000 + i * 1000));
    expect(Math.min(...each)).toBeGreaterThan(80);
    expect(Math.max(...each)).toBeLessThan(120);
    expect(seen.every((s) => s.shown <= s.sent)).toBe(true);
    // Never further behind than one burst.
    expect(Math.max(...seen.map((s) => s.sent - s.shown))).toBeLessThanOrEqual(0.2 * 4500 + 20);
  });

  test("three on two slots, and rounds that aren't as long as was said", () => {
    expect(gaps(run({ burst: 4500, pause: 2250, rounds: 8, round: { ms: 6750, share: 2 / 3 } }).seen, 7000)).toBeLessThan(120);
    expect(gaps(run({ burst: 5200, pause: 5000, rounds: 6, round: { ms: 9000, share: 0.5 } }).seen, 12_000)).toBeLessThan(900);
  });

  test("the others are done: it catches up without a jump", () => {
    const { p, seen, sent, shown } = run({ burst: 4500, pause: 4500, rounds: 3, round: { ms: 9000, share: 0.5 } });
    p.set(null);
    const t0 = seen.at(-1)!.t;
    let was = shown();
    let most = 0;
    for (let t = t0 + 16; t < t0 + 12_000; t += 16) {
      p.step(t);
      most = Math.max(most, shown() - was);
      was = shown();
    }
    expect([sent() - shown(), p.on]).toEqual([0, false]);
    expect(most).toBeLessThan(25);
  });

  test("what isn't text keeps its place, and the end comes soon", () => {
    const p = new Pace();
    p.set({ ms: 9000, share: 0.5 });
    const got: string[] = [];
    for (let i = 0; i < 100; i++) p.put(10, i * 16, () => got.push("t"));
    p.put(0, 1600, () => got.push("tool"));
    p.put(10, 1616, () => got.push("t"));
    p.step(1616);
    expect(got).not.toContain("tool");
    p.finish(1700);
    p.put(0, 1700, () => got.push("end"));
    for (let t = 1700; t <= 1700 + REST_MS + 16; t += 16) p.step(t);
    expect(got.slice(-3)).toEqual(["tool", "t", "end"]);
    expect(p.on).toBe(false);
  });

  test("everything now, and anew", () => {
    const p = new Pace();
    p.set({ ms: 9000, share: 0.5 });
    let n = 0;
    for (let i = 0; i < 50; i++) p.put(5, i * 16, () => n++);
    p.flush();
    expect([n, p.empty]).toEqual([50, true]);
    p.put(5, 5000, () => n++);
    p.clear();
    p.step(20_000);
    expect([n, p.on]).toEqual([50, false]);
  });
});
