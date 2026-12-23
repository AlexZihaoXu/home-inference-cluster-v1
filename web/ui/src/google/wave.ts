// The shape of the wave behind the sign-in (Dots.tsx).

/** 0 to 1: how much of the wave is at a place. `t` in seconds. */
export function waveAt(x: number, y: number, t: number): number {
  const v = Math.sin(x * 0.0052 + t * 0.21) + Math.sin(y * 0.0071 - t * 0.17) + Math.sin((x + y) * 0.0038 + t * 0.13);
  return Math.min(1, Math.max(0, (v - 0.25) / 1.7));
}

/** 0 to 1, without a corner at either end. */
export const smooth = (v: number) => {
  const x = Math.min(1, Math.max(0, v));
  return x * x * (3 - 2 * x);
};
