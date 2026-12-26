import { expect, test } from "bun:test";
import { choicesFor, commandOf, refusesFiles, withOff } from "./commands.ts";
import type { Command } from "./types.ts";

const ALL: Command[] = [
  { name: "compact", kind: "pi", about: "Make room", takes: "what to keep" },
  { name: "thinking", kind: "pi", about: "", needs: true, now: "low", options: [{ value: "off" }, { value: "low" }, { value: "high" }, { value: "xhigh" }] },
  { name: "model", kind: "pi", about: "", needs: true, options: [{ value: "a/small-2", label: "Small 2" }, { value: "b/large", label: "Large" }] },
  { name: "new", kind: "pi", about: "" },
  { name: "deploy", kind: "extension", about: "" },
  { name: "skill:pdf", kind: "skill", about: "" },
];
const names = (text: string) => choicesFor(text, ALL).map((c) => c.title);

test("commands are suggested from the first sign on, the best first", () => {
  expect(names("/")).toEqual(["/compact", "/thinking", "/model", "/new", "/deploy", "/skill:pdf"]);
  expect(names("/P")).toEqual(["/skill:pdf", "/compact", "/deploy"]);
  expect(names("/comp")).toEqual(["/compact"]);
  for (const t of ["", "hi /", "/home/me/x", "/nope", "/deploy now", "/new x", "/compact keep"]) expect(names(t)).toEqual([]);
  expect(choicesFor("/", null)).toEqual([]);
});

test("then what can come after one, by its name or its value, and which it is now", () => {
  expect(choicesFor("/thinking ", ALL).map((c) => [c.text, c.whole, c.now])).toEqual([["/thinking off", true, false], ["/thinking low", true, true], ["/thinking high", true, false], ["/thinking xhigh", true, false]]);
  expect(names("/thinking hi")).toEqual(["high", "xhigh"]);
  expect(choicesFor("/model small", ALL)).toMatchObject([{ text: "/model a/small-2", title: "Small 2", about: "a/small-2" }]);
  expect(names("/model \nx")).toEqual([]);
});

test("only what can be sent as it is goes at once", () => {
  expect(choicesFor("/", ALL).map((c) => [c.text, c.whole])).toEqual([["/compact", true], ["/thinking ", false], ["/model ", false], ["/new", true], ["/deploy ", false], ["/skill:pdf ", false]]);
});

test("skills and what isn't known are messages", () => {
  expect(commandOf(" /compact keep\nthis", ALL)?.name).toBe("compact");
  expect(commandOf("/deploy", ALL)?.kind).toBe("extension");
  expect(commandOf("/new ", ALL)?.name).toBe("new");
  for (const t of ["/new files aren't seen", "/skill:pdf x", "/nope", "compact", "/home/me", "say /compact"]) expect(commandOf(t, ALL)).toBeNull();
  expect(commandOf("/compact", null)).toBeNull();
});

test("files go along with a message or a skill, not with a command or a prompt template", () => {
  const all: Command[] = [...ALL, { name: "review", kind: "prompt", about: "" }];
  expect(["/compact", "/compact keep it", "/deploy", "/review a"].map((t) => refusesFiles(t, all))).toEqual([true, true, true, true]);
  expect(["", "look", "/home/me/x", "/new files aren't seen", "/skill:pdf read it"].map((t) => refusesFiles(t, all))).toEqual([false, false, false, false, false]);
});

test("remote control can be turned off from here, whatever pi's package offers", () => {
  const all = withOff(ALL)!;
  expect(choicesFor("/remote", all).map((c) => [c.text, c.whole])).toEqual([["/remote-control-off", true]]);
  expect(withOff(all)!.length).toBe(all.length);
  expect(withOff(null)).toBeNull();
});
