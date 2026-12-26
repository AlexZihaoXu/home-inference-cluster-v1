import { expect, test } from "bun:test";
import { type ArtifactShare, behind, type FileShare, linkOf, reach, tokenIn } from "./data";

test("the link and back", () => {
  const token = "aB3".repeat(10) + "xy";
  expect(linkOf({ token }, "http://chat.example:8490")).toBe(`http://chat.example:8490/s/${token}`);
  expect(tokenIn(`/s/${token}`)).toBe(token);
  expect(tokenIn(`/s/${token}/`)).toBe(token);
  // Asked about all the same: the page then looks like that of any link that is off.
  for (const p of ["/s/", "/s/..%2fchats", "/s/a/b", `/s/${token}x`, "/s/a b"]) expect(tokenIn(p)).toBe("none");
});

test("the window says when the link doesn't show what is there now", () => {
  const common = { id: "s", token: "t", access: "anyone" as const, people: [], createdAt: 1, until: null };
  const file: FileShare = { ...common, title: null, chatId: "c", path: "a.md", file: "f1" };
  const of = (f: string | null, old = false) => behind(file, { kind: "file", chatId: "c", file: f, old });
  expect([of("f1"), of(null), of("f2"), of("f2", true)]).toEqual([null, null, "The file has changed since then.", "The link shows another version, not the one you have open."]);
  const artifact = (version: number | null): ArtifactShare => ({ ...common, title: "Plan", artifact: { id: "a", title: "Plan", name: "a.md", version: 3 }, version });
  const now = (s: ArtifactShare, version: number, title = "Plan") => behind(s, { kind: "artifact", id: "a", title, version });
  expect([now(artifact(null), 5, "Other"), now(artifact(3), 3), now(artifact(3), 5), now(artifact(3), 3, "Other")]).toEqual([null, null, "There is a newer version, 5.", "It has another title by now."]);
  expect(behind(null, { kind: "artifact", id: "a", title: "Plan", version: 1 })).toBeNull();
});

test("who can open it, in words", () => {
  const people = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), email: `${i}@example.com` }));
  expect(reach({ access: "anyone", people: [] }, true)).toBe("Anyone with the link");
  expect(reach({ access: "anyone", people: people(2) }, false)).toBe("Only you for now");
  expect([0, 1, 3].map((n) => reach({ access: "people", people: people(n) }, true))).toEqual(["Only you so far", "1 person", "3 people"]);
});
