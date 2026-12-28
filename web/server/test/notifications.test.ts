// Notifications (INF-29): what goes out is encrypted as the RFCs say, only to the services of the browsers' makers, only to one's own
// devices, and only when somebody should know.

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakePi } from "../../dev/fake-pi.ts";
import { type App, createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { Outgoing } from "../src/notifications/outgoing.ts";
import { MESSAGES } from "../src/notifications/routes.ts";
import { Seen, SEEN_MS } from "../src/notifications/seen.ts";
import { MAX_DEVICES } from "../src/notifications/store.ts";
import { type Needs, Turns } from "../src/notifications/turns.ts";
import { areKeys, authorization, encrypt, endpointOf, newPushKey, signing } from "../src/notifications/web-push.ts";
import type { State } from "../src/remote/check.ts";
import { addUser } from "./helpers.ts";

type Json = Record<string, any>;
const raw = (s: string) => Buffer.from(s, "base64url");

/** A browser: its keys, and how it reads what comes (written from the RFCs, not with our code). */
class Browser {
  private readonly own = createECDH("prime256v1");
  readonly auth: Buffer;
  constructor(readonly endpoint: string, key?: string, auth?: string) {
    if (key) this.own.setPrivateKey(raw(key));
    else this.own.generateKeys();
    this.auth = auth ? raw(auth) : Buffer.from(crypto.getRandomValues(new Uint8Array(16)));
  }
  get keys() {
    return { p256dh: this.own.getPublicKey("base64url"), auth: this.auth.toString("base64url") };
  }
  read(body: Buffer): string {
    const [salt, size, length] = [body.subarray(0, 16), body.readUInt32BE(16), body[20]!];
    const [theirs, record] = [body.subarray(21, 21 + length), body.subarray(21 + length)];
    expect(record.length).toBeLessThanOrEqual(size);
    const derive = (secret: Uint8Array, salt: Uint8Array, info: Uint8Array, n: number) => Buffer.from(hkdfSync("sha256", secret, salt, info, n));
    const ikm = derive(this.own.computeSecret(theirs), this.auth, Buffer.concat([Buffer.from("WebPush: info\0"), this.own.getPublicKey(), theirs]), 32);
    const d = createDecipheriv("aes-128-gcm", derive(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16), derive(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    d.setAuthTag(record.subarray(-16));
    const text = Buffer.concat([d.update(record.subarray(0, -16)), d.final()]);
    expect(text.at(-1)).toBe(2); // the last record
    return text.subarray(0, -1).toString("utf8");
  }
}

/** What the token says, once its signature was found right. */
async function claims(header: string, key: string): Promise<{ head: Json; said: Json }> {
  const [, head, said, signature, k] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)!;
  expect(k).toBe(key);
  const pub = await crypto.subtle.importKey("raw", raw(key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, raw(signature!), Buffer.from(`${head}.${said}`))).toBe(true);
  return { head: JSON.parse(raw(head!).toString()), said: JSON.parse(raw(said!).toString()) };
}

describe("Web Push", () => {
  // RFC 8291, section 5 and appendix A.
  const EXAMPLE = {
    text: "When I grow up, I want to be a watermelon", auth: "BTBZMqHH6r4Tts7J_aSIgg", salt: "DGv6ra1nlYgDCS1FRnbzlw",
    theirs: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94", public: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", ours: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
    body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  };

  test("encrypts the example of RFC 8291 to the byte", () => {
    const own = createECDH("prime256v1");
    own.setPrivateKey(raw(EXAMPLE.ours));
    const body = encrypt(EXAMPLE.text, { p256dh: EXAMPLE.public, auth: EXAMPLE.auth }, own, raw(EXAMPLE.salt));
    expect(body.toString("base64url")).toBe(EXAMPLE.body); // (144 bytes; the "Content-Length: 145" beside it in the RFC is a slip)
    expect(new Browser("", EXAMPLE.theirs, EXAMPLE.auth).read(raw(EXAMPLE.body))).toBe(EXAMPLE.text);
  });

  test("only that browser reads it, and it's never the same twice", () => {
    const [a, b] = [new Browser(""), new Browser("")];
    const text = JSON.stringify({ body: "Grüße 👋".repeat(50) });
    const [one, two] = [encrypt(text, a.keys), encrypt(text, a.keys)];
    expect([a.read(one), a.read(two)]).toEqual([text, text]);
    expect(one.subarray(0, 90)).not.toEqual(two.subarray(0, 90));
    expect(() => b.read(one)).toThrow();
    one[100]! ^= 1;
    expect(() => a.read(one)).toThrow();
  });

  test("says who we are, to the origin it's sent to and for less than a day (RFC 8292)", async () => {
    const key = newPushKey();
    expect(areKeys(key.public, "A".repeat(22))).toBe(true); // a point, as browsers want it
    const now = 1_800_000_000_123;
    const say = (site: string | null) => claims(authorization("https://web.push.apple.com/QOm?x=1", { public: key.public, signs: signing(key) }, site, now), key.public);
    expect(await say("https://chat.example.org")).toEqual({ head: { typ: "JWT", alg: "ES256" }, said: { aud: "https://web.push.apple.com", exp: 1_800_000_000 + 12 * 3600, sub: "https://chat.example.org" } });
    expect((await say(null)).said).not.toHaveProperty("sub");
  });

  test("only the services of the browsers' makers are ever called", () => {
    for (const url of ["https://fcm.googleapis.com/fcm/send/abc:DEF", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/Q", "https://api.push.apple.com/3", "https://db5p.notify.windows.com/w/?token=a%2b", "https://a.b.notify.windows.com/"]) expect(endpointOf(url)).toBe(url);
    expect(endpointOf("https://FCM.googleapis.com:443/x")).toBe("https://fcm.googleapis.com/x");
    for (const url of [
      "http://fcm.googleapis.com/x", "https://fcm.googleapis.com:444/x", "https://me@fcm.googleapis.com/x", "https://:p@fcm.googleapis.com/x", "https://fcm.googleapis.com/x#y", "https://fcm.googleapis.com./x", "https://fcm.googleapis.com.example.org/x",
      "https://example.org/fcm.googleapis.com", "https://xfcm.googleapis.com/", "https://a.fcm.googleapis.com/", "https://googleapis.com/", "https://notify.windows.com/", "https://push.services.mozilla.com/", "https://evilpush.apple.com/", "https://push.apple.com/",
      "https://xnotify.windows.com/", "https://example.org\\.push.apple.com/", "https://example.org/?.push.apple.com", "https://127.0.0.1/", "https://[::1]/", "https://localhost/", "file:///etc/passwd", "//fcm.googleapis.com/x", "", "x", null, 5, {},
      `https://fcm.googleapis.com/${"x".repeat(2048)}`,
    ]) expect([url, endpointOf(url)]).toEqual([url, null]);
  });

  test("keys that are none are refused before anything is sent", () => {
    const { p256dh, auth } = new Browser("").keys;
    expect(areKeys(p256dh, auth)).toBe(true);
    const off = raw(p256dh);
    off[64]! ^= 1; // not on the curve
    for (const [k, a] of [[off.toString("base64url"), auth], [p256dh.slice(1), auth], ["A".repeat(87), auth], [`${p256dh}=`, auth], [p256dh, auth.slice(1)], [p256dh, `${auth}AA`], [p256dh, undefined], [5, auth]]) expect(areKeys(k, a)).toBe(false);
  });
});

describe("a few at a time", () => {
  let warn: ReturnType<typeof spyOn>;
  beforeEach(() => void (warn = spyOn(console, "warn").mockImplementation(() => {})));
  afterEach(() => warn.mockRestore());
  const to = () => ({ url: "https://fcm.googleapis.com/secret-address", headers: {}, body: Buffer.from("secret-body") });
  const answers = (status: number, headers = {}) => new Outgoing(async () => new Response(status === 204 ? null : "secret-answer", { status, headers })).send(to);

  test("what the services answer; an address in the answer is never followed", async () => {
    expect(await Promise.all([200, 201, 204, 404, 410, 400, 403, 413, 429, 500].map((s) => answers(s)))).toEqual(["ok", "ok", "ok", "gone", "gone", "failed", "failed", "failed", "failed", "failed"]);
    const asked: RequestInit[] = [];
    const o = new Outgoing(async (_url, init) => (asked.push(init), Response.redirect("http://127.0.0.1/", 307)));
    expect(await o.send(to)).toBe("failed");
    expect(asked.map((i) => i.redirect)).toEqual(["manual"]);
    expect(await new Outgoing(async () => { throw new TypeError("secret-error"); }).send(to)).toBe("failed");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
  });

  test("a real server that redirects isn't followed either", async () => {
    let followed = 0;
    const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => (new URL(r.url).pathname === "/there" ? (followed++, new Response("")) : Response.redirect("/there", 307)) });
    expect(await new Outgoing(fetch).send(() => ({ ...to(), url: `http://127.0.0.1:${s.port}/` }))).toBe("failed");
    expect(followed).toBe(0);
    s.stop(true);
  });

  test("8 at once, 200 wait, more are dropped; all end when the server stops", async () => {
    const open: Array<(r: Response) => void> = [];
    const o = new Outgoing((_url, init) => new Promise((ok, no) => (open.push(ok), init.signal!.addEventListener("abort", () => no(init.signal!.reason)))));
    const all = Array.from({ length: 220 }, () => o.send(to));
    expect(await Promise.all(all.slice(208))).toEqual(Array(12).fill("failed"));
    expect(open.length).toBe(8);
    open[0]!(new Response("", { status: 201 }));
    expect(await all[0]).toBe("ok");
    await Bun.sleep(0);
    expect(open.length).toBe(9);
    o.shutdown();
    expect(new Set(await Promise.all(all.slice(1)))).toEqual(new Set(["failed"]));
    expect(open.length).toBe(9);
  });
});

describe("when pi needs its person", () => {
  let now = 0;
  let said: string[] = [];
  let turns: Turns;
  beforeEach(() => {
    now = 1_000_000;
    said = [];
    turns = new Turns((n: Needs) => said.push(`${n.row} ${n.kind}`), () => now);
    is("idle");
  });
  const is = (state: State["state"], more: Partial<State> = {}, row = "one") => turns.heard("ada", row, { state, since: now, ...(state === "idle" ? { ended: "error" as const } : {}), ...more });
  /** So many seconds pass, one after the other. */
  const wait = (s: number) => { for (let i = 0; i < s; i++) { now += 1000; turns.tick(); } };

  test("a question, once it has waited for 10 s, and only once", () => {
    is("question");
    const since = now;
    wait(9);
    is("question", { since, running: 2 }); // the same one
    expect(said).toEqual([]);
    wait(1);
    expect(said).toEqual(["one pi_question"]);
    is("question", { since, running: 1 });
    wait(100);
    expect(said).toHaveLength(1);
    is("question"); // the next one, right after
    wait(10);
    expect(said).toHaveLength(2);
  });

  test("not one that was answered before; the next one has its own 10 s", () => {
    is("question");
    wait(9);
    is("working");
    wait(20);
    is("question");
    wait(6);
    is("question"); // another one came up
    wait(6);
    expect(said).toEqual([]);
    wait(4);
    expect(said).toEqual(["one pi_question"]);
  });

  test("failed, 5 s after a minute of work or more", () => {
    is("working");
    wait(59);
    is("idle");
    wait(60);
    expect(said).toEqual([]);
    is("working");
    wait(60);
    is("idle");
    wait(4);
    expect(said).toEqual([]);
    wait(1);
    expect(said).toEqual(["one pi_error"]);
    is("working");
    wait(60);
    is("idle", { ended: "error" });
    wait(60);
    expect(said).toEqual(["one pi_error", "one pi_error"]);
  });

  test("questions in between neither count as work nor begin it anew", () => {
    const since = now;
    is("working", { since });
    wait(30);
    is("question");
    wait(9);
    is("working", { since });
    wait(29);
    is("question");
    wait(9);
    is("idle");
    wait(10);
    expect(said).toEqual([]); // 59 s
    is("working");
    wait(30);
    is("question");
    wait(9);
    is("working");
    wait(30);
    is("idle");
    wait(10);
    expect(said).toEqual(["one pi_error"]);
  });

  test("not when it's done, which its agent says itself, when it was stopped, or when nothing had been said", () => {
    for (const ended of ["done", "stopped", undefined] as const) {
      is("working");
      wait(100);
      is("idle", { ended });
      wait(100);
    }
    is("working");
    wait(100);
    is("idle");
    is("idle", { ended: "stopped" }); // it says so a moment later
    wait(100);
    is("working");
    wait(10);
    is("idle");
    wait(100);
    expect(said).toEqual([]);
  });

  test("when it goes on within 5 s, only at the end of all of it", () => {
    is("working");
    wait(70);
    is("idle");
    wait(4);
    is("working");
    wait(5);
    expect(said).toEqual([]);
    is("idle");
    wait(5);
    expect(said).toEqual(["one pi_error"]);
    is("working"); // a short one after that
    wait(10);
    is("idle");
    wait(10);
    expect(said).toHaveLength(1);
  });

  test("a connection that broke off and came back changes nothing; what happened meanwhile counts", () => {
    is("question");
    const since = now;
    wait(12);
    is("question", { since }); // `hello` again
    wait(60);
    expect(said).toEqual(["one pi_question"]);
    is("working");
    wait(40);
    // (not here for 40 s)
    now += 40_000;
    is("idle");
    const end = now;
    wait(5);
    is("idle", { since: end });
    wait(60);
    expect(said).toEqual(["one pi_question", "one pi_error"]);
  });

  test("a session that this server hears of for the first time: what it worked until now counts, an old question or end is nothing new", () => {
    is("question", { since: now - 5000 }, "a");
    is("idle", { since: now - 5000 }, "b");
    is("working", { since: now - 50_000 }, "c"); // shared, or the server started anew, in the middle
    is("working", { since: now + 50_000 }, "d"); // a clock that is wrong
    wait(20);
    is("idle", {}, "c");
    is("idle", {}, "d");
    wait(20);
    expect(said).toEqual(["c pi_error"]);
  });

  test("none within a minute after the session's own message; another session's are as always", () => {
    is("working");
    is("idle", {}, "two");
    is("working", {}, "two");
    wait(100);
    turns.told("one");
    is("idle");
    is("idle", {}, "two");
    wait(5);
    expect(said).toEqual(["two pi_error"]);
    is("question");
    wait(20);
    expect(said).toHaveLength(1);
    wait(35);
    is("question");
    wait(9);
    expect(said).toHaveLength(1);
    wait(1); // a minute and more after it
    expect(said).toEqual(["two pi_error", "one pi_question"]);
    turns.told("nobody");
  });

  test("not once it isn't shared any more", () => {
    is("working");
    wait(100);
    is("idle");
    turns.over("one");
    wait(10);
    expect(said).toEqual([]);
  });
});

test("what is seen is forgotten after 75 s, and each page has its own", () => {
  let now = 0;
  const seen = new Seen(() => now);
  seen.says("ada", "1", "/code/a");
  seen.says("ada", "2", "/code/b");
  expect([seen.sees("ada", "/code/a"), seen.sees("ada", "/code/b"), seen.sees("bo", "/code/a"), seen.sees("ada", "/code/c")]).toEqual([true, true, false, false]);
  seen.says("ada", "2", "/");
  seen.says("ada", "3", null);
  expect([seen.sees("ada", "/code/a"), seen.sees("ada", "/code/b")]).toEqual([true, false]);
  seen.says("ada", "1", null);
  expect(seen.sees("ada", "/code/a")).toBe(false);
  seen.says("ada", "1", "/code/a");
  now = SEEN_MS - 1;
  expect(seen.sees("ada", "/code/a")).toBe(true);
  now = SEEN_MS;
  expect(seen.sees("ada", "/code/a")).toBe(false);
  for (let i = 0; i < 100; i++) seen.says("ada", `${i}`, `/${i}`);
  expect([seen.sees("ada", "/79"), seen.sees("ada", "/80")]).toEqual([false, true]);
});

// ---- the whole server ----

const root = mkdtempSync(join(tmpdir(), "web-notifications-"));
const open = new Set<Site>();
const pis = new Set<FakePi>();
afterEach(async () => {
  for (const p of pis) p.leave();
  pis.clear();
  for (const s of [...open]) await s.stop();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const until = async (what: () => unknown, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};

interface Pushed { url: string; headers: Headers; body: Buffer }

class Site {
  static n = 0;
  readonly app: App;
  private readonly server: ReturnType<typeof Bun.serve>;
  readonly base: string;
  /** ms that passed, for all clocks. */
  later = 0;
  readonly pushed: Pushed[] = [];
  /** What the services answer, by the address. */
  status = (_url: string): number => 201;
  constructor(readonly dir = join(root, `s${Site.n++}`), config: object = {}) {
    this.app = createApp(parseConfig({ data_dir: dir, ui_dir: dir, web_tools: "off", ...config }, () => ""), {
      now: () => Date.now() + this.later, clock: () => performance.now() + this.later, remoteTimes: { leaveMs: 50 }, nodeTimes: { checkMs: 20, passingMs: 20, downMs: [20] },
      push: async (url, init) => {
        this.pushed.push({ url, headers: new Headers(init.headers), body: init.body as unknown as Buffer });
        return new Response("", { status: this.status(url) });
      },
    });
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (q, s) => this.app.fetch(q, s), websocket: this.app.websocket });
    this.base = `http://127.0.0.1:${this.server.port}`;
    open.add(this);
  }
  async stop() {
    if (!open.delete(this)) return;
    this.server.stop(true);
    await this.app.shutdown();
  }
  /** Time passes, and what is due goes out. */
  async pass(s: number) {
    this.later += s * 1000;
    this.app.notifications.tick();
    await Bun.sleep(5);
  }
  person(name: string, role: "user" | "admin" = "user") {
    const user = addUser(this.app.store, name, role);
    const { row, key } = this.app.outside["d"].keys.create(user.id, "Laptop");
    /** One more browser where they sign in. */
    const login = () => {
      let cookie = `chat-session=${this.app.accounts.startSession(user.id)}`;
      const ask = async (method: string, path = "", body?: unknown) => {
        const r = await fetch(`${this.base}${path.startsWith("/api") ? path : `/api/notifications${path}`}`, { method, headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
        cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
        return { status: r.status, body: (await r.json()) as Json };
      };
      return { ask, turnOn: (b: Browser, name = "Phone") => ask("POST", "/devices", { endpoint: b.endpoint, keys: b.keys, name }) };
    };
    const v1 = async (method: string, body?: unknown, given = key) => {
      const r = await fetch(`${this.base}/v1/notifications`, { method, headers: { authorization: `Bearer ${given}` }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as Json };
    };
    const pi = async (session = "one", o: Partial<FakePi["o"]> = {}) => {
      const p = new FakePi({ url: this.base, key, pace: 0, session: { id: session, name: "Fix the door", folder: "~/work/house" }, ...o });
      pis.add(p);
      await p.connect();
      const is = async (state: string, more: Json = {}) => {
        p.say({ t: "state", state, since: Date.now() + Math.random(), ...(state === "idle" ? { ended: "error" } : {}), ...more });
        await until(() => this.app.remote.list(user.id).rows.find((r) => r.id === p.welcome!.row)?.state === state);
        await Bun.sleep(5);
      };
      return { p, is, row: p.welcome!.row as string, leave: () => p.leave() };
    };
    return { id: user.id, key, keyId: row.id, login, v1, pi };
  }
  /** What this browser was sent, read by it. */
  got = (b: Browser): Json[] => this.pushed.filter((p) => p.url === b.endpoint).map((p) => JSON.parse(b.read(p.body)));
  count = (table: string) => this.app.store.db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()!.n;
}
let nth = 0;
const browser = () => new Browser(`https://fcm.googleapis.com/fcm/send/b${nth++}`);

describe("devices and settings", () => {
  test("at first: everything on, no device", async () => {
    const s = new Site();
    const { body } = await s.person("Ada").login().ask("GET");
    expect(body).toEqual({ key: expect.stringMatching(/^B[\w-]{86}$/), kinds: { chat_done: true, pi_question: true, pi_error: true, pi_message: true }, names: true, devices: [] });
  });

  test("a device is this login's; the switches change one at a time", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const [phone, laptop] = [ada.login(), ada.login()];
    const b = browser();
    const on = await phone.turnOn(b, " My\nphone\u202e ");
    expect(on.body.devices).toEqual([{ id: expect.stringMatching(/^\w{16}$/), name: "My phone", added: expect.any(Number), last_ok: null, here: true }]);
    expect((await laptop.ask("GET")).body.devices).toEqual([{ ...on.body.devices[0], here: false }]);
    expect((await laptop.ask("PATCH", "", { kinds: { pi_error: false } })).body).toMatchObject({ kinds: { pi_question: true, pi_error: false, pi_message: true }, names: true, devices: [{}] });
    expect((await laptop.ask("PATCH", "", { names: false })).body).toMatchObject({ kinds: { pi_error: false }, names: false });
    for (const wrong of [{ kinds: { other: true } }, { kinds: { pi_error: 1 } }, { kinds: [] }, { names: "yes" }, { kinds: { constructor: true } }]) expect((await laptop.ask("PATCH", "", wrong)).status).toBe(400);
    expect((await phone.ask("GET")).body).toMatchObject({ kinds: { pi_question: true, pi_error: false, pi_message: true }, names: false });
  });

  test("the test button, and what the service said", async () => {
    const s = new Site();
    const ada = s.person("Ada").login();
    const b = browser();
    const { id } = (await ada.turnOn(b)).body.devices[0];
    expect(await ada.ask("POST", `/devices/${id}/test`, {})).toEqual({ status: 200, body: { sent: true } });
    expect(s.got(b)).toEqual([{ v: 1, kind: "test", title: "Notifications work", body: expect.any(String), path: "/", tag: "test" }]);
    const { body } = await ada.ask("GET");
    expect(body.devices[0].last_ok).toBeGreaterThan(0);
    const { headers } = s.pushed[0]!;
    expect([headers.get("content-encoding"), headers.get("urgency"), headers.get("ttl")]).toEqual(["aes128gcm", "normal", "300"]);
    expect((await claims(headers.get("authorization")!, body.key)).said.aud).toBe("https://fcm.googleapis.com");
    s.status = () => 500;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    expect(await ada.ask("POST", `/devices/${id}/test`, {})).toEqual({ status: 409, body: { error: { message: "The notification couldn't be sent. Try again in a moment." } } });
    warn.mockRestore();
    s.status = () => 410;
    expect((await ada.ask("POST", `/devices/${id}/test`, {})).body.error.message).toContain("Turn them on there again");
    expect((await ada.ask("GET")).body.devices).toEqual([]);
    for (let i = 0; i < 3; i++) await ada.ask("POST", `/devices/${(await ada.turnOn(b)).body.devices[0].id}/test`, {});
    expect((await ada.ask("POST", `/devices/${(await ada.turnOn(b)).body.devices[0].id}/test`, {})).status).toBe(429);
  });

  test("the same browser again is the same device, a new address takes the old one's place, and a browser belongs to who is signed in there", async () => {
    const s = new Site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const [a, b] = [ada.login(), bo.login()];
    const [one, two] = [browser(), browser()];
    const first = (await a.turnOn(one)).body.devices;
    expect((await a.turnOn(one)).body.devices).toEqual(first);
    const second = (await a.turnOn(two)).body.devices;
    expect(second).toHaveLength(1);
    expect(second[0].id).not.toBe(first[0].id);
    expect((await b.turnOn(two)).body.devices).toHaveLength(1);
    expect((await a.ask("GET")).body.devices).toEqual([]);
    // Nobody's device can be used by another person.
    const { id } = (await b.ask("GET")).body.devices[0];
    for (const [method, path] of [["DELETE", `/devices/${id}`], ["POST", `/devices/${id}/test`]] as const) expect((await a.ask(method, path, method === "POST" ? {} : undefined)).status).toBe(404);
    expect(s.pushed).toEqual([]);
    expect((await b.ask("DELETE", `/devices/${id}`)).body.devices).toEqual([]);
  });

  test("only real ones, and at most 20", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const me = ada.login();
    const { endpoint, keys } = browser();
    for (const wrong of [{}, { endpoint }, { endpoint, keys: {} }, { endpoint: "https://127.0.0.1/", keys }, { endpoint: "https://example.org/", keys }, { endpoint, keys: { ...keys, auth: "short" } }]) expect((await me.ask("POST", "/devices", wrong)).status).toBe(400);
    expect(s.count("push_devices")).toBe(0);
    for (let i = 0; i < MAX_DEVICES; i++) expect((await ada.login().turnOn(browser())).status).toBe(200);
    expect((await me.turnOn(browser())).body.error.message).toContain("20 devices");
    expect((await s.person("Bo").login().turnOn(browser())).status).toBe(200);
    expect(s.count("push_devices")).toBe(MAX_DEVICES + 1);
  });

  test("a device goes with its login: signed out, everywhere, run out, disabled, deleted", async () => {
    const s = new Site();
    const { accounts } = s.app;
    const ada = s.person("Ada");
    addUser(s.app.store, "Admin", "admin");
    const [one, two, three] = [ada.login(), ada.login(), ada.login()];
    for (const l of [one, two, three]) await l.turnOn(browser());
    await one.ask("POST", "/api/sign-out", {});
    expect((await two.ask("GET")).body.devices.map((d: Json) => d.here)).toEqual([true, false]);
    await two.ask("POST", "/api/account/sign-out-everywhere", {});
    expect(s.count("push_devices")).toBe(0);
    await ada.login().turnOn(browser());
    s.later = 31 * 86_400_000;
    // At once, also before it's swept away.
    expect(await ada.v1("POST", { message: "x" })).toEqual({ status: 200, body: { sent: false, why: "no_device" } });
    s.app.sweep();
    expect(s.count("push_devices")).toBe(0);
    await ada.login().turnOn(browser());
    accounts.setDisabled(ada.id, true);
    expect(s.count("push_devices")).toBe(0);
    accounts.setDisabled(ada.id, false);
    const last = ada.login();
    await last.turnOn(browser());
    await last.ask("PATCH", "", { names: true });
    accounts.remove(ada.id);
    expect([s.count("push_devices"), s.count("notification_settings")]).toEqual([0, 0]);
    expect(s.pushed).toEqual([]);
  });

  test("a new password ends all logins; the device where it was changed goes on", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    s.app.store.db.query("INSERT INTO sign_in_methods (user_id, kind, secret, created_at) VALUES (?, 'password', ?, 1)").run(ada.id, await Bun.password.hash("the old password"));
    const [here, there] = [ada.login(), ada.login()];
    const before = (await here.turnOn(browser(), "Here")).body.devices[0];
    await there.turnOn(browser(), "There");
    expect((await here.ask("POST", "/api/account/password", { current: "the old password", password: "quite another password" })).status).toBe(200);
    expect((await here.ask("GET")).body.devices).toEqual([before]);
    expect((await there.ask("GET")).status).toBe(401);
  });

  test("the server's key stays over a restart, encrypted; with another server key there's a new one, and the devices go", async () => {
    const s = new Site();
    const { key } = (await s.person("Ada").login().ask("GET")).body;
    const ada = s.person("Bo").login();
    await ada.turnOn(browser());
    const row = s.app.store.db.query<{ public: string; private: string }, []>("SELECT public, private FROM push_key").get()!;
    expect(row).toEqual({ public: key, private: expect.stringMatching(/^v1\./) });
    await s.stop();
    const again = new Site(s.dir);
    expect([again.app.notifications.publicKey, again.count("push_devices")]).toEqual([key, 1]);
    const file = parseConfig({ data_dir: s.dir, ui_dir: s.dir }, () => "").serverKeyFile;
    await again.stop();
    writeFileSync(file, `${"A".repeat(43)}\n`);
    const other = new Site(s.dir);
    expect(other.app.notifications.publicKey).not.toBe(key);
    expect(other.count("push_devices")).toBe(0);
  });
});

describe("from chats", () => {
  const START = { incognito: false };
  async function setUp(o = START) {
    const s = new Site(), ada = s.person("Ada"), b = browser(), me = ada.login();
    await me.turnOn(b);
    const chat = s.app.store.createChat(ada.id, o.incognito, 600);
    s.app.store.setTitle(chat.id, "Trip to the lake");
    return { s, ada, b, me, id: chat.id };
  }
  const READY = { v: 1, kind: "chat_done", title: "Trip to the lake", body: "Your answer is ready" };

  test("an answer that took a while is ready, and which chat it is", async () => {
    const { s, ada, b, me, id } = await setUp();
    s.app.notifications.answered(ada.id, id, false, 14_000);
    await s.pass(10);
    expect(s.pushed).toEqual([]);
    s.app.notifications.answered(ada.id, id, false, 15_000);
    await s.pass(2);
    expect(s.pushed).toEqual([]);
    await s.pass(1);
    expect(s.got(b)).toEqual([{ ...READY, path: `/c/${id}`, tag: `chat_done:${id}` }]);
    await s.pass(60);
    expect(s.pushed).toHaveLength(1);
    s.app.notifications.answered(ada.id, id, true, 15_000);
    await s.pass(3);
    expect(s.got(b).at(-1)).toMatchObject({ title: "Trip to the lake", body: "The answer stopped with an error" });
    await me.ask("PATCH", "", { names: false });
    s.app.notifications.answered(ada.id, id, false, 15_000);
    await s.pass(3);
    expect(s.got(b).at(-1)).toMatchObject({ title: "Your answer is ready", body: "" });
  });

  test("none when they look at that chat, turned it off, or the chat is gone", async () => {
    const { s, ada, b, me, id } = await setUp();
    const ends = async () => { s.app.notifications.answered(ada.id, id, false, 60_000); await s.pass(3); return s.got(b).length; };
    await me.ask("POST", "/seen", { page: "p", path: `/c/${id}`, visible: true });
    expect(await ends()).toBe(0);
    await me.ask("POST", "/seen", { page: "p", path: "/c/another", visible: true });
    expect(await ends()).toBe(1);
    await me.ask("PATCH", "", { kinds: { chat_done: false } });
    expect(await ends()).toBe(1);
    await me.ask("PATCH", "", { kinds: { chat_done: true } });
    s.app.store.db.query("DELETE FROM chats WHERE id = ?").run(id);
    expect(await ends()).toBe(1);
  });

  test("an incognito chat isn't named", async () => {
    const { s, ada, b, id } = await setUp({ incognito: true });
    s.app.notifications.answered(ada.id, id, false, 60_000);
    await s.pass(3);
    expect(s.got(b)).toMatchObject([{ title: "Your answer is ready", body: "" }]);
  });

  test("from the answers themselves: ended by itself, not stopped, and not when the next one is being written", async () => {
    const { s, b, id } = await setUp();
    const answer = async (status: "done" | "stopped" | "error", ms = 60_000) => {
      let end!: () => void;
      const over = new Promise<void>((r) => (end = r)), run = s.app.runs.start(id, "m1", null, async () => { await over; return { status, ...(status === "error" ? { error: "x" } : {}) }; });
      (run as { startedAt: number }).startedAt -= ms;
      return async () => { end(); await until(() => !s.app.runs.isBusy(id)); };
    };
    await (await answer("stopped"))();
    await s.pass(5);
    await (await answer("done", 1000))();
    await s.pass(5);
    expect(s.pushed).toEqual([]);
    await (await answer("done"))();
    const next = await answer("error");
    await s.pass(5);
    expect(s.pushed).toEqual([]);
    await next();
    await s.pass(5);
    expect(s.got(b).map((n) => n.body)).toEqual(["The answer stopped with an error"]);
  });
});

describe("from shared sessions", () => {
  test("a question and an end, without names and with them", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const [b, other] = [browser(), browser()];
    const me = ada.login();
    await me.turnOn(b);
    await me.ask("PATCH", "", { names: false });
    await s.person("Bo").login().turnOn(other);
    const { is, row, p } = await ada.pi();
    await is("working");
    await is("question");
    await s.pass(9);
    expect(s.pushed).toEqual([]);
    await s.pass(1);
    expect(s.got(b)).toEqual([{ v: 1, kind: "pi_question", title: "pi needs your answer", body: "", path: `/code/${row}`, tag: `pi_question:${row}` }]);
    expect([s.pushed[0]!.headers.get("urgency"), s.pushed[0]!.headers.get("ttl")]).toEqual(["high", "14400"]);
    await me.ask("PATCH", "", { names: true });
    await is("working");
    s.later += 60_000;
    await is("idle");
    await s.pass(5);
    expect(s.got(b).at(-1)).toEqual({ v: 1, kind: "pi_error", title: "Fix the door", body: "pi stopped with an error", path: `/code/${row}`, tag: `pi_error:${row}` });
    expect([s.pushed[1]!.headers.get("urgency"), s.pushed[1]!.headers.get("ttl")]).toEqual(["normal", "86400"]);
    p.know({ name: "" });
    await is("working");
    s.later += 60_000;
    await is("idle", { ended: "error" });
    await s.pass(5);
    expect(s.got(b).at(-1)).toMatchObject({ title: "house", body: "pi stopped with an error" });
    expect(s.got(other)).toEqual([]);
    expect(s.pushed).toHaveLength(3);
  });

  test("each kind has its switch", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const b = browser();
    const me = ada.login();
    await me.turnOn(b);
    await me.ask("PATCH", "", { kinds: { pi_question: false } });
    const { is } = await ada.pi();
    await is("question");
    await s.pass(20);
    await is("working");
    s.later += 60_000;
    await is("idle");
    await s.pass(5);
    expect(s.got(b).map((n) => n.kind)).toEqual(["pi_error"]);
    await me.ask("PATCH", "", { kinds: { pi_question: true, pi_error: false } });
    await is("working");
    s.later += 60_000;
    await is("idle");
    await s.pass(5);
    await is("question");
    await s.pass(10);
    expect(s.got(b).map((n) => n.kind)).toEqual(["pi_error", "pi_question"]);
  });

  test("none while a page shows the session, but when it shows another", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const b = browser();
    const [me, laptop] = [ada.login(), ada.login()];
    await me.turnOn(b);
    const { is, row } = await ada.pi();
    const see = (path: string, visible = true, page = "V1StGXR8_Z5jdHi6B-myT") => laptop.ask("POST", "/seen", { path, visible, page });
    expect((await see(`/code/${row}`)).body).toEqual({ ok: true });
    await see("/", true, "tab2"); // another window beside it
    await is("question");
    await s.pass(10);
    expect(s.pushed).toEqual([]);
    await s.pass(60);
    expect(s.pushed).toEqual([]); // not later either
    await is("working");
    await see(`/code/${row}`, false);
    await is("question");
    await s.pass(10);
    expect(s.pushed).toHaveLength(1);
    await is("working");
    await s.person("Bo").login().ask("POST", "/seen", { path: `/code/${row}`, visible: true }); // someone else says so
    await is("question");
    await s.pass(10);
    expect(s.pushed).toHaveLength(2);
    for (const wrong of [{}, { path: "x", visible: true }, { path: "/x", visible: 1 }, { path: "/x", visible: true, page: "a b" }, { path: "/x", visible: true, page: 5 }]) expect((await me.ask("POST", "/seen", wrong)).status).toBe(400);
  });

  test("after a reconnect the same question isn't sent again, and nothing of a session that isn't shared any more", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const b = browser();
    await ada.login().turnOn(b);
    const { is, p } = await ada.pi();
    await is("question", { since: 5000 });
    await s.pass(10);
    expect(s.got(b)).toHaveLength(1);
    p.state = { state: "question", since: 5000 };
    p.leave(); // (`leave` breaks off without a goodbye)
    await until(() => !s.app.remote.list(ada.id).rows[0]!.live);
    await p.connect();
    await s.pass(20);
    expect(s.got(b)).toHaveLength(1);
    await is("question", { since: 6000 });
    p.say({ t: "bye", why: "off" });
    await until(() => !s.app.remote.list(ada.id).rows[0]!.live);
    await s.pass(20);
    expect(s.got(b)).toHaveLength(1);
  });

  test("a service that hangs or fails doesn't hold up the session", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    await ada.login().turnOn(browser());
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    s.status = () => { throw new Error("secret"); };
    const { is } = await ada.pi();
    await is("question");
    await s.pass(10);
    expect(s.pushed).toHaveLength(1);
    await is("working");
    expect(JSON.stringify(warn.mock.calls)).toBe('[["notifications: fcm.googleapis.com couldn\'t be sent: Error"]]');
    warn.mockRestore();
  });
});

