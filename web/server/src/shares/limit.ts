// How often one address may ask for shared files: they can be opened without signing in.

const MAX_ENTRIES = 20_000;

export class RateLimit {
  private readonly left = new Map<string, { n: number; at: number }>();

  /** `burst` at once, then `perS` a second. `clock`: ms, never set back. */
  constructor(private readonly burst: number, private readonly perS: number, private readonly clock: () => number) {}

  /** Counts a request; the seconds to wait first (then it isn't answered), or 0. */
  take(key: string): number {
    const now = this.clock();
    const e = this.left.get(key);
    const n = e ? Math.min(this.burst, e.n + ((now - e.at) / 1000) * this.perS) : this.burst;
    this.left.delete(key); // to the end: the oldest go first
    this.left.set(key, { n: n >= 1 ? n - 1 : n, at: now });
    if (this.left.size > MAX_ENTRIES) this.left.delete(this.left.keys().next().value!);
    return n >= 1 ? 0 : Math.ceil((1 - n) / this.perS);
  }
}
