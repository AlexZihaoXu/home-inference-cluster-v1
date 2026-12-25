import { describe, expect, test } from "bun:test";
import { apart, blocksOf, EMPTY, endOf, follow, type Live, merge, type Sent, settle, turnsOf, withWaits } from "./session.ts";
import type { Item, SessionEvent } from "./types.ts";

const user = (id: string, text = id, from: "pi" | "hic" = "pi"): Item => ({ kind: "user", id, at: 1, text, from });
const text = (id: string, t = id, open = false): Item => ({ kind: "text", id, at: 1, text: t, open });
const run = (id: string, out = ""): Item => ({ kind: "tool", id, at: 1, tool: "run", state: "running", what: "x", out });
const snap = (items: Item[], more = false): SessionEvent => ({ t: "snap", n: 0, items, more, last: true });
const after = (...events: SessionEvent[]) => follow(EMPTY, events);
const ids = (l: Live) => l.items?.map((i) => i.id);

describe("a followed session", () => {
  test("nothing is shown before the first snapshot is complete", () => {
    const half = after({ t: "snap", n: 0, items: [user("a")] });
    expect(half.items).toBeNull();
    expect(ids(follow(half, [{ t: "snap", n: 1, items: [text("b")], last: true }]))).toEqual(["a", "b"]);
  });

  test("what comes between the parts of a snapshot is added after it", () => {
    const l = after({ t: "snap", n: 0, items: [user("a")] }, { t: "add", id: "b", text: " more" }, { t: "item", item: user("c") }, { t: "snap", n: 1, items: [text("b")], last: true });
    expect(ids(l)).toEqual(["a", "b", "c"]);
    expect(l.items![1]).toMatchObject({ text: "b more" });
  });

  test("a snapshot that starts over replaces the half of another", () => {
    expect(ids(after({ t: "snap", n: 0, items: [user("a")] }, snap([user("b")])))).toEqual(["b"]);
  });

  test("items: new ones at the end, known ones in place; more text and output", () => {
    const l = after(snap([user("a"), text("b", "He", true), run("c", "1\n")]), { t: "add", id: "b", text: "llo" }, { t: "add", id: "c", text: "2\n" }, { t: "add", id: "nope", text: "x" }, { t: "item", item: text("d") }, { t: "item", item: text("b", "Hello.") });
    expect(l.items).toEqual([user("a"), text("b", "Hello."), run("c", "1\n2\n"), text("d")].map((i) => expect.objectContaining(i)) as unknown as Item[]);
  });

  test("the state it had isn't changed", () => {
    const one = after(snap([text("a", "x", true)]));
    const items = one.items;
    const two = follow(one, [{ t: "add", id: "a", text: "y" }]);
    expect(items![0]).toMatchObject({ text: "x" });
    expect(two.items![0]).toMatchObject({ text: "xy" });
  });

  test("facts, state and permission; a missing fact stays as it was", () => {
    const l = after({ t: "facts", model: "M", level: "high", context: { used: 1, size: 2 } }, { t: "facts", level: "low" }, { t: "state", state: "idle", since: 5, ended: "done" }, { t: "replies", allowed: true });
    expect(l).toMatchObject({ model: "M", level: "low", context: { used: 1, size: 2 }, state: "idle", since: 5, ended: "done", replies: true });
  });

  test("the commands, and that pi makes room, until the next state", () => {
    const l = after({ t: "commands", list: [{ name: "compact", kind: "pi", about: "" }] }, { t: "state", state: "working", room: true });
    expect([EMPTY.commands, l.commands?.length, l.room]).toEqual([null, 1, true]);
    expect(follow(l, [{ t: "state", state: "idle" }]).room).toBe(false);
  });

  test("gone, and back with the next snapshot", () => {
    const l = after(snap([user("a")]), { t: "gone", why: "lost" });
    expect([l.gone, ids(l)]).toEqual(["lost", ["a"]]);
    expect(follow(l, [snap([user("a")])]).gone).toBeNull();
  });
});

describe("a new snapshot", () => {
  test("what didn't change stays the same object", () => {
    const old = [user("a"), text("b")];
    const now = merge(old, [user("a"), text("b", "changed")], false).items;
    expect(now[0]).toBe(old[0]!);
    expect(now[1]).not.toBe(old[1]!);
  });
  test("earlier items that are known here stay, if they were only left out", () => {
    const l = follow(after(snap([user("a"), text("b"), user("c")])), [snap([user("c"), text("d")], true)]);
    expect([ids(l), l.more]).toEqual([["a", "b", "c", "d"], false]);
    expect(ids(follow(l, [snap([user("x")], true)]))).toEqual(["x"]);
    expect(ids(follow(l, [snap([user("c")])]))).toEqual(["c"]); // all there is: the others are really gone
  });
});

test("a long output keeps its end, from the start of a line", () => {
  expect(endOf("short")).toEqual({ out: "short", cut: false });
  const { out, cut } = endOf(Array.from({ length: 5000 }, (_, i) => `line ${i}\n`).join(""));
  expect(cut).toBe(true);
  expect(out).toStartWith("line ");
  expect(out).toEndWith("line 4999\n");
  expect(out.length).toBeLessThan(12_100);
});