describe("nodes, for admins", () => {
  const LOW = { last_trip: { time: "2027-01-15T04:00:00Z", reason: "low RAM: 1.46 GiB available", low_ram: true, restarts: true } };
  /** A node that says what it's told to. */
  function fakeNode() {
    const n = { load: { state: "ready" } as Json, up: true };
    const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => {
      const path = new URL(r.url).pathname;
      if (!n.up) return new Response("", { status: 502 });
      if (path === "/v1/models") return Response.json({ data: [{ id: "m", max_context: 8192, status: n.load.state === "ready" ? "ready" : "unavailable" }] });
      if (path === "/v1/node/load") return Response.json({ object: "node.load", slots: 1, ...n.load });
      if (path === "/v1/admin/engine/stop") n.load = { state: "stopped" };
      return Response.json(path === "/v1/node/info" ? { object: "node.info", name: "gpu-node" } : {});
    } });
    return Object.assign(n, { address: `http://127.0.0.1:${s.port}`, stop: () => s.stop(true) });
  }
  async function setUp() {
    const s = new Site(), node = fakeNode(), boss = s.person("Ada", "admin"), other = s.person("Bob"), [b, c] = [browser(), browser()], me = boss.login();
    await me.turnOn(b);
    await other.login().turnOn(c);
    const n = s.app.nodes.add({ name: "Attic", address: node.address, web: false, keys: { inference: "inference-key-0123456789", admin: "admin-key-0123456789" } });
    await until(() => n.usable);
    await s.pass(1);
    /** It says something else, and that has been heard. */
    const is = async (load: Json, heard: () => boolean) => { node.load = load; await until(heard); await s.pass(1); };
    return { s, node, n, boss, me, b, other, c, is };
  }

  test("offline and back, with one tag; only for admins, and as they want it", async () => {
    const { s, node, n, me, b, c, is } = await setUp();
    await is({ state: "tripped", ...LOW }, () => n.engine === "tripped");
    await s.pass(58);
    expect(s.pushed).toEqual([]);
    await s.pass(5);
    const OF = { v: 1, kind: "node_down", path: "/settings/nodes", tag: "node_down" };
    expect(s.got(b)).toEqual([{ ...OF, title: "Attic is offline", body: "Its model can't answer. Low memory: it starts again by itself." }]);
    expect(s.pushed[0]!.headers.get("urgency")).toBe("high");
    await s.pass(35 * 60);
    await is({ state: "ready", last_trip: { ...LOW.last_trip, restarts: false } }, () => n.usable);
    await s.pass(1);
    expect(s.got(b).slice(1)).toEqual([{ ...OF, title: "Attic is back", body: "It was away for 36 min." }]);

    await me.ask("PATCH", "", { names: false });
    node.up = false;
    await until(() => n.problem);
    await s.pass(1);
    await s.pass(61);
    expect(s.got(b).at(-1)).toMatchObject({ title: "A node is offline", body: "Its model can't answer. It refuses access." });
    await me.ask("PATCH", "", { kinds: { node_down: false } });
    node.up = true;
    await until(() => n.usable);
    await s.pass(1);
    expect(s.got(b)).toHaveLength(3);
    expect(s.got(c)).toEqual([]);
    node.stop();
  });

  test("none when an admin stopped or paused it", async () => {
    const { s, node, n, me } = await setUp();
    await me.ask("PATCH", `/api/admin/nodes/${n.id}`, { paused: true });
    node.up = false;
    await until(() => n.problem);
    await s.pass(300);
    await s.pass(300);
    node.up = true;
    await me.ask("PATCH", `/api/admin/nodes/${n.id}`, { paused: false });
    await until(() => n.usable);
    expect((await me.ask("POST", `/api/admin/nodes/${n.id}/engine`, { action: "stop" })).status).toBe(202);
    await until(() => n.engine === "stopped");
    await s.pass(1);
    node.stop(); // and then the machine is turned off
    await until(() => n.problem);
    await s.pass(1);
    await s.pass(300);
    expect(s.pushed).toEqual([]);
  });

  test("nobody else can have it, or learns of it", async () => {
    const { node, me, boss, other } = await setUp();
    const his = other.login();
    expect((await his.ask("GET")).body.kinds).toEqual({ chat_done: true, pi_question: true, pi_error: true, pi_message: true });
    expect((await his.ask("PATCH", "", { kinds: { node_down: true } })).status).toBe(400);
    expect((await me.ask("GET")).body.kinds.node_down).toBe(true);
    expect((await me.ask("PATCH", "", { kinds: { node_down: false } })).body.kinds.node_down).toBe(false);
    expect((await me.ask("PATCH", "", { kinds: { pi_error: false } })).body.kinds).toMatchObject({ node_down: false, pi_error: false });
    expect((await boss.v1("GET")).body.kinds).not.toHaveProperty("node_down"); // programs neither
    node.stop();
  });
});

