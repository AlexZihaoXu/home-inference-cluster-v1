// Slows down guessing passwords. A try counts before the password is looked at, so many at once don't slip through; a
// right one is taken back. Three counts, each with its own patience:
// - one address on one account: soon strict, it only stops the one who guesses;
// - one account from everywhere: never more than 30 s, so a stranger can't lock someone out. And an address this account
//   has signed in from before isn't held up by it at all;
// - one address on all accounts: generous, people can share one.
// In memory only: a restart forgets it.

interface Limit { free: number; firstMs: number; maxMs: number }
const PAIR: Limit = { free: 5, firstMs: 2_000, maxMs: 15 * 60_000 };
const ACCOUNT: Limit = { free: 10, firstMs: 1_000, maxMs: 30_000 };
const ADDRESS: Limit = { free: 30, firstMs: 2_000, maxMs: 5 * 60_000 };
/** Without a new try for this long, the count starts over. */
const FORGET_MS = 60 * 60_000;
const MAX_ENTRIES = 20_000;

interface Entry { n: number; at: number }

const waitOf = (l: Limit, e: Entry) => (e.n < l.free ? 0 : Math.min(l.maxMs, l.firstMs * 2 ** (e.n - l.free)));

export class Throttle {
  private readonly tries = new Map<string, Entry>();
  private readonly known = new Set<string>();

  /** `clock`: ms, never set back. */
  constructor(private readonly clock: () => number = () => performance.now()) {}

  /** Counts a try. Either ms to wait first (then it doesn't count), or what to call once the password was right (`passed`)
   * or never looked at (`undo`). */
  begin(account: string, address: string): { waitMs: number } | { waitMs: 0; passed: () => void; undo: () => void } {
    const pair = JSON.stringify([account, address]);
    const limits: Array<[string, Limit]> = [[`p${pair}`, PAIR], [`i${address}`, ADDRESS]];
    if (!this.known.has(pair)) limits.push([`a${account}`, ACCOUNT]);
    const now = this.clock();
    const waitMs = Math.max(...limits.map(([key, l]) => {
      const e = this.entry(key, now);
      return e ? e.at + waitOf(l, e) - now : 0;
    }));
    if (waitMs > 0) return { waitMs };
    for (const [key] of limits) this.put(key, { n: (this.entry(key, now)?.n ?? 0) + 1, at: now });
    const undo = () => {
      for (const [key] of limits) {
        const e = this.tries.get(key);
        if (e && --e.n <= 0) this.tries.delete(key);
      }
    };
    return {
      waitMs: 0, undo,
      passed: () => {
        undo();
        this.tries.delete(`p${pair}`);
        this.known.delete(pair);
        this.known.add(pair);
        if (this.known.size > MAX_ENTRIES) this.known.delete(this.known.values().next().value!);
      },
    };
  }

  private entry(key: string, now: number): Entry | undefined {
    const e = this.tries.get(key);
    return e && now - e.at < FORGET_MS ? e : undefined;
  }

  private put(key: string, e: Entry) {
    this.tries.delete(key); // to the end: the oldest go first
    this.tries.set(key, e);
    if (this.tries.size > MAX_ENTRIES) this.tries.delete(this.tries.keys().next().value!);
  }
}