describe("turns", () => {
  test("a message with what came after it; the beginning may have none", () => {
    const t = turnsOf([text("x"), user("a"), text("b"), run("c"), user("d")], []);
    expect(t.map((x) => [x.key, x.user?.id ?? null, x.rest.map((i) => i.id)])).toEqual([["x", null, ["x"]], ["a", "a", ["b", "c"]], ["d", "d", []]]);
  });
  test("what was set after an answer stands apart from it; of several levels in a row the last", () => {
    const note = (id: string, sort: "thinking" | "model" | "error") => ({ kind: "note", id, at: 1, text: id, sort }) as Item;
    const ids = (rest: Item[]) => { const a = apart(rest); return [a.rest.map((x) => x.id), a.after.map((x) => x.id)]; };
    expect(ids([text("a"), note("low", "thinking"), note("high", "thinking"), note("m", "model")])).toEqual([["a"], ["high", "m"]]);
    expect(ids([note("max", "thinking"), text("a"), note("e", "error")])).toEqual([["max", "a", "e"], []]);
  });
  test("those that didn't change stay the same objects", () => {
    const [a, b, c, d] = [user("a"), text("b"), user("c"), text("d")];
    const one = turnsOf([a, b, c, d], []);
    const two = turnsOf([a, b, c, { ...d, text: "more" } as Item], one);
    expect(two[0]).toBe(one[0]!);
    expect(two[1]).not.toBe(one[1]!);
  });
  test("steps next to each other are one list", () => {
    expect(blocksOf([run("a"), { kind: "thinking", id: "t", at: 1, text: "" }, text("b"), run("c")]).map((b) => ("steps" in b ? b.steps.map((s) => s.id) : b.key))).toEqual([["a", "t"], "b", ["c"]]);
  });
});

describe("messages from here", () => {
  const sent = (key: string, t: string, last: string | null, state: Sent["state"] = "there"): Sent => ({ key, text: t, state, after: last });
  test("go once they're in the conversation, each for one", () => {
    const list = [sent("1", "go on", "a"), sent("2", "go on", "a")];
    expect(settle(list, [user("a", "go on", "hic")])).toBe(list); // that was before
    expect(settle(list, [user("a"), user("b", "go on", "hic")]).map((m) => m.key)).toEqual(["2"]);
    expect(settle(list, [user("a"), user("b", "go on", "hic"), user("c", " go on\n", "hic")])).toEqual([]);
  });
  test("with files, also without a word; it's said which one it was", () => {
    const list = [{ ...sent("1", "", "a"), files: [{ key: "f", name: "a.png", size: 1, file: null, picture: "blob:x" }] }];
    const seen: string[] = [];
    expect(settle(list, [user("a"), user("b", "hm", "hic")])).toBe(list);
    expect(settle(list, [user("a"), user("b", "", "hic")], (m, item) => seen.push(`${m.key} ${item.id}`))).toEqual([]);
    expect(seen).toEqual(["1 b"]);
  });
  test("also when pi only shows the beginning of a long one", () => {
    const long = { ...user("b", "Look at the", "hic"), cut: true } as Item;
    expect(settle([sent("1", "Look at the vouchers", "a")], [user("a"), long])).toEqual([]);
    expect(settle([sent("1", "Look at the vouchers", "a")], [user("a"), user("b", "Look at the", "hic")]).length).toBe(1);
  });
  test("not by what was typed in pi; also when only pi's answer was lost", () => {
    const list = [sent("1", "go on", null, "failed"), sent("2", "stop", null)];
    expect(settle(list, [user("b", "go on", "pi")])).toBe(list);
    expect(settle(list, [user("b", "go on", "hic")]).map((m) => m.key)).toEqual(["2"]);
  });
  test("those that wait in pi are there on a page that doesn't know them, each once", () => {
    const told = [{ text: "first" }, { text: "go on", files: ["a.png"] }, { text: "go on" }];
    const texts = (l: readonly Sent[]) => l.map((m) => `${m.text} ${m.key.startsWith("waits") ? "pi" : "here"}`);
    expect(texts(withWaits([], told))).toEqual(["first pi", "go on pi", "go on pi"]);
    expect(withWaits([], told)[1]).toMatchObject({ state: "there", files: [{ name: "a.png" }] });
    expect(texts(withWaits([sent("1", "go on ", null), sent("2", "new", null, "sending")], told))).toEqual(["first pi", "go on pi", "go on  here", "new here"]);
    const mine = [sent("1", "the password=hunter22 there", null), sent("2", "a long one", null)];
    expect(withWaits(mine, [{ text: "the password=[hidden] there" }, { text: "a lo", cut: true }])).toBe(mine);
  });
  test("one that is read waits no more, also before pi says so", () => {
    const l = after(snap([user("a")]), { t: "waits", list: [{ text: "go on" }, { text: "go on" }, { text: "/fix it" }] }, { t: "item", item: user("b", "go on", "hic") });
    expect(l.waits.map((w) => w.text)).toEqual(["go on", "/fix it"]);
    expect(follow(l, [{ t: "item", item: { ...user("c", "long text", "hic"), typed: "/fix it" } as Item }, { t: "item", item: user("d", "go on") }]).waits.map((w) => w.text)).toEqual(["go on"]);
    expect(follow(l, [{ t: "gone", why: "lost" }]).waits).toEqual([]);
  });
});
