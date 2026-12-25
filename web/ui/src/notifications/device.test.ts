import { afterEach, expect, test } from "bun:test";
import { abilityOf, type Facts, isFor, nameOf, subscribe, unsubscribe, whereToAllow } from "./device.ts";

const UA = {
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
  android: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
  samsung: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36",
  firefox: "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
  home: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
};
const f = (ua: keyof typeof UA, more: Partial<Facts> = {}): Facts => ({ ua: UA[ua], touch: 0, app: false, can: true, permission: "default", ...more });

test("what a device is called", () => {
  expect((Object.keys(UA) as Array<keyof typeof UA>).map((u) => nameOf(f(u)))).toEqual([
    "Chrome on Windows", "Edge on Windows", "Chrome on Android", "Samsung Internet on Android", "Firefox on Linux", "Safari on Mac", "Safari on iPhone", "iPhone",
  ]);
  expect([nameOf(f("mac", { touch: 5 })), nameOf(f("chrome", { brand: "Brave" })), nameOf({ ua: "", touch: 0 })]).toEqual(["Safari on iPad", "Brave on Windows", "A browser"]);
});

test("whether it can, and what to do if not", () => {
  expect([abilityOf(f("chrome")), abilityOf(f("chrome", { permission: "granted" })), abilityOf(f("chrome", { permission: "denied" })), abilityOf(f("chrome", { can: false }))]).toEqual(["yes", "yes", "blocked", "no"]);
  expect([abilityOf(f("iphone", { can: false })), abilityOf(f("mac", { can: false, touch: 5 })), abilityOf(f("home", { can: false, app: true })), abilityOf(f("home", { app: true }))]).toEqual(["home", "home", "old", "yes"]);
  expect(whereToAllow(f("android"), "HIC")).toBe("Allow them with the icon beside the address, at the top or bottom of Chrome.");
  expect(whereToAllow(f("android", { app: true }), "HIC")).toBe("Allow them in Android's settings, under Notifications, HIC.");
  expect(whereToAllow(f("home", { app: true }), "HIC")).toBe("Allow them in the iPhone's Settings, under Notifications, HIC.");
  expect(whereToAllow(f("mac"), "HIC")).toContain("Safari's settings");
});

const KEYS = { ours: "BP-_AQ", other: "BAAAAQ" };
const raw = (key: string) => Uint8Array.from(Buffer.from(key, "base64url")).buffer;

/** A browser's side of it. */
function browser(o: { has?: string; fails?: string } = {}) {
  const did: string[] = [];
  const sub = (key: string) => ({ key, options: { applicationServerKey: raw(key) }, unsubscribe: async () => (did.push(`end ${key}`), (now = null), true) });
  let now: ReturnType<typeof sub> | null = o.has ? sub(o.has) : null;
  const registration = {
    pushManager: {
      getSubscription: async () => now,
      subscribe: async (a: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) => {
        if (o.fails) throw new DOMException("no", o.fails);
        const key = Buffer.from(a.applicationServerKey).toString("base64url");
        did.push(`subscribe ${key} ${a.userVisibleOnly}`);
        return (now = sub(key));
      },
    },
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { register: async (u: string, r: { scope: string }) => void did.push(`register ${u} ${r.scope}`), ready: Promise.resolve(registration), getRegistration: async () => registration } } });
  return { did, now: () => now };
}
const was = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
afterEach(() => void Object.defineProperty(globalThis, "navigator", was));

test("subscribes, keeps what it has, and begins anew for another server", async () => {
  const fresh = browser();
  await subscribe(KEYS.ours);
  expect(fresh.did).toEqual(["register /sw.js /", `subscribe ${KEYS.ours} true`]);
  const same = browser({ has: KEYS.ours });
  await subscribe(KEYS.ours);
  expect(same.did).toEqual(["register /sw.js /"]);
  const other = browser({ has: KEYS.other });
  await subscribe(KEYS.ours);
  expect(other.did).toEqual(["register /sw.js /", `end ${KEYS.other}`, `subscribe ${KEYS.ours} true`]);
  await unsubscribe();
  expect([other.did.at(-1), other.now()]).toEqual([`end ${KEYS.ours}`, null]);
  expect(isFor({ options: { applicationServerKey: null, userVisibleOnly: true } }, KEYS.ours)).toBe(true);
});

test("says it in words when it can't", async () => {
  browser({ fails: "AbortError" });
  await expect(subscribe(KEYS.ours)).rejects.toThrow("can't reach its notification service");
  browser({ fails: "NotAllowedError" });
  await expect(subscribe(KEYS.ours)).rejects.toMatchObject({ name: "NotAllowedError" });
});
