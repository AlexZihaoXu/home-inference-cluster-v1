import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { nowWords } from "./helpers.ts";
import { EMPTY, follow } from "./session.ts";
import type { ToolItem } from "./types.ts";
import { helperWords, messageStep } from "./words.ts";

// (What a page keeps of its settings listens to the browser as soon as it's read. Another test may have left `window` there, but empty.)
const W = globalThis as Record<string, unknown>, added = ["window", "document"].filter((k) => W[k] === undefined);
for (const k of added) W[k] = { addEventListener: () => {} };
const { AsksContext, ToolLine } = await import("./Steps.tsx"), { ByAgent } = await import("./Turns.tsx");
for (const k of added) delete W[k];

const item = (what: string, more: Partial<ToolItem> = {}): ToolItem => ({ kind: "tool", id: "n", at: 1, tool: "other", name: "message", what, state: "ok", ...more });
const line = (what: string, more?: Partial<ToolItem>, asks: string[] = []) => renderToStaticMarkup(<AsksContext.Provider value={new Set(asks)}><ToolLine fresh={false} item={item(what, more)} /></AsksContext.Provider>);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();

test("a message to another agent says who wrote to whom, and what", () => {
  expect(["to a2: Leave src alone", "ask main: Which port?", "interrupt a3: Wrong folder", "reply a2: 8080: the dev server", "close q1: already answered", "list"].map((w) => text(line(w)))).toEqual([
    "Wrote to a2: Leave src alone", "Asked the main agent: Which port?", "Interrupted a3: Wrong folder", "Replied to a2: 8080: the dev server", "Closed a question: already answered", "Looked who is there",
  ]);
  expect(text(line("reply q1: 8080", { state: "running" }))).toBe("Replying: 8080");
  expect(text(line("interrupt main: Stop", { state: "error", out: "The main agent can't be interrupted." }))).toStartWith("Couldn't interrupt the main agent: Stop");
  expect([line("ask a2: x"), line("reply a2: x"), line("to a2: x")].map((h) => /lucide-message-[\w-]+/.exec(h)?.[0])).toEqual(["lucide-message-circle-question-mark", "lucide-message-square-reply", "lucide-message-square-text"]);
});

test("a question that waits for its reply says so: in the conversation by the list, in a subagent's steps by its own word", () => {
  expect(text(line("ask a2: Which?", {}, ["n"]))).toBe("Asked a2: Which? waiting for a reply");
  expect(text(line("ask a2: Which?", { waits: true }))).toBe("Asked a2: Which? waiting for a reply");
  expect(text(line("ask a2: Which?", {}, ["other"]))).toBe("Asked a2: Which?");
  const one = follow(EMPTY, [{ t: "agents", list: [], asks: ["n"] }]), same = follow(one, [{ t: "agents", list: [], asks: ["n"] }]);
  expect([[...one.asks], same.asks === one.asks, follow(same, [{ t: "agents", list: [] }]).asks.size]).toEqual([["n"], true, 0]);
});

test("a tool of this name from another package stays as it was", () => {
  expect(messageStep(item("text: hello"))).toBeNull();
  expect(text(line("text: hello"))).toBe("Used: message text: hello");
});

test("one that waits for a reply says from whom, and an old package's doesn't", () => {
  const h = { id: "a1", task: "x", state: "waiting" as const, ms: 0, steps: 2, tokens: 0, began: 0 };
  expect(nowWords({ ...h, awaits: ["a2", "main"] }).verb).toBe("Waiting for a reply from a2 and the main agent");
  expect(helperWords({ ...h, awaits: ["main"] })).toBe("Waiting for a reply from the main agent");
  expect([nowWords(h).verb, helperWords(h)]).toEqual(["Waiting for its turn", "Waiting for its turn"]);
});

test("above a message to a subagent stands who wrote it", () => {
  expect([{}, { who: "a2" }, { who: "a2", asks: true }, { asks: true }].map((m) => text(renderToStaticMarkup(<ByAgent m={m} />)))).toEqual(["Main agent", "a2", "a2 asks", "Main agent asks"]);
});
