import { expect, test } from "bun:test";
import { readTrip } from "./trip";

const HERE = "https://chat.example.com";
const trip = (to: unknown, ended: unknown = true) => readTrip(JSON.stringify({ to, ended }), HERE);

test("back to where one was", () => {
  for (const to of ["/", "/c/abc", "/settings/usage?from=2026-12-01&to=2026-12-02", "/s/token#x"]) expect(trip(to)).toEqual({ to, ended: true });
  expect(readTrip(null, HERE)).toEqual({ to: "/", ended: false });
});

test("never to another site, and not in a circle", () => {
  for (const to of ["https://evil.example", "//evil.example", "/\\evil.example", "\\\\evil.example", "/\t/evil.example", "javascript:alert(1)", "data:text/html,x", "https://chat.example.com.evil.example/", "http://chat.example.com/", "/x/..//evil.example", "/.//evil.example", "blob:https://chat.example.com/x", "/sign-in", "/sign-in?x", "http://", "", 5, null]) {
    expect(trip(to).to).toBe("/");
  }
  for (const raw of ["", "null", "x", "[]", "5"]) expect(readTrip(raw, HERE)).toEqual({ to: "/", ended: false });
});
