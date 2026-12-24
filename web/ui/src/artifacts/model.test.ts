import { expect, test } from "bun:test";
import type { ArtifactStepView, Step } from "@/lib/api";
import { wordsOf } from "@/components/step-looks";
import { foldSummary } from "@/lib/timeline";
import { change, found, publishedIn, sourceAfter, sourceParts, sourceText } from "./model";
import type { Artifact, ArtifactSource } from "./types";

const source: ArtifactSource = { kind: "chat", chat: { id: "c1", title: "Trip to Oslo" } };
const one = (id: string, updatedAt: number, more: Partial<Artifact> = {}): Artifact => ({ id, title: id, name: `${id}.md`, version: 1, createdAt: 0, updatedAt, latest: { n: 1, at: updatedAt, name: `${id}.md`, note: null, size: 1, lines: 1, source }, ...more });
const ids = (l: Artifact[] | null) => l?.map((a) => a.id) ?? null;

test("the live list: what changed last comes first, and what is gone goes", () => {
  let l = change("list", { artifacts: [one("a", 1), one("b", 2)] }, null);
  expect(ids(l)).toEqual(["b", "a"]);
  l = change("artifact", { artifact: one("a", 3, { version: 2 }) }, l);
  expect(ids(l)).toEqual(["a", "b"]);
  expect(l![0]!.version).toBe(2);
  l = change("artifact", { artifact: one("c", 2) }, l);
  expect(ids(l)).toEqual(["a", "c", "b"]);
  expect(ids(change("gone", { id: "c" }, l))).toEqual(["a", "b"]);
  // Before the whole list is there, a part of it says nothing.
  expect(change("artifact", { artifact: one("a", 3) }, null)).toBeNull();
  expect(change("other", {}, l)).toBe(l);
});

test("searching: every word, in the title or the file's name", () => {
  const l = [one("a", 1, { title: "Trip to Oslo", name: "trip.html" }), one("b", 2, { title: "Budget", name: "trip-costs.csv" })];
  expect(ids(found(l, " TRIP "))).toEqual(["a", "b"]);
  expect(ids(found(l, "trip costs"))).toEqual(["b"]);
  expect(ids(found(l, ""))).toEqual(["a", "b"]);
  expect(ids(found(l, "x"))).toEqual([]);
});

test("where a version came from, in words", () => {
  const session = { id: "r1", computer: "Laptop", name: "", folder: "~/code/site/" };
  expect(sourceText(source)).toBe("From the chat Trip to Oslo");
  expect(sourceParts(source)[1]).toEqual({ text: "Trip to Oslo", to: "/c/c1" });
  expect(sourceText({ kind: "chat", chat: { id: "c1", title: null } })).toBe("From the chat New chat");
  expect(sourceText({ kind: "chat", chat: null })).toBe("From a deleted chat");
  expect(sourceText({ kind: "hand", chat: source.chat })).toBe("Saved by you from the chat Trip to Oslo");
  expect(sourceText({ kind: "hand", chat: null })).toBe("Saved by you from a deleted chat");
  expect(sourceAfter({ kind: "hand", chat: null, restored: 2 })).toBe("you restored version 2");
  expect(sourceText({ kind: "session", session })).toBe("By pi in site on Laptop");
  expect(sourceParts({ kind: "session", session })[1]).toEqual({ text: "site", to: "/code/r1" });
  // One that is no longer on Code's list can't be opened.
  expect(sourceParts({ kind: "session", session: { ...session, id: undefined, name: "Fix the menu" } })[1]).toEqual({ text: "Fix the menu" });
  expect(sourceText({ kind: "session", session: { computer: "PC", name: "", folder: "" } })).toBe("By pi in a session on PC");
  expect(sourceAfter({ kind: "key", key: "Laptop" })).toBe("with the API key Laptop");
  expect(sourceText({ kind: "key", key: null })).toBe("With a deleted API key");
});

const step = (view: Partial<ArtifactStepView> | null, more: Partial<Step> = {}): Step => ({ id: "s", name: "publish_artifact", args: { path: "a.md" }, at: 0, status: "done", view: view ? { kind: "artifact", op: "publish", ...view } : null, ...more });

test("a reply's cards: one for each artifact, with its last version there", () => {
  expect(publishedIn([
    step({ id: "a", title: "A", name: "a.md", v: 1, created: true, file: "f1" }),
    step({ id: "b", title: "B", name: "b.md", v: 4, added: 2, removed: 1, file: "f2" }),
    step({ id: "a", title: "A", name: "a.md", v: 2, added: 3, removed: 0, file: "f3" }),
    step({ error: "too large" }, { status: "error" }), step({ op: "open", id: "c", v: 1 }), step(null, { status: "running" }),
  ])).toEqual([
    { id: "a", title: "A", name: "a.md", n: 2, created: true, added: 3, removed: 0, file: "f3" },
    { id: "b", title: "B", name: "b.md", n: 4, created: false, added: 2, removed: 1, file: "f2" },
  ]);
});

test("the steps in words, and in the folded line", () => {
  const says = (s: Step) => Object.values(wordsOf(s)).filter(Boolean).join(" ");
  expect(says(step(null, { status: "running" }))).toBe("Publishing a.md");
  expect(says(step({ title: "Plan", created: true }))).toBe("Published Plan");
  expect(says(step({ title: "Plan" }))).toBe("Updated Plan");
  expect(says(step({ title: "Plan", same: true }))).toBe("Already published: Plan");
  expect(says(step({ title: "Plan", error: "x" }, { status: "error" }))).toBe("Couldn't publish Plan");
  expect(says(step({ op: "list", count: 2, query: "oslo" }, { name: "list_artifacts" }))).toBe("Looked through artifacts for oslo");
  expect(says(step({ op: "open", title: "Plan", v: 1 }, { name: "open_artifact" }))).toBe("Opened Plan");
  const steps = [step({ id: "a" }), step({ id: "a" }), step({ op: "list", count: 0 }, { name: "list_artifacts" })];
  expect(foldSummary({ thought: false, thinkingMs: null, steps })).toEqual([{ kind: "artifact", text: "1 artifact" }, { kind: "step", text: "1 step" }]);
});
