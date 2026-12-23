// An even pace for a reply that takes turns with others at the node: it's written in bursts with pauses in between. What
// arrives is held back a little and given out at the average over one round (a burst and its pause), so that the text goes on
// evenly, about half a round behind. The page uses it for chats (ui/src/lib/use-run.ts), the server for programs
// (server/src/outside/even.ts). It has no clock of its own.

/** One round of all who take turns, in ms, and the part of it in which this reply writes; null: nobody waits. */
export interface Round { ms: number; share: number }

/** How long the rest takes to appear once the reply is over, at most. */
export const REST_MS = 1200;

interface Held { end: number; give: () => void }

export class Pace {
  private round: Round | null = null;
  /** The time that is averaged over now: it grows and shrinks slowly, so the text neither stops nor jumps. */
  private over = 0;
  private held: Held[] = [];
  /** Characters that have arrived, and those given out. */
  private got = 0;
  private out = 0;
  /** What had arrived by when. */
  private marks: { t: number; got: number }[] = [];
  /** Characters per ms, lately. */
  private speed = 0;
  private last = 0;
  private rest: { from: number; until: number; at: number } | null = null;

  /** Whether something is held back now or may be soon. */
  get on(): boolean {
    return this.round !== null || this.over > 0 || this.held.length > 0;
  }
  get empty(): boolean {
    return this.held.length === 0;
  }
  /** The reply's speed as it's seen, against the one at which it's written. */
  get share(): number {
    return this.round?.share ?? 1;
  }

  set(round: Round | null) {
    this.round = round && round.ms > 0 && round.share < 1 ? round : null;
  }

  /** `size`: its characters; 0 for something that only has its place among them. */
  put(size: number, now: number, give: () => void) {
    this.last ||= now;
    if (!this.marks.length) this.marks.push({ t: now, got: this.got });
    this.got += size;
    this.held.push({ end: this.got, give });
    const m = this.marks[this.marks.length - 1]!;
    if (this.marks.length > 1 && now - m.t < 20) m.got = this.got;
    else this.marks.push({ t: now, got: this.got });
  }

  /** The reply is over: the rest comes quickly. */
  finish(now: number) {
    this.round = null;
    this.rest ??= { from: this.out, at: now, until: now + REST_MS };
  }

  /** Gives out everything now. */
  flush() {
    this.over = 0;
    this.out = this.got;
    this.speed = 0;
    this.marks = [];
    this.release();
  }

  clear() {
    this.held = [];
    this.marks = [];
    this.round = this.rest = null;
    this.over = this.got = this.out = this.speed = this.last = 0;
  }

  /** Once per frame. True if something was given out. */
  step(now: number): boolean {
    const dt = Math.min(Math.max(now - this.last, 0), 250);
    this.last = now;
    // While it grows, the text goes on at the share it will have; while it shrinks, it catches up at half as fast again.
    const goal = this.round?.ms ?? 0;
    this.over = goal > this.over ? Math.min(goal, this.over + dt * Math.min(1.2, 2 * (1 - this.share))) : Math.max(goal, this.over - dt);
    const before = this.out;
    if (this.rest) {
      const { from, at, until } = this.rest;
      this.out = Math.max(this.out, now >= until ? this.got : from + ((this.got - from) * (now - at)) / (until - at));
    } else if (this.over < 1) this.out = this.got;
    else {
      // The slowest it goes while there is something to show: else the end of a round's text would crawl.
      const least = this.out + 0.85 * this.speed * dt;
      this.out = Math.min(this.got, Math.max(this.out, this.average(now), least));
      if (dt > 0) this.speed += ((this.out - before) / dt - this.speed) * (1 - Math.exp((-2 * dt) / this.over));
    }
    return this.release();
  }

  /** What had arrived, averaged over the last `over` ms. */
  private average(now: number): number {
    const from = now - this.over;
    while (this.marks.length > 1 && this.marks[1]!.t <= from) this.marks.shift();
    let sum = 0;
    this.marks.forEach((m, i) => {
      const a = i === 0 ? from : m.t;
      const b = this.marks[i + 1]?.t ?? now;
      if (b > a) sum += m.got * (b - a);
    });
    return sum / this.over;
  }

  private release(): boolean {
    let n = 0;
    while (n < this.held.length && this.held[n]!.end <= this.out + 0.5) n++;
    if (!n) return false;
    for (const h of this.held.splice(0, n)) h.give();
    return true;
  }
}
