// How helpers look: in the conversation, and in /ps beside the commands.

import { expect, test } from "bun:test";
import { SCREEN } from "./base.ts";
import type { Helper } from "../hic-subagents/src/helpers.ts";
import * as look from "../hic-subagents/src/look.ts";
import type { Program } from "../hic-background-tasks/src/programs.ts";
import { result } from "../hic-subagents/src/tell.ts";
const { psView } = await import("../hic-core/src/ps.ts"), { helperShown } = await import("../hic-subagents/src/part.ts"), { programShown } = await import("../hic-background-tasks/src/part.ts");

const now = Date.now();
const helper = (more: Partial<Helper> = {}): Helper => ({ id: "a1", prompt: "Find where a session is\nread", state: "running", asked: now - 42_000, started: now - 42_000, before: 0, steps: 4, read: { before: 20_000, now: 31_400 }, now: { name: "bash", tool: "shell", what: "grep -rn session src | head -n 50 and so on and so on and so on and so on" }, trail: [{ name: "read", what: "src/a.ts" }, { name: "bash", what: "ls none", failed: true }], call: "c", ...more });
const { now: _, ...rest } = helper(), over = (more: Partial<Helper>): Helper => ({ ...rest, ended: now, ...more });
const text = (b: look.Block) => look.plainText(b);

test("in the conversation: one or two quiet lines, opened its last steps and what it gave back", () => {
  expect(text(look.agentResult(look.drawn(helper()), false, ""))).toBe("● bash grep -rn session src | head -n 50 and so on and so on and so o…\n  a1: 4 steps, 42 s, 51k tokens");
  expect(text(look.agentResult(look.drawn({ ...over({ state: "waiting", steps: 0, read: { before: 0, now: 0 } }) }), false, ""))).toBe("○ Waits for its turn\n  a1");
  expect(text(look.agentResult(look.drawn(over({ state: "done" })), false, "It's in a.ts"))).toBe("✓ Done: 4 steps, 42 s, 51k tokens (a1)");
  expect(text(look.agentResult(look.drawn(over({ state: "done" })), true, "It's in a.ts\n\nand b.ts"))).toBe("- read src/a.ts\n✗ bash ls none\n\n✓ Done: 4 steps, 42 s, 51k tokens (a1)\n\n  It's in a.ts\n\n  and b.ts");
  expect(text(look.agentResult(look.drawn(over({ state: "failed", error: "400 bad" })), false, ""))).toBe("✗ Failed: 400 bad (4 steps, 42 s, 51k tokens) (a1)");
  expect(text(look.agentResult(look.drawn(helper(), look.helperLine(helper())), false, "long text for the model"))).toBe("● Works in the background as a1 (/ps)");
  expect(text(look.agentCall({ prompt: "Find it\nnow", agent: "scout" }, false))).toBe("agent scout Find it now");
  expect(text(look.agentCall({ prompt: "Find it\n\nnow" }, true))).toBe("agent\nFind it\n\nnow");
  expect(text(look.agentCall({}, false))).toContain("agent");
  for (const h of [helper(), over({ state: "done" }), over({ state: "stopped" }), over({ state: "failed", error: "x" })]) expect(look.helperSaid(h)).not.toMatch(/[·!]/);
  expect(look.helperSaid(over({ state: "stopped" }))).toBe("○ a1, Find where a session is read: stopped: 4 steps, 42 s, 51k tokens");
});

