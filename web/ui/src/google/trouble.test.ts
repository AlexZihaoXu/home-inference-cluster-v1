import { expect, test } from "bun:test";
import { troubleOf } from "./trouble";

test("what went wrong with Google's window, in words", () => {
  const err = (code: string) => Object.assign(new Error("Firebase: Error (auth/…)."), { code });
  expect(troubleOf(err("auth/popup-blocked")).text).toContain("pop-ups");
  expect(troubleOf(err("auth/popup-closed-by-user")).calm).toBe(true);
  expect(troubleOf(err("auth/network-request-failed")).text).toContain("connection");
  expect(troubleOf(err("auth/unauthorized-domain")).text).toContain("admin");
  expect(troubleOf(err("auth/internal-error")).text).toContain("blocker");
  for (const odd of [err("auth/something-new"), new Error("x"), null, undefined, "x", { code: 5 }]) expect(troubleOf(odd)).toEqual({ text: "That didn't work. Try again." });
});
