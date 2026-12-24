// Whose turn is next with something that has room for few: the runner of Python, the voice that reads aloud. One person gets at
// most one place at a time, so that nobody waits for long behind somebody with many.

export interface Room {
  /** Places. */
  atOnce: number;
  /** Waiting, for one person and in all. */
  personWaiting: number;
  waiting: number;
}
/** For Python: two at once, as in web/python/run.ts. */
const PYTHON: Room = { atOnce: 2, personWaiting: 4, waiting: 12 };

export class Turns {
  private readonly running = new Set<string>();
  private readonly queue: Array<{ person: string; go: () => void }> = [];

  constructor(private readonly room: Room = PYTHON) {}

  /** Resolves with what ends the turn, or null: too many are waiting, it took longer than `ms`, or `signal` was aborted. */
  async take(person: string, waiting: () => void, ms: number, signal?: AbortSignal): Promise<(() => void) | null> {
    if (this.running.size >= this.room.atOnce || this.running.has(person)) {
      if (this.queue.length >= this.room.waiting || this.queue.filter((e) => e.person === person).length >= this.room.personWaiting) return null;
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
    for (let i = 0; i < this.queue.length && this.running.size < this.room.atOnce;) {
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
