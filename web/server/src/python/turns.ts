// Whose code runs next: the runner has room for two, and one person gets at most one of them at a time, so that nobody waits
// for long behind somebody with many.

/** As in web/python/run.ts. */
const AT_ONCE = 2;
/** Waiting, for one person and in all. */
const PERSON_WAITING = 4;
const WAITING = 12;

export class Turns {
  private readonly running = new Set<string>();
  private readonly queue: Array<{ person: string; go: () => void }> = [];

  /** Resolves with what ends the turn, or null: too many are waiting, it took longer than `ms`, or `signal` was aborted. */
  async take(person: string, waiting: () => void, ms: number, signal?: AbortSignal): Promise<(() => void) | null> {
    if (this.running.size >= AT_ONCE || this.running.has(person)) {
      if (this.queue.length >= WAITING || this.queue.filter((e) => e.person === person).length >= PERSON_WAITING) return null;
      waiting();
      const got = await new Promise<boolean>((done) => {
        const over = (got: boolean) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", left);
          done(got);
        };
        const entry = { person, go: () => over(true) };
        const left = () => {
          this.queue.splice(this.queue.indexOf(entry), 1);
          over(false);
        };
        const timer = setTimeout(left, ms);
        signal?.addEventListener("abort", left, { once: true });
        this.queue.push(entry);
      });
      if (!got) return null;
    } else this.running.add(person);
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.running.delete(person);
      this.next();
    };
  }

  private next() {
    for (let i = 0; i < this.queue.length && this.running.size < AT_ONCE;) {
      const e = this.queue[i]!;
      if (this.running.has(e.person)) i++;
      else {
        this.queue.splice(i, 1);
        this.running.add(e.person);
        e.go();
      }
    }
  }
}
