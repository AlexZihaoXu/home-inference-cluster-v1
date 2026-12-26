// A branch's steps in the conversation: the same for a request, for a new branch and for a summary.

import { expect, test } from "bun:test";
import type { Json } from "./pi.ts";
import { fits, MOST, roomIn, stepsOf, summarized, whole, wholeEntries } from "../hic-core/src/merge.ts";

const at = (n: number) => new Date(1_800_000_000_000 + n * 1000).toISOString(), user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1_800_000_000_000 });
const own: Json[] = [
  { type: "custom_message", id: "b1", timestamp: at(1), customType: "hic-branch", content: "You are a run", display: false },
  { type: "message", id: "b2", timestamp: at(2), message: user("look") },
  { type: "thinking_level_change", id: "b3", timestamp: at(2) },
  { type: "message", id: "b4", timestamp: at(3), message: { role: "system", content: "again" } },
  { type: "message", id: "b5", timestamp: at(3), message: { role: "assistant", content: [{ type: "text", text: "seen" }], timestamp: 1_800_000_003_000 } },
];
const entry: Json = { type: "custom_message", id: "e2", parentId: "e1", timestamp: at(9), customType: "hic-background", content: "REPORT", display: true, details: { said: ["✓"], merged: { steps: stepsOf(own), after: "AFTER", size: 100 } } };
const branch: Json[] = [{ type: "message", id: "e1", parentId: null, timestamp: at(0), message: user("hello") }, entry, { type: "message", id: "e3", parentId: "e2", timestamp: at(10), message: user("more") }];
const text = (m: Json) => (typeof m.content === "string" ? m.content : m.content[0].text);
/** As pi makes messages of entries. */
const messages = (all: readonly Json[]) => all.map((e) => (e.type === "message" ? e.message : { role: "custom", customType: e.customType, content: e.content, display: e.display, details: e.details, timestamp: Date.parse(e.timestamp) }));

test("in a request the steps are in the place of the message, and what comes after them behind it", () => {
  expect(whole(messages(branch))!.map((m) => [m.role, text(m)])).toEqual([["user", "hello"], ["custom", "You are a run"], ["user", "look"], ["assistant", "seen"], ["custom", "AFTER"], ["user", "more"]]);
  // Nothing of it: pi's own list stays, so nothing changes in what is sent.
  expect(whole(messages([branch[0]!, { ...entry, details: { said: [] } }]))).toBeUndefined();
});

test("a new branch begins with the same messages as the requests have, as a chain", () => {
  const all = wholeEntries(branch);
  expect(messages(all).map((m) => ({ ...m, details: undefined }))).toEqual(whole(messages(branch))!.map((m) => ({ ...m, details: undefined })));
  expect(all.map((e) => [e.id, e.parentId])).toEqual([["e1", null], ["e2", "e1"], ["e2.1", "e2"], ["e2.2", "e2.1"], ["e2.end", "e2.2"], ["e3", "e2.end"]]);
  expect(branch[2]!.parentId).toBe("e2");
});

test("pi's summary gets the steps, in the lists that it reads", () => {
  const p = { messagesToSummarize: messages(branch), turnPrefixMessages: messages([branch[0]!]) }, list = p.messagesToSummarize;
  summarized(p);
  expect([p.messagesToSummarize === list, list.length, p.turnPrefixMessages.length]).toEqual([true, 6, 1]);
  summarized(undefined);
  summarized({ messagesToSummarize: "something else" });
});

test("how much room there is, and what fits", () => {
  const c = (tokens: number | null, messages: Json[] = []) => ({ getContextUsage: () => ({ tokens, contextWindow: 200_000 }), sessionManager: { buildSessionProjection: () => ({ messages }) } }) as never;
  expect(roomIn(c(50_000))).toBe(200_000 - 16_384 - 50_000);
  expect(roomIn(c(199_000))).toBe(0);
  expect(roomIn(c(50_000), 1000)).toBe(149_000);
  // Right after a summary it's counted here.
  expect(roomIn(c(null, [{ role: "user", content: "x".repeat(40_000) }]))).toBeWithin(173_000, 173_700);
  expect([fits(1000, 11_000), fits(1001, 11_000), fits(MOST, 200_000), fits(MOST + 1, 200_000)]).toEqual([true, false, true, false]);
});
