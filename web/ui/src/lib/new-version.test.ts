import { expect, test } from "bun:test";
import { assetsIn, isNewer } from "./new-version";

const page = (js: string) => `<html><head><script src="/assets/theme-boot-1.js"></script><script type="module" crossorigin src="/assets/${js}"></script><link rel="stylesheet" href="/assets/index-c.css"><link rel="icon" href="/favicon.svg"></head></html>`;

test("a build is told apart by its hashed files", () => {
  expect(assetsIn(page("index-a.js"))).toEqual(["/assets/index-a.js", "/assets/index-c.css", "/assets/theme-boot-1.js"]);
  expect(isNewer(assetsIn(page("index-a.js")), assetsIn(page("index-a.js")))).toBe(false);
  expect(isNewer(assetsIn(page("index-a.js")), assetsIn(page("index-b.js")))).toBe(true);
});

test("pages without hashed files never count as a new version", () => {
  expect(isNewer(assetsIn(page("index-a.js")), assetsIn("UI not built"))).toBe(false);
  expect(isNewer([], assetsIn(page("index-a.js")))).toBe(false);
});
