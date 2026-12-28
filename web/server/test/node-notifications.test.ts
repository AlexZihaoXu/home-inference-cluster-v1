// When admins hear of a node that is offline (notifications/nodes.ts), and what it says. What goes out, and to whom: notifications.test.ts.

import { beforeEach, describe, expect, test } from "bun:test";
import { Away, type NodeIs, type NodeNews, NODES, type NodeView, textOf } from "../src/notifications/nodes.ts";

const node = (name: string, is: NodeIs = "here", why = "It can't be reached."): NodeView => ({ id: name.toLowerCase(), name, is, why });

describe("when", () => {
  let now = 0, said: string[] = [], away: Away;
  const short = (n: NodeNews) => ("down" in n ? `down ${n.down.map((v) => v.name)}` : `back ${n.back.map((v) => v.name)} ${n.away / 1000}${n.still.length ? ` without ${n.still.map((v) => v.name)}` : ""}`);
  beforeEach(() => {
    [now, said] = [1_800_000_000_000, []];
    away = new Away((n) => said.push(short(n)), () => now);
  });
  /** So many seconds, in which the nodes are like this. */
  const pass = (s: number, ...all: NodeView[]) => {
    for (let i = 0; i < s; i++, now += 1000) away.tick(all);
  };

  test("after a minute, once, and when it's back", () => {
    pass(30, node("A"));
    pass(60, node("A", "away"));
    expect(said).toEqual([]);
    pass(3600, node("A", "away"));
    expect(said).toEqual(["down A"]);
    pass(60, node("A", "starting"));
    pass(30, node("A"));
    expect(said).toEqual(["down A", "back A 3720"]);
    pass(61, node("A", "away"));
    expect(said).toHaveLength(3);
  });

  test("not for a short time, a restart, or loading; but when that never ends", () => {
    pass(50, node("A", "away"));
    pass(5, node("A"));
    pass(50, node("A", "away"));
    pass(100, node("A", "starting"));
    pass(5, node("A"));
    // A restart by an admin, however long the last answers take.
    pass(900, node("A", "busy"));
    pass(5, node("A", "stopped"));
    pass(120, node("A", "starting"));
    pass(5, node("A"));
    expect(said).toEqual([]);
    pass(NODES.startMs / 1000 + 1, node("A", "starting"));
    expect(said).toEqual(["down A"]);
  });

  test("a restart that fails is told", () => {
    pass(5, node("A", "busy"));
    pass(20, node("A", "starting"));
    pass(61, node("A", "away"));
    expect(said).toEqual(["down A"]);
  });

  test("not when an admin wants it so, also when the machine is then turned off", () => {
    pass(5, node("A"));
    pass(3600, node("A", "asked"));
    pass(5, node("A", "busy"));
    pass(30, node("A", "stopped"));
    pass(3600, node("A", "away"));
    pass(60, node("A", "starting"));
    pass(5, node("A"));
    expect(said).toEqual([]);
    // Its engine is off for a moment when the whole node ends: nobody asked for that.
    pass(4, node("A", "stopped"));
    pass(61, node("A", "away"));
    expect(said).toEqual(["down A"]);
    // Somebody takes care of it: no more about it.
    pass(5, node("A", "asked"));
    pass(5, node("A"));
    pass(3600);
    expect(said).toEqual(["down A"]);
  });

  test("right after the start of the server, only once it's known", () => {
    pass(300, node("A", "unknown"));
    pass(60, node("A", "away"));
    expect(said).toEqual([]);
    pass(1, node("A", "away"));
    expect(said).toEqual(["down A"]);
  });

  test("several at once are one notification, and so is their coming back", () => {
    const [b, c] = [node("B", "away"), node("C", "away")];
    pass(12, node("A", "away"), node("B"), node("C"));
    pass(12, node("A", "away"), b, node("C"));
    pass(120, node("A", "away"), b, c);
    expect(said).toEqual(["down A,B,C"]);
    pass(20, node("A"), b, c);
    pass(20, node("A"), node("B"), c);
    expect(said).toHaveLength(1);
    pass(1, node("A"), node("B"), node("C"));
    expect(said).toEqual(["down A,B,C", "back A,B,C 160"]);
  });

  test("one that stays away doesn't hold up the others, and is still named", () => {
    pass(70, node("A", "away"), node("B"));
    pass(70, node("A", "away"), node("B", "away"));
    expect(said).toEqual(["down A", "down A,B"]);
    pass(60, node("A", "away"), node("B"));
    expect(said.slice(2)).toEqual(["back B 70 without A"]);
  });
});

test("what it says", () => {
  const says = (n: NodeNews, names = true) => Object.values(textOf(n, names));
  const [a, b] = [node("Attic", "away", "Low memory: it starts again by itself."), node("Cellar")];
  expect(says({ down: [a] })).toEqual(["Attic is offline", "Its model can't answer. Low memory: it starts again by itself."]);
  expect(says({ down: [a] }, false)).toEqual(["A node is offline", "Its model can't answer. Low memory: it starts again by itself."]);
  expect(says({ down: [a, b] })).toEqual(["Attic and Cellar are offline", "Their models can't answer."]);
  expect(says({ down: [a, b] }, false)).toEqual(["2 nodes are offline", "Their models can't answer."]);
  expect(says({ down: [a, b, a, b] })[0]).toBe("4 nodes are offline");
  const back = (min: number, still: NodeView[] = [], names = true) => says({ back: [a], away: min * 60_000, still }, names);
  expect(back(36)).toEqual(["Attic is back", "It was away for 36 min."]);
  expect([1.2, 60, 402, 1440, 3000].map((m) => back(m)[1])).toEqual(["It was away for 1 min.", "It was away for 1 h.", "It was away for 6 h 42 min.", "It was away for 1 day.", "It was away for 2 days 2 h."]);
  expect(back(36, [b])[1]).toBe("It was away for 36 min. Cellar is still offline.");
  expect(back(36, [b], false)).toEqual(["A node is back", "It was away for 36 min. 1 other is still offline."]);
  expect(says({ back: [a, b], away: 36 * 60_000, still: [] })).toEqual(["Attic and Cellar are back", "They were away for up to 36 min."]);
});
