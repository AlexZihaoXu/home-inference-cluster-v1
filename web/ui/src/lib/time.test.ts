import { expect, test } from "bun:test";
import { untilLabel } from "./time";

test("when a link ends", () => {
  const now = new Date(2026, 11, 26, 23, 30);
  const label = (d: Date) => untilLabel(d.getTime(), now).replace(/ at .*/, "");
  expect([label(new Date(2026, 11, 26, 23, 50)), label(new Date(2026, 11, 27, 0, 10)), label(new Date(2026, 11, 27, 23, 30)), label(new Date(2026, 11, 28, 1, 0))]).toEqual(["today", "tomorrow", "tomorrow", new Date(2026, 11, 28).toLocaleDateString(undefined, { month: "short", day: "numeric" })]);
});