describe("from pi's agent, with a key", () => {
  const session = { id: "one", device: "fake-pi-device" };

  test("the settings as they are now", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const kinds = { chat_done: true, pi_question: true, pi_error: true, pi_message: true };
    expect(await ada.v1("GET")).toEqual({ status: 200, body: { devices: 0, kinds, names: true, can_send: false, why: "no_device" } });
    const me = ada.login();
    await me.turnOn(browser());
    expect((await ada.v1("GET")).body).toEqual({ devices: 1, kinds, names: true, can_send: true, why: null });
    await me.ask("PATCH", "", { kinds: { pi_message: false }, names: false });
    expect((await ada.v1("GET")).body).toEqual({ devices: 1, kinds: { ...kinds, pi_message: false }, names: false, can_send: false, why: "off" });
    expect((await ada.v1("POST", { message: "x" })).body).toEqual({ sent: false, why: "off" });
    expect((await ada.v1("GET", undefined, "sk-inf-wrong")).status).toBe(401);
    expect(s.pushed).toEqual([]);
  });

  test("a message goes to all of one's devices, from any session", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const [b, c, other] = [browser(), browser(), browser()];
    const me = ada.login();
    await me.turnOn(b);
    await ada.login().turnOn(c);
    await s.person("Bo").login().turnOn(other);
    expect((await ada.v1("POST", { message: " The tests\nfail: 2 in \u202elogin " })).body).toEqual({ sent: true, devices: 2 });
    const plain = s.got(b)[0]!;
    expect(plain).toEqual({ v: 1, kind: "pi_message", title: "pi", body: "The tests fail: 2 in login", path: "/code", tag: expect.stringMatching(/^pi_message:\w+$/) });
    expect(s.got(c)).toEqual([plain]);
    expect(s.got(other)).toEqual([]);
    // One that isn't shared has its own tag, which doesn't say what it is.
    await ada.v1("POST", { message: "x", session: { id: "elsewhere", device: "pc" } });
    expect(s.got(b)[1]).toMatchObject({ title: "pi", path: "/code", tag: expect.stringMatching(/^pi_message:[0-9a-f]{16}$/) });
    const { row, leave } = await ada.pi();
    await me.ask("PATCH", "", { names: false });
    await ada.v1("POST", { message: "x", session });
    expect(s.got(b)[2]).toMatchObject({ title: "pi", path: `/code/${row}`, tag: `pi_message:${row}` });
    await me.ask("PATCH", "", { names: true });
    await ada.v1("POST", { message: "x", session });
    expect(s.got(b)[3]).toMatchObject({ title: "Fix the door", body: "x" });
    leave();
    await until(() => !s.app.remote.list(ada.id).rows[0]!.live);
    await ada.v1("POST", { message: "x", session });
    expect(s.got(b)[4]).toMatchObject({ title: "Fix the door", path: "/code" });
    // One device that's gone, one that is there.
    s.status = (url) => (url === b.endpoint ? 410 : 201);
    expect((await ada.v1("POST", { message: "x" })).body).toEqual({ sent: true, devices: 1 });
    expect((await me.ask("GET")).body.devices).toHaveLength(1);
    s.status = () => 404;
    expect((await ada.v1("POST", { message: "x" })).body).toEqual({ sent: false, why: "failed" });
  });

  test("what isn't a message", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    await ada.login().turnOn(browser());
    for (const wrong of [{}, { message: "" }, { message: " \n " }, { message: 5 }, { message: "x".repeat(201) }, { message: "x", session: {} }, { message: "x", session: { id: "one" } }, { message: "x", session: "one" }, []]) expect((await ada.v1("POST", wrong)).status).toBe(400);
    expect((await ada.v1("POST", { message: "x".repeat(20_000) })).status).toBe(413);
    expect(s.pushed).toEqual([]);
    // The largest there is still fits into what services take (4 KB) and into the 2 KB we promise.
    const { p } = await ada.pi("one", { session: { id: "one", name: "👩".repeat(100), folder: "~" } });
    expect(p.welcome).not.toBeNull();
    await ada.login().ask("PATCH", "", { names: true });
    expect((await ada.v1("POST", { message: "👩".repeat(200), session })).body.sent).toBe(true);
    expect(s.pushed[0]!.body.length).toBeLessThan(2048);
  });

  test("not when the person looks at that session right now", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const me = ada.login();
    await me.turnOn(browser());
    const { row } = await ada.pi();
    await me.ask("POST", "/seen", { path: `/code/${row}`, visible: true });
    expect((await ada.v1("POST", { message: "x", session })).body).toEqual({ sent: false, why: "open" });
    expect((await ada.v1("POST", { message: "x", session, anyway: true })).body).toEqual({ sent: true, devices: 1 });
    expect((await ada.v1("POST", { message: "x", session: { ...session, id: "two" } })).body.sent).toBe(true);
    await s.pass(75);
    expect((await ada.v1("POST", { message: "x", session })).body.sent).toBe(true);
  });

  test("the automatic one right after isn't sent as well, but only of that session, and only if the message went out", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const bo = s.person("Bo");
    const b = browser();
    const me = ada.login();
    await me.turnOn(b);
    await bo.login().turnOn(browser());
    const [one, two] = [await ada.pi(), await ada.pi("two")];
    const kinds = () => s.got(b).map((n) => n.tag.replace(one.row, "one").replace(two.row, "two"));
    for (const x of [one, two]) await x.is("working");
    s.later += 60_000;
    expect((await ada.v1("POST", { message: "Done", session })).body.sent).toBe(true);
    for (const x of [one, two]) await x.is("idle");
    await s.pass(5);
    expect(kinds()).toEqual(["pi_message:one", "pi_error:two"]);
    await one.is("question");
    await s.pass(10);
    expect(kinds()).toHaveLength(2);
    await s.pass(60);
    // Someone else's key can't silence it, nor a message that wasn't sent.
    expect((await bo.v1("POST", { message: "x", session })).body.sent).toBe(true);
    s.status = () => 500;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    expect((await ada.v1("POST", { message: "x", session })).body).toEqual({ sent: false, why: "failed" });
    warn.mockRestore();
    s.status = () => 201;
    await me.ask("PATCH", "", { kinds: { pi_message: false } });
    expect((await ada.v1("POST", { message: "x", session })).body.why).toBe("off");
    await one.is("working");
    await one.is("question");
    await s.pass(10);
    expect(kinds().at(-1)).toBe("pi_question:one");
  });

  test("10 in 10 minutes and 60 a day, for each person", async () => {
    const s = new Site();
    const ada = s.person("Ada");
    const me = ada.login();
    await me.turnOn(browser());
    const send = async () => (await ada.v1("POST", { message: "x" })).body;
    const all = await Promise.all(Array.from({ length: MESSAGES.few + 2 }, send));
    expect(all.filter((r) => r.sent)).toHaveLength(MESSAGES.few);
    expect(all.at(-1)!.error).toMatchObject({ code: "too_many_notifications", type: "rate_limit_error" });
    const bo = s.person("Bo");
    expect((await bo.v1("POST", { message: "x" })).body.why).toBe("no_device"); // and that doesn't count
    s.later += MESSAGES.fewMs;
    for (let day = 1; day < MESSAGES.day / MESSAGES.few; day++, s.later += MESSAGES.fewMs) for (let i = 0; i < MESSAGES.few; i++) expect((await send()).sent).toBe(true);
    expect((await send()).error.code).toBe("too_many_notifications");
    s.later += MESSAGES.dayMs - 7 * MESSAGES.fewMs;
    expect((await send()).error.code).toBe("too_many_notifications");
    s.later += MESSAGES.fewMs;
    expect((await send()).sent).toBe(true);
  });
});

