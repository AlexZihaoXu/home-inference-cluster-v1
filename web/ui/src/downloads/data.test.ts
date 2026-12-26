import { expect, test } from "bun:test";
import { downloadIn } from "./data";

test("which links download a file of one's own", () => {
  const token = "aB3".repeat(7) + "x", here = "https://chat.example.com";
  const of = (url: string) => downloadIn(url, here);
  expect([`${here}/d/${token}`, `/d/${token}`, `${here}/d/${token}/`].map(of)).toEqual([token, token, token]);
  for (const url of [`https://other.example/d/${token}`, `//other.example/d/${token}`, `${here}/d/${token}x`, `${here}/d/`, `${here}/s/${token}`, `${here}/d/${token}/file`, `javascript:alert(1)//d/${token}`, "https://", ""]) expect(of(url)).toBeNull();
});
