import { describe, expect, test } from "bun:test";
import type { ChatsStepView, PlacesStepView, PythonStepView, Step } from "@/lib/api";
import { wordsOf } from "./step-looks";

const step = (more: Partial<Step>, view?: Partial<PythonStepView>): Step => ({ id: "a", name: "run_python", args: { code: "x" }, at: 0, status: "done", view: view ? { kind: "python", ended: "done", how: "Python", ...view } : null, ...more });
const says = (s: Step) => Object.values(wordsOf(s)).filter(Boolean).join(" ");

describe("a run of Python in words", () => {
  test("while it's written, waits, starts and runs", () => {
    expect((["writing", "waiting", "starting", "running", undefined] as const).map((stage) => says(step({ status: "running", stage })))).toEqual(["Writing Python", "Waiting to run Python", "Starting Python", "Running Python", "Running Python"]);
    expect(says(step({ status: "running", args: { code: "x", files: ["uploads/a.csv"] } }))).toBe("Running Python with a.csv");
  });
  test("done, with the files it was given", () => {
    expect(says(step({}, {}))).toBe("Ran Python");
    expect(says(step({}, { files: ["uploads/a.csv", "b.csv"] }))).toBe("Ran Python with 2 files");
  });
  test("how it failed", () => {
    const failed = (ended: PythonStepView["ended"], error?: string) => says(step({ status: "error" }, { ended, error }));
    expect(failed("error", "Traceback (most recent call last):\n  File \"<code>\", line 1\nModuleNotFoundError: No module named 'x'\n(Only Python's own library is here.)")).toBe("Python failed: ModuleNotFoundError: No module named 'x'");
    expect((["time", "memory", "output"] as const).map((e) => failed(e))).toEqual(["Python stopped: it took too long", "Python stopped: out of memory", "Python stopped: it printed too much"]);
    expect((["broken", "not run"] as const).map((e) => failed(e, "busy"))).toEqual(["Couldn't run Python", "Couldn't run Python"]);
    expect(says(step({ status: "error" }))).toBe("Not finished: Python");
    expect(says(step({ status: "error", skipped: true }))).toBe("Skipped Python");
  });
});

describe("a look into one's other chats in words", () => {
  const look = (name: string, more: Partial<Step>, view?: Partial<ChatsStepView>): string =>
    says({ id: "a", name, args: { query: "tin roof" }, at: 0, status: "done", view: view ? { kind: "chats", way: name === "open_chat" ? "open" : "search", ended: "found", ...view } : null, ...more });
  test("a search: asked, running, done, not allowed, cut off, failed", () => {
    expect(look("search_chats", { status: "running", stage: "asking", ask: { id: "q", way: "search", query: "tin roof" } })).toBe("Asking to search your chats for tin roof");
    expect(look("search_chats", { status: "running", stage: "running" })).toBe("Searching your chats for tin roof");
    expect(look("search_chats", {}, { query: "tin roof", chats: [] })).toBe("Searched your chats for tin roof");
    for (const ended of ["denied", "unanswered", "stopped"] as const) expect(look("search_chats", { status: "error" }, { ended })).toBe("Didn't search your chats for tin roof");
    expect(look("search_chats", { status: "error" })).toBe("Didn't search your chats for tin roof");
    expect(look("search_chats", { status: "error" }, { ended: "failed" })).toBe("Couldn't search your chats for tin roof");
  });
  test("reading one: by its title, also when it's gone", () => {
    const ask = { id: "q", way: "open", title: "Garden" } as const;
    expect(look("open_chat", { status: "running", stage: "asking", ask })).toBe("Asking to read the chat Garden");
    expect(look("open_chat", { status: "running", stage: "running", ask })).toBe("Reading the chat Garden");
    expect(look("open_chat", {}, { chats: [{ id: "c", title: "Garden", at: 1 }], count: 1 })).toBe("Read the chat Garden");
    expect(look("open_chat", {}, { chats: [], count: 1 })).toBe("Read the chat you've since deleted");
    expect(look("open_chat", { status: "error" }, { ended: "failed" })).toBe("Couldn't read a chat");
  });
});

test("a link to download a file", () => {
  const link = (more: Partial<Step>) => says({ id: "a", name: "download_link", args: { path: "budget.xlsx" }, at: 0, status: "done", view: { kind: "file", op: "link", path: "budget.xlsx" }, ...more });
  expect([link({ status: "running", view: null }), link({}), link({ status: "error" })]).toEqual(["Making a link to budget.xlsx", "Made a link to budget.xlsx", "Couldn't make a link to budget.xlsx"]);
});

test("places looked up for a map", () => {
  const found = [{ name: "Harpa", about: "theatre, Reykjavík, Iceland" }];
  const look = (places: PlacesStepView["places"] | null, more: Partial<Step> = {}) => says({ id: "a", name: "find_place", args: { places: ["Harpa, Reykjavík", "Atlantis"] }, at: 0, status: "done", view: places && { kind: "places", places }, ...more });
  const [harpa, atlantis] = [{ asked: "Harpa, Reykjavík", found }, { asked: "Atlantis", found: [] }];
  expect(look(null, { status: "running" })).toBe("Looking up on the map: 2 places");
  expect(look([harpa])).toBe("Looked up on the map: Harpa, Reykjavík");
  expect(look([harpa, atlantis])).toBe("Looked up on the map: 1 of 2 places");
  expect(look([atlantis])).toBe("Not found on the map: Atlantis");
  expect(look([atlantis, atlantis])).toBe("Not found on the map: 2 places");
  expect(look(null, { status: "error" })).toBe("Not finished: 2 places");
  expect(look(null, { status: "running", args: {} })).toBe("Looking up on the map:");
});
