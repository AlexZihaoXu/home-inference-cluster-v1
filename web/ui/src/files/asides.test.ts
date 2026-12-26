import { expect, test } from "bun:test";
import { chosen, type Tab } from "./asides";

const tab = (label: string): Tab => ({ label, icon: null, mark: 0, open: false, toggle: () => {} });

test("a swipe opens what was open last, else the artifacts, else what there is", () => {
  const code = [tab("Activities"), tab("Files"), tab("Artifacts")];
  expect([chosen(code, "Files")?.label, chosen(code, "Something")?.label, chosen(code.slice(0, 2), "Artifacts")?.label, chosen([], "Files")]).toEqual(["Files", "Artifacts", "Activities", null]);
});
