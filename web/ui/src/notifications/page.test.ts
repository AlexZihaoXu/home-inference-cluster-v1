import { expect, test } from "bun:test";
import { isPath, reporter, type Seen } from "./page.ts";

test("says what is seen when it changes, and again only while it's visible", async () => {
  const said: string[] = [];
  const r = reporter((s: Seen) => void said.push(`${s.path} ${s.visible}`), 20);
  r.is("/code/a", false); // opened in the background: nothing was seen
  expect(said).toEqual([]);
  r.is("/code/a", true);
  r.is("/code/a", true);
  expect(said).toEqual(["/code/a true"]);
  await Bun.sleep(70);
  expect(said.length).toBeGreaterThan(2);
  expect(new Set(said)).toEqual(new Set(["/code/a true"]));
  said.length = 0;
  r.is("/", true);
  r.is("/", false);
  r.is("/code/b", false);
  await Bun.sleep(50);
  expect(said).toEqual(["/ true", "/ false"]);
  r.is("/code/b", true);
  r.end();
  await Bun.sleep(50);
  expect(said.slice(2)).toEqual(["/code/b true"]);
});

test("only addresses of this site", () => {
  expect(["/", "/code/a", "//evil.test", "/\\evil.test", "https://evil.test", "", null].map(isPath)).toEqual([true, true, false, false, false, false, false]);
});
