// Two packages don't both wake pi.

import { expect, test } from "bun:test";
import { awake, mayWake } from "../hic-core/src/wake.ts";

test("one turn at a time is begun, whoever begins it", () => {
  let idle = true;
  const sessionManager = { getSessionId: () => "s" }, c = { isIdle: () => idle, sessionManager } as never;
  const all = () => (globalThis as any)[Symbol.for("pi.idle-wake.v1")] as WeakMap<object, { sessionId: string; sentAt?: number }>;
  expect(mayWake(c, 1000)).toBe(true);
  expect(all().get(sessionManager)).toEqual({ sessionId: "s", sentAt: 1000 });
  expect(mayWake(c, 2000)).toBe(false);
  awake(c);
  expect(mayWake(c, 3000)).toBe(true);
  expect(mayWake(c, 13_001)).toBe(true); // the turn never began
  all().set(sessionManager, { sessionId: "s", sentAt: 20_000 }); // another package's
  expect(mayWake(c, 21_000)).toBe(false);
  idle = false;
  expect(mayWake(c, 21_000)).toBe(true);
  expect(mayWake(undefined)).toBe(true);
});
