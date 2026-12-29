import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { EMPTY, follow, type Live } from "./session.ts";
import { StateLine } from "./StateLine.tsx";
import type { ServerLoad, SessionEvent } from "./types.ts";
import { slotBars, slotWords } from "./words.ts";

const load = (more: Partial<ServerLoad> = {}): SessionEvent => ({ t: "server", state: "ready", slots: 4, requests: 1, waiting: 0, watts: 450, temp: 78, ...more });
const facts: SessionEvent = { t: "facts", model: "Example Nano", level: "high", context: { used: 18_400, size: 200_000 }, own: true };
const at = (...events: SessionEvent[]) => follow(EMPTY, [{ t: "state", state: "working" }, facts, ...events]);
const html = (live: Live, broken = false) => renderToStaticMarkup(<StateLine live={live} broken={broken} />);
const text = (live: Live, broken = false) => html(live, broken).replace(/<[^>]+>/g, "|").replace(/\|[|\s]*/g, "|");
const bars = (live: Live) => [...html(live).matchAll(/<i data-tone="(\w+)"/g)].map((m) => m[1]).join(" ");

test("in this order: what pi does, the model, what the server draws, how hot it is, its slots, the context", () => {
  expect(text(at(load()))).toBe("|Working|Example Nano, high|450 W|78°C|9%|");
  expect(html(at(load()))).toContain('aria-label="1 of 4 slots in use"');
});

test("how fast a reply is written stands before that, and heat is seen", () => {
  expect(text(at(load({ speed: 62 })))).toContain("|62 tok/s|450 W|78°C|");
  const heat = (temp: number) => /data-heat="(\w+)"/.exec(html(at(load({ temp }))))?.[1];
  expect([85, 86, 90, 91].map(heat)).toEqual([undefined, "warm", "warm", "hot"]);
});

test("the server's numbers are only there while this session uses it", () => {
  const live = at(load({ speed: 153 })), idle = follow(live, [{ t: "state", state: "idle" }]);
  expect(text(idle)).toBe("|Your turn|Example Nano, high|9%|");
  expect(text(follow(live, [{ t: "state", state: "question" }]))).toBe("|Your turn|Example Nano, high|9%|");
  // pi waits, but a subagent of its is at work.
  const helped = (state: "running" | "done") => follow(idle, [{ t: "agents", list: [{ id: "a1", task: "Look", state, ms: 1000, steps: 1, tokens: 1 }] }]);
  expect(text(helped("running"))).toContain("|153 tok/s|450 W|78°C|");
  expect(text(helped("done"))).not.toContain("tok/s");
  // That it can't answer matters before one writes.
  expect(text(follow(idle, [load({ state: "offline" })]))).toContain("|Model offline|");
});

test("how full the context is: yellow from 75% on, red from 90% on", () => {
  const full = (used: number) => /data-full="(\w+)"/.exec(html(follow(EMPTY, [{ ...facts, context: { used, size: 200_000 } } as SessionEvent])))?.[1];
  expect([0, 149_999, 150_000, 179_999, 180_000, 250_000].map(full)).toEqual([undefined, undefined, "much", "much", "nearly", "nearly"]);
});

test("a bar for each slot", () => {
  const of = (requests: number, waiting = 0) => bars(at(load({ requests, waiting })));
  expect([of(0), of(1), of(4)]).toEqual(["empty empty empty empty", "free empty empty empty", "full full full full"]);
  expect([of(6, 2), of(9, 5)]).toEqual(["turns turns full full", "turns turns turns turns"]);
  // Too long for the slots that are free.
  expect([of(3, 1), of(2, 1)]).toEqual(["turns free free empty", "turns free empty empty"]);
  expect(slotBars(9, 3, 0)).toEqual([]);
  expect(text(at(load({ slots: 9, requests: 3 })))).toContain("|3/9|");
});

test("that requests take turns is said, too", () => {
  expect(html(at(load({ requests: 6, waiting: 2 })))).toContain('aria-label="6 requests take turns on 4 slots"');
  expect([slotWords(4, 0, 0), slotWords(4, 6, 2), slotWords(4, 3, 1)]).toEqual(["0 of 4 slots in use", "6 requests take turns on 4 slots", "3 requests take turns: long conversations only fit some of the slots"]);
});

test("offline or starting is said instead, and what isn't known isn't there", () => {
  const none = { slots: null, requests: null, waiting: null, watts: null, temp: null };
  expect(text(at(load({ state: "offline", ...none })))).toBe("|Working|Example Nano, high|Model offline|9%|");
  expect(text(at(load({ state: "starting", ...none })))).toBe("|Working|Example Nano, high|Model starting|9%|");
  expect(text(at(load({ state: null, ...none })))).toBe("|Working|Example Nano, high|9%|");
  expect(text(at(load({ watts: null, temp: null })))).toBe("|Working|Example Nano, high|9%|");
  expect(text(at(load({ slots: null, requests: null })))).toBe("|Working|Example Nano, high|450 W|78°C|9%|");
});

test("nothing of it with a model from elsewhere, while the page has no connection, and once pi is gone", () => {
  const live = at(load());
  expect(text(at())).toBe("|Working|Example Nano, high|9%|");
  expect(follow(live, [{ t: "facts", model: "other-model-1", own: false }]).server).toBeNull();
  expect(follow(live, [{ t: "facts", level: "low" }]).server).toEqual(live.server);
  expect(text(live, true)).toBe("|Reconnecting…|Example Nano, high|9%|");
  expect(follow(live, [{ t: "gone", why: "lost" }]).server).toBeNull();
});
