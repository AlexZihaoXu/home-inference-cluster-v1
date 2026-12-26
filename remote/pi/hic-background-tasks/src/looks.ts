// Looks: what a monitor found is looked at beside the conversation, by a branch of it or a new agent, which decides itself whether pi hears of it. This says when one
// begins and what comes of it; the run itself is hic-subagents/src/beside.ts. No line is lost: what a look didn't get to the end with, pi gets as it is.

import type { Beside, Ran } from "../../hic-core/src/hub.ts";
import type { Post } from "../../hic-core/src/mailbox.ts";
import * as look from "./look.ts";
import type { Monitor, Monitors, Told } from "./monitor.ts";
import * as tell from "./tell.ts";

/** ms from the start of one look to the next of the same monitor, at least; and so long the first line waits for those that come with it: an error is often many. */
const APART = 45_000, TOGETHER = 1000;
/** After so many failures in a row pi gets the lines directly. */
const FAILS = 3;

export interface LooksOptions {
  monitors: Monitors;
  /** Undefined: there are no helpers. */
  beside: () => Beside | undefined;
  post: (p: Post) => void;
  /** What the user has stopped, pi reads when it works again. */
  quietly: (p: Post) => void;
  /** For the user only: a look that found nothing. */
  nothing: (m: Monitor, at: number) => void;
  /** A look ended with pi's reload, and its monitor with its command before that: nobody would look again. */
  left: (m: Monitor) => void;
  /** A look says that nobody needs the monitor any more. */
  over: (m: Monitor) => void;
  changed: () => void;
  /** For tests: ms from one look to the next. */
  apart?: number | undefined;
}
interface Now { stop: AbortController; wait: ReturnType<typeof setTimeout>; /** The id of its helper. */ helper?: string }

export class Looks {
  private readonly o: LooksOptions;
  private readonly now = new Map<Monitor, Now>();
  constructor(o: LooksOptions) { this.o = o; }

  /** Whether its lines are looked at, and don't go to pi. */
  has(m: Monitor): boolean { return (m.where === "branch" || m.where === "fresh") && this.o.beside() !== undefined && this.o.monitors.list().includes(m); }
  helper(m: Monitor): string | undefined { return this.now.get(m)?.helper; }

  /** It has lines, and may be looked at again. */
  due(m: Monitor): void {
    if (this.now.has(m)) return;
    const now: Now = { stop: new AbortController(), wait: setTimeout(() => void this.look(m, now), TOGETHER) };
    now.wait.unref?.();
    this.now.set(m, now);
  }
  /** Nobody wants to know any more. */
  stop(m: Monitor): void { const now = this.now.get(m); if (now) { this.now.delete(m); clearTimeout(now.wait); now.stop.abort(); } }
  /** What was being looked at stays with the monitor, for after a reload. */
  close(): void { for (const m of [...this.now.keys()]) { this.stop(m); this.lost(m); } }
  private lost(m: Monitor): void { if (m.taken && !this.o.monitors.list().includes(m)) { this.o.monitors.back(m); this.o.left(m); } }

  private async look(m: Monitor, now: Now): Promise<void> {
    const beside = this.o.beside(), { monitors } = this.o;
    let told: Told | undefined, at = 0;
    const r: Ran = await (beside?.run({
      kind: "monitor", label: `Monitor: ${tell.lookedAt(m)}`, branch: m.where === "branch", signal: now.stop.signal, begun: (id) => { now.helper = id; this.o.changed(); },
      // With all that came until its turn. If the monitor has ended meanwhile, pi has them.
      prompt: () => { if (!monitors.list().includes(m) || m.n === 0) return undefined; at = Date.now(); told = monitors.look(m, this.o.apart ?? APART); return tell.look(m, told, at); },
    }) ?? { end: "lost", report: "" });
    if (this.now.get(m) !== now) return;
    this.now.delete(m);
    // (The other package closes: what it looked at stays, too.)
    if (told && r.end !== "lost") { delete m.taken; try { this.ended(m, r, told, at); } catch { /* the next look is still due */ } }
    this.lost(m);
    monitors.due(m);
    this.o.changed();
  }

  private ended(m: Monitor, r: Ran, told: Told, at: number): void {
    const { end, report, merged, note } = r;
    if (end === "lost") return;
    m.looks = (m.looks ?? 0) + 1;
    m.looked = { at, end, line: look.lookEnd(r) };
    if (end === "failed") {
      if (!r.byUser) m.fails = (m.fails ?? 0) + 1;
      const direct = m.fails === FAILS;
      if (direct) m.where = "direct";
      const p: Post = { id: m.id, said: look.monitorLines("lines", m, told), text: tell.lookFailed(m, told, r.byUser === true, report, direct), monitor: true };
      if (r.byUser) this.o.quietly(p); else this.o.post(p);
      return;
    }
    delete m.fails;
    if (note === "") delete m.note; else if (note !== undefined) m.note = note;
    if (r.done) this.o.over(m);
    if (end === "nothing") { this.o.nothing(m, at); return; }
    const text = tell.lookSaid(m, told, at, report, r.done === true, false);
    this.o.post({ id: m.id, said: look.lookSaid(m, end, report), text, monitor: true, ...(merged ? { merged: { ...merged, after: tell.backAgain(tell.lookSaid(m, told, at, report, r.done === true, true), at) } } : {}) });
  }
}
