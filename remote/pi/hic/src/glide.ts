// Numbers that change in the terminal go to their new value in about half a second instead of jumping, as on HIC's pages. All of them
// share one timer, which is there only while one is still on its way, and nothing is drawn again when it would look the same.

/** ms between two pictures: 30 a second, and never more. */
export const FRAME = 34;
/** Per second. The larger, the sooner it's there. */
const SPEED = 14;
/** What takes longer than that between two pictures (a busy computer) counts as no more. */
const LONGEST = 0.1;
/** So near it's there. */
const NEAR = 0.5;
/** Numbers that are kept. */
const MOST = 500;

export interface Moving { at: number; speed: number }
/** One step of a critically damped spring, exact for its time, so the way doesn't depend on how often it's drawn. It never goes past `to`. */
export function step({ at, speed }: Moving, to: number, seconds: number): Moving {
  const dt = Math.min(Math.max(seconds, 0), LONGEST), off = at - to, pull = (speed + SPEED * off) * dt, fade = Math.exp(-SPEED * dt);
  const next = { at: to + (off + pull) * fade, speed: (speed - SPEED * pull) * fade };
  return Math.abs(next.at - to) < NEAR || (next.at - to) * off < 0 ? { at: to, speed: 0 } : next;
}

interface One extends Moving { to: number; seen: number; say: (n: number) => string; draw: () => void }

export class Glide {
  private readonly all = new Map<string, One>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private last = 0;
  private readonly clock: () => number;
  /** `clock`: ms, never set back. */
  constructor(clock: () => number = () => performance.now()) { this.clock = clock; }

  /** The whole number to show now for one that is `to`. The first time, and after `rest` ms in which nobody asked, that is `to` itself. `draw`: it looks different
   * now, by what `say` makes of it. Undefined: it isn't known; when it is again, that's a first time. */
  show(name: string, to: number | undefined, draw: () => void, { say = String, rest = Infinity }: { say?: (n: number) => string; rest?: number } = {}): number | undefined {
    const now = this.clock(), was = this.all.get(name);
    if (to === undefined || !Number.isFinite(to)) { this.all.delete(name); return undefined; }
    const one = was && now - was.seen <= rest ? Object.assign(was, { to, seen: now, say, draw }) : { at: to, speed: 0, to, seen: now, say, draw };
    if (one !== was) { this.all.delete(name); this.all.set(name, one); if (this.all.size > MOST) this.all.delete(this.all.keys().next().value!); }
    if (one.at !== to && !this.timer) {
      this.last = now;
      this.timer = setInterval(() => this.frame(), FRAME);
      this.timer.unref?.();
    }
    return Math.round(one.at);
  }

  private frame(): void {
    const now = this.clock(), seconds = (now - this.last) / 1000, draws = new Set<() => void>();
    this.last = now;
    let moving = false;
    for (const one of this.all.values()) {
      if (one.at === one.to) continue;
      const before = one.say(Math.round(one.at));
      Object.assign(one, step(one, one.to, seconds));
      if (one.at !== one.to) moving = true;
      if (one.say(Math.round(one.at)) !== before) draws.add(one.draw);
    }
    if (!moving) this.rest();
    for (const draw of draws) try { draw(); } catch { /* it isn't there any more */ }
  }
  private rest(): void { clearInterval(this.timer); this.timer = undefined; }
  get moving(): boolean { return this.timer !== undefined; }

  end(): void { this.rest(); this.all.clear(); }
}
