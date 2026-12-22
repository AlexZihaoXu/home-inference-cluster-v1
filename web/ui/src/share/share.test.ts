import { expect, test } from "bun:test";
import { linkOf, reach, tokenIn } from "./data";

test("the link and back", () => {
  const token = "aB3".repeat(10) + "xy";
  expect(linkOf({ token }, "http://chat.example:8490")).toBe(`http://chat.example:8490/s/${token}`);
  expect(tokenIn(`/s/${token}`)).toBe(token);
  expect(tokenIn(`/s/${token}/`)).toBe(token);
  // Asked about all the same: the page then looks like that of any link that is off.
  for (const p of ["/s/", "/s/..%2fchats", "/s/a/b", `/s/${token}x`, "/s/a b"]) expect(tokenIn(p)).toBe("none");
});

test("who can open it, in words", () => {
  const people = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), email: `${i}@example.com` }));
  expect(reach({ access: "anyone", people: [] }, true)).toBe("Anyone with the link");
  expect(reach({ access: "anyone", people: people(2) }, false)).toBe("Only you for now");
  expect([0, 1, 3].map((n) => reach({ access: "people", people: people(n) }, true))).toEqual(["Only you so far", "1 person", "3 people"]);
});
