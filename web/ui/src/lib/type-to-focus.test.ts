import { expect, test } from "bun:test";
import { startsText, type KeyInfo } from "./type-to-focus";

const k = (key: string, o: Partial<KeyInfo> = {}): KeyInfo => ({ key, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, defaultPrevented: false, altGraph: false, ...o });

test("letters, digits, symbols, accents and paste start text", () => {
  for (const key of ["a", "Z", "7", "?", "é", "你", "😀", "Dead", "Process"]) expect(startsText(k(key))).toBe(true);
  expect(startsText(k("v", { ctrlKey: true }))).toBe(true);
  expect(startsText(k("V", { metaKey: true }))).toBe(true);
  expect(startsText(k("@", { ctrlKey: true, altKey: true, altGraph: true }))).toBe(true);
});

test("shortcuts, navigation, space and handled keys don't", () => {
  for (const key of [" ", "Enter", "Tab", "Escape", "ArrowDown", "PageDown", "Shift", "F5", "Backspace"]) expect(startsText(k(key))).toBe(false);
  for (const key of ["c", "r", "a", "f"]) expect(startsText(k(key, { ctrlKey: true }))).toBe(false);
  expect(startsText(k("d", { altKey: true }))).toBe(false);
  expect(startsText(k("a", { defaultPrevented: true }))).toBe(false);
  expect(startsText(k("a", { isComposing: true }))).toBe(false);
  expect(startsText(k(" "), true)).toBe(true); // going on with a draft
  expect(startsText(k("Enter"), true)).toBe(false);
});