test("the services are told our own address, when it's an https one", async () => {
  const s = new Site(undefined, { https: true, allowed_hosts: ["chat.example.org", "other.example.org"] });
  const b = browser();
  expect(await s.app.notifications.test({ id: "x", user_id: "x", login: "x", endpoint: b.endpoint, ...b.keys, name: "", added: 0, last_ok: null })).toBe("ok");
  expect((await claims(s.pushed[0]!.headers.get("authorization")!, s.app.notifications.publicKey)).said.sub).toBe("https://chat.example.org");
});

test("nothing of a notification is stored or logged", async () => {
  const s = new Site();
  const ada = s.person("Ada");
  await ada.login().turnOn(browser());
  const logs = (["log", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation(() => {}));
  await ada.v1("POST", { message: "a very secret message" });
  s.status = () => 403;
  await ada.v1("POST", { message: "a very secret message" });
  expect(s.pushed).toHaveLength(2);
  expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain("secret");
  for (const l of logs) l.mockRestore();
  const { db } = s.app.store;
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  expect(JSON.stringify(tables.map((t) => db.query(`SELECT * FROM "${t.name}"`).all()))).not.toContain("secret message");
});

test("the service worker is a script that is asked for each time, and may run", async () => {
  const s = new Site();
  writeFileSync(join(s.dir, "sw.js"), "self.addEventListener('push', () => {});");
  const r = await fetch(`${s.base}/sw.js`);
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toStartWith("text/javascript");
  expect(r.headers.get("cache-control")).toBe("no-cache");
  expect(r.headers.get("content-security-policy")).toContain("worker-src 'self'");
});
