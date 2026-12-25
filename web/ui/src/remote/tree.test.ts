import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { StreamHandlers } from "./stream.ts";
import { type Folders, followable, followTree, inOrder, nextTurn, type ToldFolder, toldFolders } from "./tree.ts";

const names = (f: Folders, path = "") => f.get(path)?.list.map((e) => e.name);
const all = (...told: ToldFolder[]) => toldFolders(new Map(), told);

describe("what the stream says of the folders", () => {
  test("a folder, and then what is different in it, in the order of pi", () => {
    const one = all({ path: "", fresh: true, list: [{ name: "src", dir: true }, { name: "b2" }, { name: "b10" }] });
    const two = toldFolders(one, [{ path: "", list: [{ name: "b3", size: 1 }, { name: "a", dir: true }, { name: "b2", size: 5 }], gone: ["b10"], more: true }]);
    expect(two.get("")).toEqual({ list: [{ name: "a", dir: true }, { name: "src", dir: true }, { name: "b2", size: 5 }, { name: "b3", size: 1 }], more: true });
    expect(names(one)).toEqual(["src", "b2", "b10"]);
    // One that is told anew has nothing of before.
    expect(names(toldFolders(two, [{ path: "", fresh: true, list: [{ name: "x" }] }]))).toEqual(["x"]);
    expect(toldFolders(two, [{ path: "", gone: ["b3"] }]).get("")).toMatchObject({ more: false });
  });
  test("one that isn't there, and is there again", () => {
    const none = all({ path: "a", none: "missing" });
    expect(none.get("a")).toEqual({ list: [], more: false, why: "missing" });
    expect(toldFolders(none, [{ path: "a", fresh: true }]).get("a")).toEqual({ list: [], more: false });
  });
  test("no two names are the same to the order", () => expect([{ name: "a" }, { name: "A" }, { name: "b", dir: true }].sort(inOrder).map((e) => e.name)).toEqual(["b", "A", "a"]));
  test("as many as can be followed", () => {
    expect(followable(["", "a", "b/c"])).toEqual(["a", "b/c"]);
    expect(followable(Array.from({ length: 300 }, (_, i) => `d${i}`))).toHaveLength(200);
    expect(followable(Array.from({ length: 100 }, () => "x".repeat(2000)))).toHaveLength(50);
  });
  test("one path that is too long doesn't stop the others", () => expect(followable(["a", "x".repeat(2001), "b"])).toEqual(["a", "b"]));
  test("no more than a thousand of a folder, whatever is said", () => {
    let f: Folders = new Map();
    for (let n = 0; n < 5; n++) f = toldFolders(f, [{ path: "", list: Array.from({ length: 1000 }, (_, i) => ({ name: `${n}-${i}` })) }]);
    expect(f.get("")!.list).toHaveLength(1000);
  });
  test("whose turn it is", () => {
    const seen = new Map([["", 3], ["a", 1], ["b", 2]]);
    expect([nextTurn(["", "a", "b", "c"], new Set(), seen), nextTurn(["", "a", "b"], new Set(["a"]), seen), nextTurn(["a"], new Set(["a"]), seen)]).toEqual(["c", "b", undefined]);
  });
});

