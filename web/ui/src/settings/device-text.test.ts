import { expect, test } from "bun:test";
import type { Facts } from "../notifications/device.ts";
import { aboutDevice, aboutHere, testSent } from "./device-text.ts";

const f = (more: Partial<Facts> = {}): Facts => ({ ua: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36", touch: 5, app: false, can: true, permission: "default", ...more });

test("what stands under this device", () => {
  expect(aboutHere("yes", f(), "HIC")).toBe("Get them here, in Chrome on Android");
  expect(aboutHere("yes", f({ ua: "" }), "HIC")).toBe("Get them here");
  expect(aboutHere("home", f(), "HIC")).toStartWith("Add HIC to your Home Screen first: Share, then Add to Home Screen.");
  expect(aboutHere("blocked", f({ app: true }), "HIC")).toBe("They're blocked here. Allow them in Android's settings, under Notifications, HIC.");
  expect([testSent(f(), "HIC"), testSent(f({ app: true }), "HIC")].map((s) => / that (\w+) may/.exec(s)?.[1])).toEqual(["Chrome", "HIC"]);
});

test("the line under a device", () => {
  const now = new Date(2026, 11, 25, 18, 0).getTime();
  expect(aboutDevice({ added: now - 1000, last_ok: null }, now)).toBe("Added today, not reached yet");
  expect(aboutDevice({ added: now - 86_400_000, last_ok: now - 3_600_000 }, now)).toMatch(/^Added yesterday, last reached at 5:00\sPM$/);
  expect(aboutDevice({ added: now - 40 * 86_400_000, last_ok: now - 86_400_000 }, now)).toBe("Added Nov 15, last reached yesterday");
});
