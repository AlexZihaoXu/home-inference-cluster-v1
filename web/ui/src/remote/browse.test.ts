import { describe, expect, test } from "bun:test";
import { inside, isPicture, NOTHING, parentOf, rawOf, type Told, told } from "./browse.ts";

const all = (...m: Told[]) => m.reduce(told, NOTHING);
const text = (from: number, del: number, add: string, more: object = {}): Told => ({ text: { from, del, add, size: 9, ...more } });

describe("what is at a path", () => {
  test("a text comes in pieces, and changes in the middle", () => {
    const half = all(text(0, 0, "one\n", { fresh: true }));
    expect(half.shown).toMatchObject({ kind: "text", text: "one\n", whole: false });
    const there = [text(4, 0, "two\n", { whole: true })].reduce(told, half);
    expect(there.shown).toMatchObject({ text: "one\ntwo\n", whole: true });
    expect(told(there, text(4, 3, "2", { whole: true })).shown).toMatchObject({ text: "one\n2\n" });
  });
  test("one that begins anew takes the old one's place only when it's whole", () => {
    const old = all(text(0, 0, "old", { fresh: true, whole: true }));
    const half = told(old, text(0, 0, "ne", { fresh: true }));
    expect(half.shown).toMatchObject({ text: "old" });
    expect(told(half, text(2, 0, "w", { whole: true }))).toEqual({ shown: { kind: "text", text: "new", size: 9, whole: true, cut: false }, coming: null });
  });
  test("it may become something else", () => {
    const t = all(text(0, 0, "a", { fresh: true, whole: true }));
    expect(told(t, { none: { why: "missing" } }).shown).toEqual({ kind: "none", why: "missing" });
    expect(told(t, { picture: { size: 1, v: "2" } }).shown).toEqual({ kind: "picture", size: 1, v: "2" });
    expect(told(t, { media: { size: 1, v: "2", type: "video/mp4" } }).shown).toEqual({ kind: "media", size: 1, v: "2", type: "video/mp4" });
    expect(told(t, { folder: { list: [{ name: "a" }] } }).shown).toEqual({ kind: "folder", list: [{ name: "a" }], more: false });
    expect(told(t, {})).toBe(t);
  });
  test("paths", () => {
    expect([parentOf("a/b/c"), parentOf("a"), parentOf(""), inside("", "a"), inside("a", "b")]).toEqual(["a/b", "", "", "a", "a/b"]);
    expect([isPicture("a/B.PNG"), isPicture("png"), isPicture("a.svg")]).toEqual([true, false, false]);
    expect([rawOf("s", "a/b &c.mp4", true), rawOf("s", "a.mp4", false, "1:2")]).toEqual(["/api/remote/s/raw?path=a%2Fb%20%26c.mp4&save", "/api/remote/s/raw?path=a.mp4&v=1%3A2"]);
  });
});