test("/ps has both, the newest that is at work first; opened it shows the steps, and x twice ends it", async () => {
  const program: Program = { id: "bg-1", command: "npm run dev", cwd: "/", started: now - 60_000, log: "/tmp/x.log", child: undefined as never };
  const h = helper(), wrote: string[] = [], done = over({ id: "a2", state: "done", prompt: "Other" }), stopped: string[] = [];
  let closed = false;
  const stopByUser = async (x: { id: string }) => { stopped.push(x.id); return true; };
  const agents = {
    stopByUser, tellByUser: (x: Helper, text: string) => { wrote.push(`${x.id} ${text}`); return text === "xm" ? "over" : undefined; },
    helpers: { hears: (x: Helper) => x === h, unread: () => [], items: () => [{ kind: "user", id: "u", at: 1, text: "The task", images: 0, from: "pi", by: "agent" }, { kind: "tool", id: "t", at: 2, name: "read", tool: "read", what: "a.ts", state: "ok" }, { kind: "text", id: "x", at: 3, text: "Found" }] },
  };
  const view = psView({ ...SCREEN, rows: () => 40, list: () => [programShown(program, { stopByUser } as never), helperShown(h, agents as never), helperShown(done, agents as never)], done: () => { closed = true; } });
  const shown = () => view.render(100).join("\n");
  expect(shown()).toContain("Subagents and commands in the background");
  expect(shown().match(/(a1|bg-1|a2) /g)).toEqual(["a1 ", "bg-1 ", "a2 "]);
  expect(shown()).toContain("4 steps, 42 s, 51k tokens: bash grep");
  expect(shown()).toContain("steps");
  view.handleInput("m");
  for (const k of ["x", "m"]) view.handleInput(k);
  expect(shown()).toMatch(/Message to a1\. It reads it after[^]*> xm\n[^]*confirm send {2}cancel back/);
  view.handleInput("confirm");
  expect(shown()).toMatch(/> xm\n[^]*a1 isn't at work any more, so nothing was sent/);
  view.handleInput("j");
  view.handleInput("confirm");
  expect([wrote, stopped, shown().includes("Message to")]).toEqual([["a1 xm", "a1 xmj"], [], false]);
  view.handleInput("m");
  view.handleInput("cancel");
  expect(shown()).toContain("m write");
  view.handleInput("confirm");
  expect(shown()).toMatch(/Task: The task[^]*✓ read a\.ts[^]*Found/);
  view.handleInput("x");
  expect(stopped).toEqual([]);
  view.handleInput("x");
  expect(stopped).toEqual(["a1"]);
  view.handleInput("cancel");
  view.handleInput("cancel");
  expect(closed).toBe(true);
});

test("/ps: one that is ready stands behind those at work, is written to and ended; one with a message that waits is interrupted", async () => {
  const h = helper(), ready = over({ id: "a2", state: "done", ready: true, prompt: "Knows it" }), old = over({ id: "a3", state: "done", prompt: "Old" }), did: string[] = [];
  let waits: object[] = [{}];
  const agents = {
    stopByUser: async (x: Helper) => { did.push(`end ${x.id}`); return true; }, tellByUser: (x: Helper, text: string | undefined, _: string, cut = false) => { did.push(`${x.id} ${text} ${cut}`); return x === old ? "full" : undefined; },
    helpers: { hears: () => true, unread: (x: Helper) => (x === h ? waits : []), items: () => [{ kind: "user", id: "1", at: 1, text: "Knows it", images: 0, from: "pi", by: "agent" }, { kind: "user", id: "2", at: 2, text: "And that?", images: 0, from: "hic" }, { kind: "user", id: "3", at: 3, text: "Go on", images: 0, from: "pi", by: "agent", waits: true }] },
  };
  const view = psView({ ...SCREEN, rows: () => 40, list: () => [old, ready, h].map((x) => helperShown(x, agents as never)), done: () => {} }), shown = () => view.render(100).join("\n"), keys = (...all: string[]) => { for (const k of all) view.handleInput(k); };
  expect(shown().match(/(a\d) /g)).toEqual(["a1 ", "a2 ", "a3 "]);
  expect(shown()).toContain("Ready for messages: 4 steps, 42 s, 51k tokens");
  expect(shown()).toContain("i interrupt");
  keys("i");
  waits = [];
  expect(shown()).not.toContain("i interrupt");
  keys("i", "j");
  expect(shown()).toContain("x end");
  keys("m");
  expect(shown()).toContain("Message to a2. It still knows its work, and answers here");
  keys("why?", "confirm", "confirm");
  expect(shown()).toMatch(/Task: Knows it[^]*You: And that\?[^]*The main agent, not read yet: Go on/);
  keys("cancel", "x");
  expect(shown()).toContain("x again to end it");
  keys("x", "j", "m", "more", "confirm");
  expect(shown()).toContain("Too many subagents");
  expect(did).toEqual(["a1 undefined true", "a2 why? false", "end a2", "a3 more false"]);
});

test("with what thinks in it, and how fast one of ours writes; the model isn't told", () => {
  const mind = { model: "Nano", level: "high", ours: true as const };
  expect(text(look.agentResult(look.drawn(helper({ mind, speed: 62, writes: "thoughts" })), false, ""))).toEndWith("\n  a1: Nano (high), 4 steps, 42 s, 51k tokens, 62 tok/s");
  expect(text(look.agentResult(look.drawn(helper({ mind, speed: 62 })), false, ""))).toEndWith("\n  a1: Nano (high), 4 steps, 42 s, 51k tokens");
  expect(text(look.agentResult(look.drawn(over({ state: "done", mind, speed: 62 })), false, "x"))).toContain("62 tok/s");
  expect(text(look.agentResult(look.drawn(over({ state: "done", mind: { model: "far" } })), false, "x"))).toBe("✓ Done: far, 4 steps, 42 s, 51k tokens (a1)");
  expect(text(look.agentResult(look.drawn(helper({ state: "waiting", mind })), false, ""))).toBe("○ Waits for its turn\n  a1: Nano (high)");
  expect(result(over({ state: "done", answer: "x", mind, speed: 62 }))).not.toContain("Nano");
});
