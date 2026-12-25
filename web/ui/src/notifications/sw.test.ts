// The service worker itself (public/sw.js), with a pretend browser around it.

import { expect, test } from "bun:test";

const source = await Bun.file(new URL("../../public/sw.js", import.meta.url)).text();
type Json = Record<string, any>;
const ORIGIN = "https://hic.test";

function worker(o: { pages?: Array<{ at: string | null; frameType?: string }>; server?: (method: string, path: string, body: Json) => Response; has?: Json | null } = {}) {
  const did: Array<[string, any]> = [];
  const on: Record<string, (e: any) => void> = {};
  const subscription = (endpoint: string) => ({ toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: "p", auth: "a" } }), unsubscribe: async () => void did.push(["unsubscribe", endpoint]) });
  const pages = (o.pages ?? []).map((p, i) => ({
    frameType: p.frameType ?? "top-level",
    postMessage: (m: Json, ports?: MessagePort[]) => (m.hic === "where" ? p.at !== null && ports![0]!.postMessage(p.at) : did.push([`page ${i}`, m])),
    focus: async () => void did.push(["focus", i]),
  }));
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (name: string, f: (e: any) => void) => void (on[name] = f),
    skipWaiting: async () => {},
    clients: { matchAll: async () => pages, openWindow: async (u: string) => void did.push(["window", u]) },
    registration: {
      showNotification: async (title: string, options: Json) => void did.push([title, options]),
      pushManager: { getSubscription: async () => o.has ?? null, subscribe: async (a: Json) => (did.push(["subscribe", a.applicationServerKey]), subscription("https://push.test/new")) },
    },
  };
  const fetch = async (path: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    did.push([`${init.method ?? "GET"} ${path}`, body]);
    return o.server!(init.method ?? "GET", path, body);
  };
  new Function("self", "fetch", source)(self, fetch);
  const send = async (name: string, e: Json) => {
    let done: Promise<unknown> | undefined;
    on[name]!({ ...e, waitUntil: (p: Promise<unknown>) => void (done = p) });
    await done;
    return did;
  };
  return { on, send, subscription, push: (text: string | null) => send("push", { data: text === null ? null : { json: () => JSON.parse(text) } }), click: (path: unknown) => send("notificationclick", { notification: { close: () => void did.push(["close", 0]), data: { path } } }) };
}

test("answers no requests, and keeps and logs nothing", () => {
  expect(Object.keys(worker().on).sort()).toEqual(["install", "notificationclick", "push", "pushsubscriptionchange"]);
  expect(source).not.toMatch(/\b(caches|indexedDB|console|importScripts|localStorage)\b/);
});

test("shows what comes, and something for whatever comes", async () => {
  const [[title, options]] = (await worker().push(JSON.stringify({ v: 1, kind: "pi_question", title: "pi needs your answer", body: "", path: "/code/s1", tag: "q-s1" }))) as [[string, Json]];
  expect([title, options]).toEqual(["pi needs your answer", { body: "", icon: "/icons/icon-192.png", data: { path: "/code/s1" }, tag: "q-s1", renotify: true }]);
  for (const odd of [null, "not json", "null", "[]", '{"title":4,"body":{},"tag":1,"path":7}']) {
    expect(await worker().push(odd)).toEqual([["HIC", { body: "", icon: "/icons/icon-192.png", data: { path: "/" } }]]);
  }
});

test("a click goes to a page that's there, first to one that shows it already", async () => {
  expect(await worker({ pages: [{ at: "/" }, { at: "/code/s1" }] }).click("/code/s1")).toEqual([["close", 0], ["focus", 1]]);
  expect(await worker({ pages: [{ at: "/widget-frame", frameType: "nested" }, { at: "/c/x" }, { at: "/" }] }).click("/code/s1")).toEqual([["close", 0], ["page 1", { hic: "open", path: "/code/s1" }], ["focus", 1]]);
  // Nobody is there, or the page doesn't answer: signed out, asleep, or a shared file.
  expect(await worker().click("/code/s1")).toEqual([["close", 0], ["window", "/code/s1"]]);
  expect(await worker({ pages: [{ at: null }] }).click("/code/s1")).toEqual([["close", 0], ["window", "/code/s1"]]);
});

test("a click never leaves the site", async () => {
  for (const path of ["https://evil.test/x", "//evil.test", "/\\evil.test", "/x/..//evil.test", "javascript:alert(1)", "data:text/html,x", null, 5]) expect([path, (await worker().click(path)).at(-1)]).toEqual([path, ["window", "/"]]);
  expect((await worker().click(`${ORIGIN}/code/s1?a#b`)).at(-1)).toEqual(["window", "/code/s1?a#b"]);
});

test("a subscription that the browser changed goes to the server, if that still knows the device", async () => {
  const server = (devices: Json[], status = 200) => () => Response.json({ key: "KEY", devices }, { status });
  const here = [{ id: "d1", name: "Phone", here: false }, { id: "d2", name: "Chrome on Linux", here: true }];
  expect(await worker({ server: server(here) }).send("pushsubscriptionchange", {})).toEqual([
    ["GET /api/notifications", undefined], ["subscribe", "KEY"],
    ["POST /api/notifications/devices", { endpoint: "https://push.test/new", keys: { p256dh: "p", auth: "a" }, name: "Chrome on Linux" }],
  ]);
  const has = worker().subscription("https://push.test/given");
  expect((await worker({ server: server(here) }).send("pushsubscriptionchange", { newSubscription: has })).at(-1)![1].endpoint).toBe("https://push.test/given");
  // Turned off meanwhile, or signed out: it ends here too.
  for (const s of [server([]), server([], 401)]) {
    const w = worker({ server: s });
    expect(await w.send("pushsubscriptionchange", { newSubscription: w.subscription("https://push.test/given") })).toEqual([["GET /api/notifications", undefined], ["unsubscribe", "https://push.test/given"]]);
  }
});