describe("following", () => {
  const streams: Array<StreamHandlers & { url: string; over: boolean }> = [];
  const calls: Array<{ body: any; done: () => void; fail: (e: unknown) => void }> = [];
  let told: ToldFolder[] = [];
  let trouble: string[] = [];
  let f: ReturnType<typeof followTree>;
  const live = () => streams.filter((s) => !s.over);
  const paths = () => live().map((s) => decodeURIComponent(s.url.split("path=")[1] ?? "-"));
  const settle = () => Bun.sleep(1);
  beforeEach(() => {
    [streams.length, calls.length, told, trouble] = [0, 0, [], []];
    f = followTree("s", { onFolders: (t) => void told.push(...t), onTrouble: (t) => void trouble.push(t) }, {
      stream: (url, _names, on) => {
        const s = { ...on, url, over: false };
        streams.push(s);
        return () => void (s.over = true);
      },
      call: ((_m: string, _p: string, body: unknown) => new Promise<unknown>((done, fail) => calls.push({ body, done: () => done({ ok: true }), fail }))) as never,
    });
  });
  afterEach(() => {
    f.stop();
    setSystemTime();
  });

  test("one stream, and one request at a time for what is open", async () => {
    f.open(["a"]);
    expect([paths(), calls.length]).toEqual([["-"], 0]);
    streams[0]!.on("tree", { id: "t1" });
    expect(calls[0]!.body).toEqual({ tree: "t1", open: ["a"] });
    f.open(["a", "b"]);
    f.open(["a", "b", "c"]);
    expect(calls).toHaveLength(1);
    calls[0]!.done();
    await settle();
    expect(calls.slice(1).map((c) => c.body)).toEqual([{ tree: "t1", open: ["a", "b", "c"] }]);
    calls[1]!.done();
    await settle();
    f.open(["a", "b", "c"]);
    expect(calls).toHaveLength(2);
    streams[0]!.on("folders", { folders: [{ path: "a", fresh: true }] });
    expect(told).toEqual([{ path: "a", fresh: true }]);
    // After a break it's another tree, which hears all of it again.
    streams[0]!.onBreak!();
    f.open(["b"]);
    expect(calls).toHaveLength(2);
    streams[0]!.on("tree", { id: "t2" });
    expect(calls[2]!.body).toEqual({ tree: "t2", open: ["b"] });
    f.stop();
    calls[2]!.done();
    await settle();
    expect([live().length, calls.length]).toEqual([0, 3]);
  });

  test("none open: the stream is enough. One that is gone isn't asked again", async () => {
    streams[0]!.on("tree", { id: "t1" });
    expect(calls).toHaveLength(0);
    f.open(["a"]);
    calls[0]!.fail({ status: 404 });
    await settle();
    expect(calls).toHaveLength(1);
    streams[0]!.onRefused!(409, "offline");
    streams[0]!.onRefused!(404, "no");
    expect(trouble).toEqual(["offline"]);
  });

  test("an older package: a few folders at a time, each has its turn", () => {
    f.open(["a", "b", "c", "d", "e"]);
    streams[0]!.onRefused!(501, "update");
    expect([trouble, paths()]).toEqual([[], ["", "a", "b", "c"]]);
    const say = (path: string, data: object) => live().find((s) => s.url.endsWith(`path=${path}`))!.on("file", data);
    say("", { folder: { list: [{ name: "a", dir: true }] } });
    expect(paths()).toEqual(["a", "b", "c", "d"]);
    say("a", { none: { why: "denied" } });
    expect(paths()).toEqual(["b", "c", "d", "e"]);
    // All have been seen or are being looked at: these stay.
    for (const p of ["b", "c", "d", "e"]) say(p, { folder: { list: [], more: true } });
    expect(paths()).toEqual(["b", "c", "d", "e"]);
    expect(told.slice(0, 3)).toEqual([{ path: "", fresh: true, list: [{ name: "a", dir: true }], more: undefined }, { path: "a", none: "denied" }, { path: "b", fresh: true, list: [], more: true }]);
    f.open(["b"]);
    expect(paths()).toEqual(["b", ""]);
    // One that nobody has seen doesn't wait for its turn, also when it was closed and is opened again.
    say("", { folder: { list: [] } });
    f.open(["b", "f", "g", "h"]);
    for (const p of ["f", "g"]) say(p, { folder: { list: [] } });
    expect(paths()).toEqual(["", "f", "g", "h"]);
    say("h", { folder: { list: [] } });
    f.open(["b", "f", "g", "h", "a"]);
    expect(paths()).toEqual(["f", "g", "h", "a"]);
    f.open(["b"]);
    // Much later the package may be a newer one.
    setSystemTime(Date.now() + 60_000);
    live()[0]!.onBreak!();
    expect(live().map((s) => s.url)).toEqual(["/api/remote/s/tree"]);
  });

  test("an older package and many folders: it leaves some of what a person can ask for to the others", () => {
    f.open(Array.from({ length: 150 }, (_, i) => `d${i}`));
    streams[0]!.onRefused!(501, "update");
    for (let i = 1; i < streams.length; i++) if (!streams[i]!.over) streams[i]!.on("file", { folder: { list: [] } });
    expect([streams.length - 1, live().length]).toEqual([30, 4]);
  });
});
