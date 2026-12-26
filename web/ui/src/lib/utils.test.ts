import { expect, test } from "bun:test";
import { cn } from "./utils";

test("our own sizes of text are sizes, not colours", () => {
  expect(cn("text-sm leading-5 text-muted-foreground", "text-13 leading-l18")).toBe("text-muted-foreground text-13 leading-l18");
  expect(cn("text-content", "text-foreground")).toBe("text-content text-foreground");
});
