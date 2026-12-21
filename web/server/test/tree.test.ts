import { describe, expect, test } from "bun:test";
import { selectionsForPath, Tree, type TreeNode } from "../src/tree.ts";

const n = (id: string, parent: string | null, t: number, sel: string | null = null): TreeNode => ({
  id, parent_id: parent, selected_child_id: sel, created_at: t,
});

// u1 ─ a1 ─ u2 ─ a2
//    └ a1b      └ a2b ─ u3 ─ a3
// u1b ─ a1c          (an edit of the first message)
const nodes = [
  n("u1", null, 1, "a1"),
  n("a1", "u1", 2, "u2"),
  n("u2", "a1", 3, "a2b"),
  n("a2", "u2", 4),
  n("a1b", "u1", 5),
  n("a2b", "u2", 6, "u3"),
  n("u3", "a2b", 7, "a3"),
  n("a3", "u3", 8),
  n("u1b", null, 9, "a1c"),
  n("a1c", "u1b", 10),
];

describe("Tree", () => {
  const t = new Tree(nodes);

  test("path from root to a leaf", () => {
    expect(t.pathTo("a3").map((x) => x.id)).toEqual(["u1", "a1", "u2", "a2b", "u3", "a3"]);
    expect(t.pathTo("missing")).toEqual([]);
  });

  test("siblings are versions, oldest first", () => {
    expect(t.siblingsOf("a1").map((x) => x.id)).toEqual(["a1", "a1b"]);
    expect(t.siblingsOf("a2b").map((x) => x.id)).toEqual(["a2", "a2b"]);
    expect(t.siblingsOf("u1b").map((x) => x.id)).toEqual(["u1", "u1b"]);
    expect(t.siblingsOf("u3").map((x) => x.id)).toEqual(["u3"]);
  });

  test("switching a version follows the remembered branch", () => {
    expect(t.leafFrom("u1")).toBe("a3"); // u1 → a1 → u2 → a2b (selected) → u3 → a3
    expect(t.leafFrom("a2")).toBe("a2");
    expect(t.leafFrom("a1b")).toBe("a1b");
    expect(t.leafFrom("u1b")).toBe("a1c");
  });

  test("without a remembered child, the newest child wins", () => {
    const t2 = new Tree([n("u1", null, 1), n("a1", "u1", 2), n("a1b", "u1", 3)]);
    expect(t2.leafFrom("u1")).toBe("a1b");
  });

  test("resolveLeaf keeps a valid stored leaf, else picks the newest root's branch", () => {
    expect(t.resolveLeaf("a2")).toBe("a2");
    expect(t.resolveLeaf("gone")).toBe("a1c");
    expect(t.resolveLeaf(null)).toBe("a1c");
    expect(new Tree([]).resolveLeaf(null)).toBeNull();
  });

  test("selections for a path remember each step", () => {
    expect(selectionsForPath(t.pathTo("a2"))).toEqual([
      { parent: "u1", child: "a1" },
      { parent: "a1", child: "u2" },
      { parent: "u2", child: "a2" },
    ]);
  });

  test("cycles and dangling parents don't hang", () => {
    const bad = new Tree([n("x", "y", 1, "y"), n("y", "x", 2, "x"), n("z", "nope", 3)]);
    expect(bad.pathTo("x").length).toBeLessThanOrEqual(2);
    expect(bad.siblingsOf("z").map((s) => s.id)).toContain("z"); // dangling parent → treated as a root
    expect(typeof bad.leafFrom("x")).toBe("string");
  });
});
