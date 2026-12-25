import { afterEach, expect, test } from "bun:test";
import { withDevice } from "./new-login.ts";

const was = { fetch: globalThis.fetch, navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator")! };
afterEach(() => {
  globalThis.fetch = was.fetch;
  Object.defineProperty(globalThis, "navigator", was.navigator);
});

function setUp(here: boolean) {
  const did: string[] = [];
  const subscription = { toJSON: () => ({ endpoint: "https://push.test/1", keys: { p256dh: "p", auth: "a" } }) };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => subscription } }) } } });
  globalThis.fetch = (async (path: string, init: RequestInit) => {
    did.push(`${init.method} ${path}${init.body ? ` ${JSON.parse(String(init.body)).name}` : ""}`);
    return Response.json({ key: "K", kinds: {}, names: false, devices: [{ id: "d", name: "Chrome on Mac", here }] });
  }) as unknown as typeof fetch;
  return did;
}

test("a new login keeps the notifications here", async () => {
  const did = setUp(true);
  expect(await withDevice(async () => (did.push("change"), 7))).toBe(7);
  expect(did).toEqual(["GET /api/notifications", "change", "POST /api/notifications/devices Chrome on Mac"]);
});

test("but doesn't turn them on, nor after a refusal", async () => {
  const off = setUp(false);
  await withDevice(async () => off.push("change"));
  expect(off).toEqual(["GET /api/notifications", "change"]);
  const did = setUp(true);
  await expect(withDevice(async () => { throw new Error("This isn't your current password."); })).rejects.toThrow("current password");
  expect(did).toEqual(["GET /api/notifications"]);
});
