// What one key, one person and everyone together may keep busy here at the same time, so that a script gone wild costs its
// owner some refusals and nobody else anything. How much the models write for whom is the queue's business, not this one's.

import { ApiError } from "./errors.ts";

/** Requests at the same time with one key, the waiting ones too. */
export const AT_ONCE = 10;
/** The same over all keys of one person. */
export const PERSON_AT_ONCE = 20;
const MIB = 1024 * 1024;
/** One request's body: what a node takes (docs/node-api.md, max_body_mib). */
export const MAX_BODY = 32 * MIB;
/** Bodies are kept until their request is over, some four times in different forms, and the server has 1 GiB. */
const PERSON_BYTES = 64 * MIB;
const ALL_BYTES = 96 * MIB;

export class Limits {
  private readonly requests = new Map<string, number>();
  private readonly people = new Map<string, number>();
  private readonly bytes = new Map<string, number>();
  private all = 0;

  /** A request begins. `take` adds to the bytes it holds; `leave` gives everything back, however often it's called. */
  enter(key: string, person: string): { take: (n: number) => void; leave: () => void } {
    const now = this.requests.get(key) ?? 0;
    if (now >= AT_ONCE) throw new ApiError(429, "too_many_requests", `At most ${AT_ONCE} requests at the same time with one key. Wait for one to finish.`, null, 5);
    if ((this.people.get(person) ?? 0) >= PERSON_AT_ONCE) throw new ApiError(429, "too_many_requests", `At most ${PERSON_AT_ONCE} requests at the same time over all your keys. Wait for one to finish.`, null, 5);
    this.requests.set(key, now + 1);
    add(this.people, person, 1);
    let [held, over] = [0, false];
    return {
      take: (n) => {
        if (over) return;
        if ((this.bytes.get(person) ?? 0) + n > PERSON_BYTES) throw new ApiError(429, "too_much_at_once", "Your requests that are still running are too large together. Wait for one to finish.", null, 10);
        if (this.all + n > ALL_BYTES) throw new ApiError(503, "busy", "The server is busy with other large requests. Try again in a moment.", null, 10);
        held += n;
        this.all += n;
        this.bytes.set(person, (this.bytes.get(person) ?? 0) + n);
      },
      leave: () => {
        if (over) return;
        over = true;
        this.all -= held;
        add(this.bytes, person, -held);
        add(this.requests, key, -1);
        add(this.people, person, -1);
      },
    };
  }

  /** Nothing is held any more (for tests). */
  get idle(): boolean {
    return this.requests.size === 0 && this.people.size === 0 && this.bytes.size === 0 && this.all === 0;
  }
}

function add(m: Map<string, number>, k: string, n: number) {
  const next = (m.get(k) ?? 0) + n;
  if (next > 0) m.set(k, next);
  else m.delete(k);
}
