// Who wakes pi when nothing runs. Other packages do it too (pi-subagents), and two turns begun at once are one too many: so whoever
// begins one says so in a place that all of them know, for this session, until the turn has begun.

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

interface Reservation { sessionId: string; sentAt?: number | undefined }
const PLACE = Symbol.for("pi.idle-wake.v1");
/** A turn that hasn't begun by then never will. */
const WAITS = 10_000;

function reservation(c: ExtensionContext): Reservation {
  const g = globalThis as unknown as Record<symbol, WeakMap<object, Reservation> | undefined>, all = (g[PLACE] ??= new WeakMap()), id = c.sessionManager.getSessionId();
  let r = all.get(c.sessionManager);
  if (r?.sessionId !== id) all.set(c.sessionManager, (r = { sessionId: id }));
  return r;
}
/** Whether a message may begin a turn. If not, somebody else's is about to begin and reads it. */
export function mayWake(c: ExtensionContext | undefined, now = Date.now()): boolean {
  try {
    if (!c || !c.isIdle()) return true;
    const r = reservation(c);
    if (r.sentAt !== undefined && now - r.sentAt < WAITS) return false;
    r.sentAt = now;
  } catch { /* another version of it */ }
  return true;
}
/** A turn has begun. */
export function awake(c: ExtensionContext | undefined): void { try { if (c) delete reservation(c).sentAt; } catch { /* as above */ } }
