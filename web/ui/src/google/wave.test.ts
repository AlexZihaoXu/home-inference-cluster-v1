import { expect, test } from "bun:test";
import { waveAt } from "./wave";

test("the wave is somewhere at any time, and never everywhere", () => {
  for (let t = 0; t < 600; t += 7) {
    let [lit, all] = [0, 0];
    for (let x = 0; x < 1920; x += 26) for (let y = 0; y < 1080; y += 26) {
      const v = waveAt(x, y, t);
      expect(v >= 0 && v <= 1).toBe(true);
      all++;
      if (v > 0.1) lit++;
    }
    expect(lit / all).toBeGreaterThan(0.02);
    expect(lit / all).toBeLessThan(0.75);
  }
});
