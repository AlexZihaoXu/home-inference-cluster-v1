import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { iconSvg } from "./icon";

test("the icon in the file is the one in the default accent", () => {
  expect(readFileSync(new URL("../../public/favicon.svg", import.meta.url), "utf8").trim()).toBe(iconSvg("#cc7d5e"));
});
test("eyes can be seen on every color", () => {
  expect(iconSvg("#cc7d5e")).toContain('<g fill="#2a1812">');
  expect(iconSvg("#101010")).toContain('<g fill="#fff8f2">');
});
