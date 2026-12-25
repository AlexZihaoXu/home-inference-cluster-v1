// When pi needs its person: it asks something and still waits, or it's done after working for a while. Worked out from the states
// that shared sessions tell the hub (remote/hub.ts), in memory only.

import type { State } from "../remote/check.ts";

export const TURNS = {
  /** A question that is answered at once needs no notification, */
  questionMs: 10_000,
  /** nor does an end after which pi goes on, for example as a command in the background ended. */
  doneMs: 5000,
  /** Someone who waited for less is still there. */
  workMs: 60_000,
  /** pi's agent said something itself: it often does that right before it stops, and one notification is enough. */
  toldMs: 60_000,
};
/** Sessions that are remembered; then the ones that were heard of longest ago go. */
const MAX_SESSIONS = 5000;

export type Needs = { user: string; row: string } & ({ kind: "pi_question" } | { kind: "pi_done"; error: boolean });

interface Turn {
  user: string;
  state: State;
  /** Since when it's in this state, by our clock. */
  at: number;
  /** ms that it worked in this turn, without waiting for answers. */
  work: number;
  /** When the person should know, if nothing changes until then. */
  due: number | null;
  /** The question that was dealt with, by when it came up. */
  asked: number | null;
  told: number;
}

export class Turns {
  private readonly turns = new Map<string, Turn>();

  /** `now`: ms since 1970, as pi says when a state began. */
  constructor(private readonly needs: (n: Needs) => void, private readonly now: () => number = Date.now) {}

  /** What a session is doing now. The same can come again, also after its connection broke off. */
  heard(user: string, row: string, state: State) {
    const now = this.now();
    const t = this.turns.get(row);
    this.turns.delete(row); // to the end
    if (!t || t.user !== user) {
      // Its beginning wasn't heard: it was just shared, or this server was started again. What it worked until now counts. A question
      // may have been told already, so it isn't told (again).
      this.turns.set(row, { user, state, at: now, work: state.state === "working" ? Math.max(0, now - state.since) : 0, due: null, asked: state.state === "question" ? state.since : null, told: -Infinity });
      if (this.turns.size > MAX_SESSIONS) this.turns.delete(this.turns.keys().next().value!);
      return;
    }
    this.turns.set(row, t);
    const was = t.state;
    if (was.state === "working") t.work += now - t.at;
    t.state = state;
    t.at = now;
    if (state.state === "working") t.due = null; // the turn goes on, with what it has worked so far
    else if (state.state === "question") {
      if (state.since === t.asked) t.due = null;
      else if (was.state !== "question" || was.since !== state.since) t.due = now + TURNS.questionMs;
    } else if (state.ended !== "done" && state.ended !== "error") {
      // The person stopped it.
      t.work = 0;
      t.due = null;
    } else if (was.state !== "idle") t.due = now + TURNS.doneMs;
  }

  /** The person got a message from the session itself. */
  told(row: string) {
    const t = this.turns.get(row);
    if (t) t.told = this.now();
  }

  /** It isn't shared any more. */
  over(row: string) {
    this.turns.delete(row);
  }

  /** Once a second. */
  tick() {
    const now = this.now();
    for (const [row, t] of this.turns) {
      if (t.due === null || now < t.due) continue;
      t.due = null;
      const { user, state, work } = t;
      if (state.state === "question") t.asked = state.since;
      else t.work = 0;
      if (now - t.told < TURNS.toldMs) continue;
      if (state.state === "question") this.needs({ user, row, kind: "pi_question" });
      else if (work >= TURNS.workMs) this.needs({ user, row, kind: "pi_done", error: state.ended === "error" });
    }
  }
}
