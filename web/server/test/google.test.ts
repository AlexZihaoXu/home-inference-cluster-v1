// Signing in with Google and the list of who may (INF-12): over HTTP, with keys made here in Google's place.

import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowPeople } from "../src/accounts/allow-people.ts";
import { listedEmail, MAX_LISTED, readPeople } from "../src/accounts/allowed.ts";
import { type FetchKeys, GoogleKeys, keepSeconds, KeysUnreachable } from "../src/accounts/google.ts";
import { type App, createApp, signInCsp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { migrate, MIGRATIONS } from "../src/db.ts";
import type { NodeClient } from "../src/llm.ts";

const PROJECT = "made-up-project";
const FIREBASE = { api_key: "made-up-key-0123456789", auth_domain: "made-up-project.firebaseapp.com", project_id: PROJECT, app_id: "1:234567890:web:0a1b2c3d" };
const GOOGLE = { sign_in: "google", firebase: FIREBASE, first_admin_email: "Ada@Example.com" };
type Raw = Parameters<typeof parseConfig>[0];

const RSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
interface Signer { kid: string; pair: CryptoKeyPair; jwk: Record<string, unknown> }
async function signer(kid: string, bits = 2048): Promise<Signer> {
  const pair = (await crypto.subtle.generateKey({ ...RSA, modulusLength: bits, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"])) as CryptoKeyPair;
  return { kid, pair, jwk: { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, use: "sig", alg: "RS256" } };
}
let one: Signer, two: Signer, weak: Signer;
const root = mkdtempSync(join(tmpdir(), "web-google-"));
beforeAll(async () => {
  [one, two, weak] = await Promise.all([signer("one"), signer("two"), signer("weak", 1024)]);
});
const running = new Set<Site>();
afterEach(async () => {
  for (const s of [...running]) await s.stop();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const until = async (what: () => unknown, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};

class Site {
  static n = 0;
  readonly time = { now: Date.UTC(2030, 0, 1), clock: 1_000_000 };
  /** What Google's address answers, and how often it was asked. */
  keys: { list: () => unknown[]; asked: number; down: boolean } = { list: () => [one.jwk], asked: 0, down: false };
  readonly app: App;
  private readonly server: ReturnType<typeof Bun.serve>;
  readonly base: string;
  constructor(raw: Raw = GOOGLE, readonly dir = join(root, `s${Site.n++}`)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>t</title>");
    const node = {
      refresh: async () => {}, status: () => ({}), pickEffort: () => "low", title: async () => null,
      generate: async (o: { history: Array<{ text: string }>; signal: AbortSignal; sink: { turnStart(): void; text(t: string): void; turnEnd(c: []): void } }) => {
        o.sink.turnStart();
        o.sink.text("ok");
        while (o.history.at(-1)!.text.includes("slow") && !o.signal.aborted) await Bun.sleep(5);
        o.sink.turnEnd([]);
        return { status: "done" };
      },
    } as unknown as NodeClient;
    const googleKeys: FetchKeys = async () => {
      this.keys.asked++;
      if (this.keys.down) throw new Error("no way there");
      return Response.json({ keys: this.keys.list() }, { headers: { "cache-control": "public, max-age=3600, must-revalidate" } });
    };
    this.app = createApp(parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: dir, ui_dir: dir, web_tools: "off", ...raw }, () => "test-key-0123456789"), {
      node, flushMs: 5, keepMs: 5, now: () => this.time.now, clock: () => this.time.clock, googleKeys,
    });
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => this.app.fetch(r, s) });
    this.base = `http://127.0.0.1:${this.server.port}`;
    running.add(this);
  }
  async stop() {
    if (!running.delete(this)) return;
    this.server.stop(true);
    await this.app.shutdown();
  }
  claims(email: string, more: Record<string, unknown> = {}, firebase: Record<string, unknown> = {}) {
    const s = Math.floor(this.time.now / 1000);
    return {
      iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: `uid-${email}`, iat: s, exp: s + 3600, auth_time: s,
      email, email_verified: true, name: "Some One",
      firebase: { sign_in_provider: "google.com", identities: { "google.com": [`g-${email.toLowerCase()}`], email: [email] }, ...firebase }, ...more,
    };
  }
  async token(claims: unknown, by: Signer = one, head: Record<string, unknown> = {}): Promise<string> {
    const text = `${b64({ alg: "RS256", kid: by.kid, typ: "JWT", ...head })}.${b64(claims)}`;
    return `${text}.${Buffer.from(await crypto.subtle.sign(RSA, by.pair.privateKey, Buffer.from(text))).toString("base64url")}`;
  }
  browser = () => new Browser(this);
  /** Signed in with Google. */
  async as(email: string, name = "Some One") {
    const b = this.browser();
    const r = await b.google(await this.token(this.claims(email, { name })));
    expect(r.status).toBe(200);
    return Object.assign(b, { id: r.body.user.id as string });
  }
  count = (table: string) => this.app.store.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
}

class Browser {
  cookie = "";
  constructor(readonly site: Site) {}
  async raw(method: string, path: string, init: RequestInit = {}): Promise<Response> {
    const r = await fetch(this.site.base + path, { ...init, method, headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(init.headers as Record<string, string>) } });
    const set = r.headers.get("set-cookie");
    if (set) this.cookie = /Max-Age=0/.test(set) ? "" : set.split(";")[0]!;
    return r;
  }
  async ask(method: string, path: string, body?: unknown) {
    const r = await this.raw(method, path, body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, headers: r.headers, body: (text ? JSON.parse(text) : null) as any };
  }
  get = (path: string) => this.ask("GET", path);
  post = (path: string, body: unknown = {}) => this.ask("POST", path, body);
  google = (token: unknown) => this.post("/api/sign-in/google", { token });
  /** Puts people on the list. */
  allow = async (...lines: string[]) => {
    const r = await this.post("/api/admin/allowed", { people: lines.join("\n") });
    expect(r.status).toBe(200);
    return r.body;
  };
  listed = async (email: string) => (await this.get("/api/admin/allowed")).body.people.find((p: any) => p.email === email);
  off = async (email: string) => this.ask("DELETE", `/api/admin/allowed/${(await this.listed(email)).id}`);
  async chat(text = "hello") {
    const { chat } = (await this.post("/api/chats")).body;
    const r = await this.post(`/api/chats/${chat.id}/messages`, { text, attachments: [] });
    expect(r.status).toBe(202);
    if (!text.includes("slow")) await until(async () => !(await this.get(`/api/chats/${chat.id}`)).body.run);
    return { id: chat.id as string, messageId: r.body.messageId as string };
  }
}

describe("the config", () => {
  const parse = (raw: Raw) => parseConfig(raw, () => "");
  test("password is the default, google needs all of its fields", () => {
    expect(parse({}).google).toBeNull();
    expect(parse({ sign_in: "password" }).google).toBeNull();
    expect(parse(GOOGLE).google).toEqual({ firebase: { apiKey: FIREBASE.api_key, authDomain: FIREBASE.auth_domain, projectId: PROJECT, appId: FIREBASE.app_id }, firstAdminEmail: "ada@example.com" });
    const wrong: Array<[Raw, string]> = [
      [{ sign_in: "Google" }, 'sign_in must be "password" or "google"'],
      [{ sign_in: "google" }, "needs firebase"],
      [{ sign_in: "google", firebase: FIREBASE }, "first_admin_email"],
      [{ ...GOOGLE, first_admin_email: "ada" }, "first_admin_email"],
      [{ ...GOOGLE, first_admin_email: "ädä@example.com" }, "first_admin_email"],
      [{ ...GOOGLE, firebase: { ...FIREBASE, measurement_id: "x" } as object }, 'unknown field "firebase.measurement_id"'],
      ...Object.keys(FIREBASE).flatMap((k): Array<[Raw, string]> => ["", "<placeholder>", "x; script-src *", 5].map((v) => [{ ...GOOGLE, firebase: { ...FIREBASE, [k]: v } as object }, `firebase.${k}`])),
      [{ ...GOOGLE, firebase: { ...FIREBASE, auth_domain: "https://x.example.com" } }, "firebase.auth_domain"],
      // Half a change: the setup would be open to the first visitor.
      [{ firebase: FIREBASE }, 'firebase is only for "sign_in": "google"'],
      [{ first_admin_email: "ada@example.com" }, "first_admin_email is only for"],
    ];
    for (const [raw, message] of wrong) expect(() => parse(raw)).toThrow(message);
  });
});

describe("the token", () => {
  test("a good one signs in, with a cookie like any other", async () => {
    const s = new Site();
    const b = s.browser();
    const r = await b.google(await s.token(s.claims("ADA@example.com", { name: "Ada Example" })));
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ name: "Ada Example", email: "ada@example.com", role: "admin", mustChangePassword: false });
    expect(r.headers.get("set-cookie")).toMatch(/^chat-session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
    expect((await b.get("/api/chats")).status).toBe(200);
    const secure = new Site({ ...GOOGLE, https: true });
    const safe = await secure.browser().google(await secure.token(secure.claims("ada@example.com")));
    expect(safe.headers.get("set-cookie")).toMatch(/^__Host-chat-session=.*; Secure$/);
  });

  test("one wrong claim at a time", async () => {
    const s = new Site();
    const now = Math.floor(s.time.now / 1000);
    const ada = (more: Record<string, unknown> = {}, firebase: Record<string, unknown> = {}) => s.claims("ada@example.com", more, firebase);
    const log = spyOn(console, "warn").mockImplementation(() => {});
    const wrong: Record<string, unknown> = {
      "another project": ada({ aud: "other-project" }),
      "another project, both": ada({ aud: "other-project", iss: "https://securetoken.google.com/other-project" }),
      "aud as a list": ada({ aud: [PROJECT] }),
      "no aud": ada({ aud: undefined }),
      "another issuer": ada({ iss: "https://accounts.google.com" }),
      "http issuer": ada({ iss: `http://securetoken.google.com/${PROJECT}` }),
      "issuer with more": ada({ iss: `https://securetoken.google.com/${PROJECT}/` }),
      "expired": ada({ exp: now - 31 }),
      "no exp": ada({ exp: undefined }),
      "exp as text": ada({ exp: String(now + 3600) }),
      "exp null": ada({ exp: null }),
      "from the future": ada({ iat: now + 31 }),
      "no iat": ada({ iat: undefined }),
      "signed in long ago": ada({ auth_time: now - 331 }),
      "signs in later": ada({ auth_time: now + 31 }),
      "no auth_time": ada({ auth_time: undefined }),
      "no sub": ada({ sub: undefined }),
      "empty sub": ada({ sub: "" }),
      "sub as a number": ada({ sub: 5 }),
      "email not verified": ada({ email_verified: false }),
      "verified as text": ada({ email_verified: "true" }),
      "verified missing": ada({ email_verified: undefined }),
      "no email": ada({ email: undefined }),
      "email as a list": ada({ email: ["ada@example.com"] }),
      "a password": ada({}, { sign_in_provider: "password" }),
      "anonymous": ada({}, { sign_in_provider: "anonymous" }),
      "a custom token": ada({}, { sign_in_provider: "custom" }),
      "github": ada({}, { sign_in_provider: "github.com" }),
      "no provider": ada({}, { sign_in_provider: undefined }),
      "no firebase": ada({ firebase: undefined }),
      "firebase null": ada({ firebase: null }),
      "a tenant": ada({}, { tenant: "t1" }),
      "no Google id": ada({}, { identities: { email: ["ada@example.com"] } }),
      "two Google ids": ada({}, { identities: { "google.com": ["a", "b"] } }),
      "an empty Google id": ada({}, { identities: { "google.com": [""] } }),
      "a list": [1],
      "null": null,
    };
    for (const [what, claims] of Object.entries(wrong)) {
      s.time.clock += 3_600_000; // not what the rate limits are tested on
      const b = s.browser();
      const r = await b.google(await s.token(claims));
      expect([what, r.status, r.body.error.message]).toEqual([what, 403, "That didn't work. Try again."]);
      expect(b.cookie).toBe("");
    }
    expect([s.count("users"), s.count("sessions")]).toEqual([0, 0]);
    // Just inside the limits.
    for (const c of [ada({ exp: now - 29 }), ada({ iat: now + 29, auth_time: now + 29 }), ada({ auth_time: now - 300 })]) expect((await s.browser().google(await s.token(c))).status).toBe(200);
    const said = JSON.stringify(log.mock.calls);
    log.mockRestore();
    expect(said).not.toContain("ada@");
    expect(said).not.toContain("eyJ");
  });

  test("tricks with the algorithm, the key and the signature", async () => {
    const s = new Site();
    s.keys.list = () => [null, 5, one.jwk, weak.jwk, { ...two.jwk, kid: "enc", use: "enc" }, { ...two.jwk, kid: "ps", alg: "PS256" }, { kid: "ec", kty: "EC", crv: "P-256", x: "x", y: "y" }, { kid: "oct", kty: "oct", k: "c2VjcmV0" }];
    const c = s.claims("ada@example.com");
    const good = await s.token(c);
    const [h, p, sig] = good.split(".") as [string, string, string];
    const pem = `-----BEGIN PUBLIC KEY-----\n${Buffer.from(await crypto.subtle.exportKey("spki", one.pair.publicKey)).toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----\n`;
    const hmac = (secret: string | Buffer, alg = "HS256") => {
      const text = `${b64({ alg, kid: "one", typ: "JWT" })}.${p}`;
      return `${text}.${createHmac("sha256", secret).update(text).digest("base64url")}`;
    };
    const signature = Buffer.from(sig, "base64url");
    signature[0]! ^= 1;
    const wrong: Record<string, unknown> = {
      "alg none": `${b64({ alg: "none", kid: "one" })}.${p}.`,
      "alg none with a signature": `${b64({ alg: "none", kid: "one" })}.${p}.${sig}`,
      "alg nOnE": `${b64({ alg: "nOnE", kid: "one" })}.${p}.${sig}`,
      "HS256 with the PEM": hmac(pem),
      "HS256 with the modulus": hmac(Buffer.from(one.jwk.n as string, "base64url")),
      "HS256 called RS256": hmac(pem, "RS256"),
      "alg rs256": await s.token(c, one, { alg: "rs256" }),
      "alg RS512": await s.token(c, one, { alg: "RS512" }),
      "alg as a list": await s.token(c, one, { alg: ["RS256"] }),
      "no alg": await s.token(c, one, { alg: undefined }),
      "crit": await s.token(c, one, { crit: ["exp"] }),
      "its own key": await s.token(c, two, { kid: "two", jwk: two.jwk }),
      "a key from elsewhere": await s.token(c, two, { kid: "two", jku: "http://127.0.0.1:1/keys" }),
      "another key under a known name": await s.token(c, two, { kid: "one" }),
      "a key too short": await s.token(c, weak),
      "a key for something else": await s.token(c, two, { kid: "enc" }),
      "a key for PS256": await s.token(c, two, { kid: "ps" }),
      "an EC key": await s.token(c, one, { kid: "ec" }),
      "a secret as a key": await s.token(c, one, { kid: "oct" }),
      "no kid": await s.token(c, one, { kid: undefined }),
      "kid __proto__": await s.token(c, one, { kid: "__proto__" }),
      "kid as a path": await s.token(c, one, { kid: "../../dev/null" }),
      "kid as a list": await s.token(c, one, { kid: ["one"] }),
      "one bit off": `${h}.${p}.${signature.toString("base64url")}`,
      "other claims": `${h}.${b64({ ...c, email: "eve@example.com" })}.${sig}`,
      "no signature": `${h}.${p}.`,
      "two parts": `${h}.${p}`,
      "four parts": `${good}.x`,
      "a space": ` ${good}`,
      "a line at the end": `${good}\n`,
      "plain base64": good.replace(/[-_]/g, "+"),
      "too long": await s.token({ ...c, more: "x".repeat(6000) }),
      "empty": "",
      "a number": 5,
      "a list": [good],
      "nothing": undefined,
    };
    for (const [what, token] of Object.entries(wrong)) {
      s.time.clock += 3_600_000;
      expect([what, (await s.browser().google(token)).status]).toEqual([what, 403]);
    }
    expect(s.count("users")).toBe(0);
    expect((await s.browser().google(good)).status).toBe(200);
  });
});

describe("Google's keys", () => {
  const source = (answer: () => Response | Promise<Response>) => {
    const t = { now: 0, asked: 0 };
    return Object.assign(t, { keys: new GoogleKeys(() => t.now, async () => (t.asked++, answer())) });
  };
  const ok = (keys: unknown[], cache = "public, max-age=100") => Response.json({ keys }, { headers: { "cache-control": cache } });

  test("kept for as long as Google says", async () => {
    expect(["max-age=3600", "public, max-age=19302, must-revalidate, no-transform", "s-maxage=9000", "", "max-age=5", "max-age=99999999"].map((v) => keepSeconds(new Headers({ "cache-control": v })))).toEqual([3600, 19302, 60, 60, 60, 86400]);
    expect(keepSeconds(new Headers({ "cache-control": "max-age=3600", age: "600" }))).toBe(3000);
    const g = source(() => ok([one.jwk]));
    expect(await g.keys.key("one")).not.toBeNull();
    g.now = 99_999;
    await g.keys.key("one");
    expect(g.asked).toBe(1);
    g.now = 100_000;
    await g.keys.key("one");
    expect(g.asked).toBe(2);
  });

  test("asked for once by many at the same time", async () => {
    const g = source(async () => (await Bun.sleep(20), ok([one.jwk])));
    expect((await Promise.all(Array.from({ length: 20 }, (_, i) => g.keys.key(i % 2 ? "one" : "made-up")))).filter(Boolean)).toHaveLength(10);
    expect(g.asked).toBe(1);
  });

  test("names that nobody knows can't make us ask all the time; a new key comes in", async () => {
    const list = [one.jwk];
    const g = source(() => ok(list, "max-age=80000"));
    await g.keys.key("one");
    for (let i = 0; i < 50; i++) expect(await g.keys.key(`x${i}`)).toBeNull();
    expect(g.asked).toBe(1);
    list.push(two.jwk);
    g.now = 60_000;
    expect(await g.keys.key("two")).not.toBeNull();
    expect(g.asked).toBe(2);
    for (let i = 0; i < 50; i++) await g.keys.key(`x${i}`);
    expect(g.asked).toBe(2);
  });

  test("no keys, no sign-in: also old ones don't count past their time", async () => {
    let answer = () => ok([one.jwk]);
    const g = source(() => answer());
    const log = spyOn(console, "warn").mockImplementation(() => {});
    await g.keys.key("one");
    for (const bad of [() => new Response("no", { status: 500 }), () => new Response("<html>"), () => Response.json({}), () => ok([]), () => ok([weak.jwk]), () => ok([{ ...one.jwk, n: "%%" }]), () => { throw new Error("down"); }]) {
      answer = bad as () => Response;
      g.now += 200_000;
      expect(g.keys.key("one")).rejects.toBeInstanceOf(KeysUnreachable);
      await Bun.sleep(1);
      const asked = g.asked;
      expect(g.keys.key("one")).rejects.toBeInstanceOf(KeysUnreachable); // and not asked again right away
      expect(g.asked).toBe(asked);
    }
    answer = () => ok([one.jwk]);
    g.now += 5_000;
    expect(await g.keys.key("one")).not.toBeNull();
    log.mockRestore();
  });

  test("over HTTP: it says so, and it doesn't count as a try", async () => {
    const s = new Site();
    s.keys.down = true;
    const log = spyOn(console, "warn").mockImplementation(() => {});
    const token = await s.token(s.claims("ada@example.com"));
    for (let i = 0; i < 40; i++) expect((await s.browser().google(token)).status).toBe(503);
    expect(s.keys.asked).toBe(1);
    s.keys.down = false;
    s.time.clock += 5_000;
    expect((await s.browser().google(token)).status).toBe(200);
    log.mockRestore();
  });
});

describe("the list", () => {
  test("not on it: a clear no, and nothing is made", async () => {
    const s = new Site();
    const b = s.browser();
    const r = await b.google(await s.token(s.claims("eve@example.com")));
    expect([r.status, r.body.error]).toEqual([403, { message: "You're not on the list.", field: "email" }]);
    expect(b.cookie).toBe("");
    expect(["users", "sign_in_methods", "sessions", "allowed_people"].map(s.count)).toEqual([0, 0, 0, 0]);
  });

  test("on it: an account the first time, the same one after that", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com", "Ada");
    const list = await ada.allow(" Bea@Example.com | Bea from work ", "# a remark", "", "cy@example.com");
    expect(list.people.map((p: any) => [p.email, p.note, p.first, p.addedBy, p.fromServer, p.person?.name ?? null])).toEqual([
      ["ada@example.com", "", true, null, true, "Ada"], ["bea@example.com", "Bea from work", false, "Ada", false, null], ["cy@example.com", "", false, "Ada", false, null],
    ]);
    expect(s.count("users")).toBe(1);
    const bea = await s.as("BEA@example.com", "Bea B");
    expect(await bea.get("/api/session").then((r) => r.body.user)).toMatchObject({ name: "Bea B", email: "bea@example.com", role: "user" });
    expect((await s.as("bea@example.com", "Other Name")).id).toBe(bea.id);
    expect((await bea.get("/api/session")).body.user.name).toBe("Bea B"); // they may have changed it here
    expect((await ada.listed("bea@example.com")).person).toMatchObject({ id: bea.id, name: "Bea B" });
    expect((await s.as("cy@example.com", "")).id).toBeString();
    expect((await ada.listed("cy@example.com")).person.name).toBe("cy"); // Google said no name
  });

  test("only that address: no dots, plus signs, look-alikes or other forms", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    await ada.allow("mike@gmail.com");
    for (const near of ["m.ike@gmail.com", "mike+x@gmail.com", "mike@googlemail.com", "mike@gmail.com.evil.example", "mi\u212Ae@gmail.com", "ｍike@gmail.com", "mike@gmaıl.com", "mike@gmail.com\u0000", "x@y@gmail.com", "", "mike"]) {
      s.time.clock += 3_600_000;
      expect([near, (await s.browser().google(await s.token(s.claims(near)))).status]).toEqual([near, 403]);
    }
    expect((await ada.post("/api/admin/allowed", { people: "mi\u212Ae@gmail.com" })).status).toBe(400);
    expect(s.count("users")).toBe(1);
  });

  test("adding: all or none, with the line that is wrong", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    const add = (people: unknown) => ada.post("/api/admin/allowed", { people });
    expect((await add("bea@example.com\r\n\r\nnonsense | N\r\ncy@example.com")).body.error).toEqual({ message: "Line 3: This doesn't look like an email address.", field: "people" });
    expect((await add("bea@example.com, cy@example.com")).status).toBe(400);
    for (const nothing of ["", "  \n# x", undefined, 5, ["bea@example.com"]]) expect((await add(nothing)).status).toBe(400);
    expect(s.count("allowed_people")).toBe(0);
    await ada.allow("bea@example.com");
    expect((await add("BEA@example.com")).body.error.message).toBe("Already on the list.");
    expect((await ada.allow("bea@example.com | New note", "cy@example.com")).people.map((p: any) => p.note)).toEqual(["", "", ""]);
    const many = Array.from({ length: MAX_LISTED }, (_, i) => `p${i}@example.com`);
    expect((await add(many.join("\n"))).status).toBe(400);
    expect(s.count("allowed_people")).toBe(2);
    expect((await add([...many, "z@example.com"].join("\n"))).body.error.message).toContain(`Line ${MAX_LISTED + 1}`);
  });

  test("only for admins", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    await ada.allow("bea@example.com");
    const bea = await s.as("bea@example.com");
    const id = (await ada.listed("bea@example.com")).id;
    for (const [b, status] of [[bea, 403], [s.browser(), 401]] as const) {
      for (const [m, p, body] of [["GET", "/api/admin/allowed"], ["POST", "/api/admin/allowed", { people: "eve@example.com" }], ["DELETE", `/api/admin/allowed/${id}`]] as const) expect([m, (await b.ask(m, p, body)).status]).toEqual([m, status]);
    }
    expect(s.count("allowed_people")).toBe(1);
  });

  test("two first sign-ins at once make one account; twenty of someone unlisted none", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    await ada.allow("bea@example.com");
    const token = await s.token(s.claims("bea@example.com"));
    const all = await Promise.all(Array.from({ length: 5 }, () => s.browser().google(token)));
    expect(new Set(all.map((r) => r.body.user.id)).size).toBe(1);
    expect([s.count("users"), s.count("sign_in_methods")]).toEqual([2, 2]);
    const eve = await s.token(s.claims("eve@example.com"));
    await Promise.all(Array.from({ length: 20 }, () => s.browser().google(eve)));
    expect(s.count("users")).toBe(2);
  });
});

describe("whose account it is", () => {
  test("the same address with another Google account stays out", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    await ada.allow("bea@example.com");
    const bea = await s.as("bea@example.com");
    const other = s.claims("bea@example.com", {}, { identities: { "google.com": ["g-someone-else"] } });
    for (const c of [other, { ...other, sub: "another-uid" }]) {
      const r = await s.browser().google(await s.token(c));
      expect([r.status, r.body.error.message]).toEqual([403, "This address belongs to the account of another Google account here. Ask the admin."]);
    }
    // Also after a pause, and for the first admin.
    await ada.off("bea@example.com");
    await ada.allow("bea@example.com");
    expect((await s.browser().google(await s.token(other))).status).toBe(403);
    expect((await s.browser().google(await s.token(s.claims("ada@example.com", {}, { identities: { "google.com": ["g-x"] } })))).status).toBe(403);
    expect(s.count("users")).toBe(2);
    // The same Google account with a new id in Firebase is the same person.
    const again = await s.browser().google(await s.token(s.claims("bea@example.com", { sub: "new-uid" })));
    expect(again.body.user.id).toBe(bea.id);
    // Deleted by an admin: now it's free for the new owner.
    await ada.off("bea@example.com");
    expect((await ada.ask("DELETE", `/api/admin/people/${bea.id}`)).status).toBe(200);
    await ada.allow("bea@example.com");
    const next = await s.browser().google(await s.token(other));
    expect(next.status).toBe(200);
    expect(next.body.user.id).not.toBe(bea.id);
  });

  test("a new address for the same Google account: only once it's listed, and the account moves", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    await ada.allow("bea@example.com");
    const bea = await s.as("bea@example.com");
    const moved = s.claims("bea@new.example.com", {}, { identities: { "google.com": ["g-bea@example.com"] } });
    expect((await s.browser().google(await s.token(moved))).body.error.field).toBe("email");
    await ada.allow("bea@new.example.com");
    const r = await s.browser().google(await s.token(moved));
    expect(r.body.user).toMatchObject({ id: bea.id, email: "bea@new.example.com" });
    // And not onto the account of someone else.
    await ada.allow("cy@example.com");
    const cy = await s.as("cy@example.com");
    expect((await s.browser().google(await s.token(s.claims("cy@example.com", {}, { identities: { "google.com": ["g-bea@example.com"] } })))).status).toBe(403);
    expect((await cy.get("/api/session")).body.user.email).toBe("cy@example.com");
  });
});

describe("taken off the list", () => {
  test("sessions, streams, replies, API keys and shared links end at once; back on it, all is there again", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    await ada.allow("bea@example.com");
    const bea = await s.as("bea@example.com");
    const second = await s.as("bea@example.com");
    const kept = await bea.chat("keep this");
    const { secret } = (await bea.post("/api/keys", { name: "Program" })).body;
    const models = () => fetch(`${s.base}/v1/models`, { headers: { authorization: `Bearer ${secret}` } }).then((r) => r.status);
    expect(await models()).toBe(200);
    const slow = await bea.chat("slow");
    const stream = await bea.raw("GET", `/api/chats/${slow.id}/stream`);
    const reader = stream.body!.getReader();
    await reader.read();
    const busy = spyOn(s.app.outside, "recheck");

    expect((await ada.off("bea@example.com")).status).toBe(200);
    expect(busy).toHaveBeenCalled(); // answers being written for programs
    for (const b of [bea, second]) expect((await b.get("/api/chats")).status).toBe(401);
    expect(await models()).toBe(401);
    await (async () => { while (!(await reader.read()).done); })(); // the server closed it
    await until(() => s.app.store.getMessage(slow.messageId)!.status === "stopped");
    expect(s.count("sessions")).toBe(1);
    const r = await s.browser().google(await s.token(s.claims("bea@example.com")));
    expect(r.body.error.field).toBe("email");
    const { people, former } = (await ada.get("/api/admin/allowed")).body;
    expect([people.length, former.map((p: any) => [p.email, p.disabled])]).toEqual([1, [["bea@example.com", true]]]);
    // Not through the other door either.
    expect((await ada.ask("PATCH", `/api/admin/people/${bea.id}`, { disabled: false })).status).toBe(409);

    await ada.allow("bea@example.com");
    expect((await bea.get("/api/chats")).status).toBe(401); // old sessions stay ended
    expect(await models()).toBe(200);
    const back = await s.as("bea@example.com");
    expect(back.id).toBe(bea.id);
    expect((await back.get(`/api/chats/${kept.id}`)).body.messages).toHaveLength(2);
  });

  test("at the moment they sign in", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    await ada.allow("bea@example.com");
    // Google answers slowly, and meanwhile they are taken off.
    let go = () => {};
    s.time.clock += 3_600_000;
    const wait = new Promise<void>((r) => (go = r));
    const real = GoogleKeys.prototype.key;
    const slow = spyOn(GoogleKeys.prototype, "key").mockImplementation(async function (this: GoogleKeys, kid: string) {
      await wait;
      return real.call(this, kid);
    });
    const under = s.browser().google(await s.token(s.claims("bea@example.com")));
    await until(() => slow.mock.calls.length > 0);
    expect((await ada.off("bea@example.com")).status).toBe(200);
    go();
    expect((await under).status).toBe(403);
    slow.mockRestore();
    expect(s.count("users")).toBe(1);
  });

  test("the first admin can't be, nor changed by others, nor can anyone take off themselves", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    await ada.allow("ada@example.com", "bea@example.com");
    const bea = await s.as("bea@example.com");
    expect((await ada.ask("PATCH", `/api/admin/people/${bea.id}`, { role: "admin" })).status).toBe(200);
    expect((await ada.off("ada@example.com")).status).toBe(409);
    expect((await bea.off("ada@example.com")).status).toBe(409);
    expect((await bea.off("bea@example.com")).status).toBe(409);
    for (const body of [{ disabled: true }, { role: "user" }]) {
      expect((await bea.ask("PATCH", `/api/admin/people/${ada.id}`, body)).status).toBe(409);
      expect((await ada.ask("PATCH", `/api/admin/people/${ada.id}`, body)).status).toBe(409);
    }
    expect((await bea.ask("DELETE", `/api/admin/people/${ada.id}`)).status).toBe(409);
    expect((await ada.get("/api/admin/allowed")).status).toBe(200);
    // Bea can be, by Ada, also as an admin.
    expect((await ada.off("bea@example.com")).status).toBe(200);
    expect((await bea.get("/api/admin/allowed")).status).toBe(401);
    expect((await ada.ask("DELETE", "/api/admin/allowed/nothing")).status).toBe(409);
    // Back on the list she is a member again, not an admin.
    await ada.allow("bea@example.com");
    const back = await s.as("bea@example.com");
    expect([back.id, (await back.get("/api/admin/allowed")).status]).toEqual([bea.id, 403]);
  });

  test("a deleted account takes its address off the list with it", async () => {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    await ada.allow("bea@example.com");
    const bea = await s.as("bea@example.com");
    expect((await ada.ask("DELETE", `/api/admin/people/${bea.id}`)).status).toBe(200);
    expect(s.count("allowed_people")).toBe(0);
    expect((await s.browser().google(await s.token(s.claims("bea@example.com")))).status).toBe(403);
  });
});

describe("shared files", () => {
  const PAGE = "<h1>Hi</h1><script>1</script>";
  /** Bea's chat with a file; the links to it. */
  async function shared() {
    const s = new Site();
    const ada = await s.as("ada@example.com");
    await ada.allow("bea@example.com", "cy@example.com");
    const bea = await s.as("bea@example.com");
    const { id, messageId } = await bea.chat();
    const link = async (path: string, access: string) => {
      const file = s.app.store.addFileRow(id, messageId, { path, op: "write", content: PAGE, size: PAGE.length, lines: 1, versions: true, title: null, ref: null }).id;
      const r = await bea.post(`/api/chats/${id}/shares`, { file, access });
      expect(r.status).toBe(201);
      return r.body.share as { id: string; token: string };
    };
    return { s, ada, bea, open: await link("open.html", "anyone"), chosen: await link("chosen.html", "people") };
  }
  const get = (b: Browser, l: { token: string }, more = "") => b.raw("GET", `/api/shared/${l.token}${more}`);

  test("a link for anyone opens without an account: also a new server allows such links", async () => {
    const { s, open } = await shared();
    const visitor = s.browser();
    const r = await get(visitor, open);
    expect([r.status, ((await r.json()) as any).content]).toEqual([200, PAGE]);
    const d = await get(visitor, open, "/download");
    expect([d.status, await d.text(), d.headers.get("content-disposition")]).toEqual([200, PAGE, "attachment; filename=\"open.html\"; filename*=UTF-8''open.html"]);
    // Its page comes too, as strict as the app's, and no cookie with any of it.
    const page = await visitor.raw("GET", `/s/${open.token}`);
    expect([page.status, page.headers.get("content-type")]).toEqual([200, "text/html; charset=utf-8"]);
    expect(page.headers.get("content-security-policy")).not.toMatch(/google|firebase/);
    expect((await visitor.raw("GET", "/widget-frame")).status).toBe(200);
    expect(visitor.cookie).toBe("");
    expect(s.count("users")).toBe(2);
    // Being refused at the door changes nothing about it.
    expect((await visitor.google(await s.token(s.claims("eve@example.com")))).status).toBe(403);
    expect((await get(visitor, open)).status).toBe(200);
  });

  test("a link for chosen people: only after signing in, and only they", async () => {
    const { s, bea, chosen } = await shared();
    expect((await bea.post(`/api/shares/${chosen.id}/people`, { email: "Cy@example.com" })).status).toBe(200);
    expect((await bea.post(`/api/shares/${chosen.id}/people`, { email: "eve@example.com" })).status).toBe(200);
    const visitor = s.browser();
    const r = await get(visitor, chosen);
    expect([r.status, await r.json()]).toEqual([404, { error: { message: "This isn't available" }, signedIn: false }]);
    // Chosen, but not on the list: there is no way in.
    expect((await visitor.google(await s.token(s.claims("eve@example.com")))).body.error.field).toBe("email");
    expect((await get(visitor, chosen)).status).toBe(404);
    expect((await get(await s.as("ada@example.com"), chosen)).status).toBe(404);
    expect((await get(await s.as("cy@example.com"), chosen)).status).toBe(200);
  });

  test("turned off, or its owner taken off the list: it stops, as for a disabled account; back on it, it goes on", async () => {
    const { s, ada, bea, open, chosen } = await shared();
    const visitor = s.browser();
    const never = await (await get(visitor, { token: "A".repeat(32) })).text();
    const closed = async () => {
      for (const l of [open, chosen]) for (const more of ["", "/download"]) {
        const r = await get(visitor, l, more);
        expect([r.status, await r.text()]).toEqual([404, never]);
      }
    };
    expect((await ada.off("bea@example.com")).status).toBe(200);
    await closed();
    await ada.allow("bea@example.com");
    expect((await get(visitor, open)).status).toBe(200);
    expect((await ada.ask("PATCH", `/api/admin/people/${bea.id}`, { disabled: true })).status).toBe(200);
    await closed();
    expect((await ada.ask("PATCH", `/api/admin/people/${bea.id}`, { disabled: false })).status).toBe(200);
    expect((await get(visitor, open)).status).toBe(200);
    const again = await s.as("bea@example.com");
    expect((await again.ask("DELETE", `/api/shares/${open.id}`)).status).toBe(200);
    await closed();
  });
});

test("too many tries wait, and only those from there", async () => {
  const s = new Site({ ...GOOGLE, client_address_header: "x-from" });
  const from = (address: string, token: string) => fetch(`${s.base}/api/sign-in/google`, { method: "POST", headers: { "content-type": "application/json", "x-from": address }, body: JSON.stringify({ token }) });
  const log = spyOn(console, "warn").mockImplementation(() => {});
  const fake = await s.token(s.claims("ada@example.com"), two, { kid: "one" });
  const codes: number[] = [];
  for (let i = 0; i < 8; i++) codes.push((await from("10.0.0.1", fake)).status);
  expect(codes).toEqual([403, 403, 403, 403, 403, 429, 429, 429]);
  expect(Number((await from("10.0.0.1", fake)).headers.get("retry-after"))).toBeGreaterThan(0);
  // Other names from there, up to what one address may do in all.
  let tries = 0;
  while ((await from("10.0.0.1", await s.token(s.claims(`x${tries}@example.com`), two, { kid: "one" }))).status !== 429) if (++tries > 40) throw new Error("no limit");
  expect(tries).toBe(25);
  // Ada herself, elsewhere, doesn't notice.
  expect((await from("10.0.0.2", await s.token(s.claims("ada@example.com")))).status).toBe(200);
  log.mockRestore();
});

describe("what isn't there with Google", () => {
  test("no setup, no passwords, no accounts made by hand; the page is told", async () => {
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((...a) => void lines.push(a.join(" ")));
    const s = new Site();
    log.mockRestore();
    expect(lines.join("\n")).not.toContain("setup: OPEN");
    const b = s.browser();
    expect((await b.get("/api/session")).body).toEqual({ product: "Placeholder", user: null, setup: { state: "done" }, google: { apiKey: FIREBASE.api_key, authDomain: FIREBASE.auth_domain, projectId: PROJECT, appId: FIREBASE.app_id } });
    const account = { name: "Eve", email: "eve@example.com", password: "correct horse battery" };
    for (const path of ["/api/setup", "/api/sign-in"]) expect([path, (await b.post(path, account)).status]).toEqual([path, 403]);
    const ada = await s.as("ada@example.com");
    await ada.allow("bea@example.com");
    const bea = await s.as("bea@example.com");
    for (const path of ["/api/setup", "/api/sign-in", "/api/account/first-password", "/api/account/password", "/api/admin/people", `/api/admin/people/${bea.id}/password`]) {
      expect([path, (await ada.post(path, { ...account, current: "x" })).status]).toEqual([path, 403]);
    }
    expect(s.app.store.db.query("SELECT 1 FROM sign_in_methods WHERE kind = 'password'").get()).toBeNull();
    expect(s.count("users")).toBe(2);
  });

  test("with passwords: nothing of Google's", async () => {
    const s = new Site({});
    const b = s.browser();
    expect((await b.get("/api/session")).body).toEqual({ product: "Placeholder", user: null, setup: { state: "open", secondsLeft: 300 } });
    expect((await b.google(await s.token(s.claims("ada@example.com")))).status).toBe(404);
    expect((await b.post("/api/setup", { name: "Ada", email: "ada@example.com", password: "correct horse battery" })).status).toBe(201);
    expect((await b.get("/api/admin/allowed")).status).toBe(404);
    expect((await b.post("/api/admin/allowed", { people: "eve@example.com" })).status).toBe(404);
    for (const path of ["/", "/sign-in", "/api/session"]) expect((await b.raw("GET", path)).headers.get("content-security-policy")).not.toContain("google");
  });

  test("the headers: open for Google on that one page only", async () => {
    const s = new Site();
    const csp = async (path: string) => (await s.browser().raw("GET", path)).headers.get("content-security-policy")!;
    const strict = await csp("/");
    expect(strict).toContain("script-src 'self';");
    for (const path of ["/c/abc", "/settings", "/s/token", "/sign-in/", "/sign-in/x", "/Sign-in", "/%73ign-in", "/api/session", "/index.html"]) expect([path, await csp(path)]).toEqual([path, strict]);
    const open = await csp("/sign-in?to=/c/abc");
    expect(open).toBe(signInCsp(FIREBASE.auth_domain));
    const [a, b] = [strict, open].map((c) => c.split("; "));
    expect(b!.filter((d) => !a!.includes(d))).toEqual([
      "script-src 'self' https://apis.google.com/js/api.js https://apis.google.com/_/scs/",
      "connect-src 'self' https://identitytoolkit.googleapis.com/v1/",
      "frame-src 'self' https://made-up-project.firebaseapp.com/__/auth/",
    ]);
    const h = (await s.browser().raw("GET", "/sign-in")).headers;
    expect([h.get("cross-origin-opener-policy"), h.get("cross-origin-embedder-policy"), h.get("x-frame-options")]).toEqual([null, null, "DENY"]);
  });
});

describe("a database that had passwords", () => {
  /** As INF-8 left it, at the version before the list: Ada (admin), Bea, and Cy with a temporary password; all signed in. */
  function before(dir: string) {
    mkdirSync(dir, { recursive: true });
    const db = new Database(join(dir, "web.sqlite"), { create: true, strict: true });
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db, MIGRATIONS.length - 1);
    const hash = (t: string) => new Bun.CryptoHasher("sha256").update(t).digest("hex");
    for (const [id, role, temp] of [["ada", "admin", 0], ["bea", "user", 0], ["cy", "user", 1]] as const) {
      db.query("INSERT INTO users (id, name, email, email_key, role, must_change_password, created_at) VALUES (?1, ?1, ?2, ?2, ?3, ?4, 1)").run(id, `${id}@example.com`, role, temp);
      db.query("INSERT INTO sign_in_methods (user_id, kind, secret, created_at) VALUES (?, 'password', 'hash', 1)").run(id);
      db.query("INSERT INTO sessions VALUES (?, ?, 1, ?)").run(hash(id.padEnd(43, "x")), id, Date.UTC(2031, 0, 1));
      db.query("INSERT INTO chats (id, user_id, title, incognito, created_at, updated_at) VALUES (?, ?, 'Old chat', 0, 1, 2)").run(`chat${id}`, id);
    }
    db.close();
  }
  const signedIn = (s: Site, id: string) => Object.assign(s.browser(), { cookie: `chat-session=${id.padEnd(43, "x")}` }).get("/api/session").then((r) => r.body.user?.id ?? null);

  test("still with passwords: all as it was", async () => {
    const dir = join(root, "old-1");
    before(dir);
    const s = new Site({}, dir);
    expect(await Promise.all(["ada", "bea", "cy"].map((id) => signedIn(s, id)))).toEqual(["ada", "bea", "cy"]);
    expect(s.count("allowed_people")).toBe(0);
    expect(s.app.store.db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  test("now with Google: old sessions end, who isn't listed is out, and who is gets their account", async () => {
    const dir = join(root, "old-2");
    before(dir);
    const s = new Site(GOOGLE, dir);
    expect(await Promise.all(["ada", "bea", "cy"].map((id) => signedIn(s, id)))).toEqual([null, null, null]);
    const ada = await s.as("ada@example.com");
    expect(ada.id).toBe("ada");
    expect((await ada.get("/api/admin/allowed")).body.former.map((p: any) => p.id)).toEqual(["bea", "cy"]);
    expect((await s.browser().google(await s.token(s.claims("bea@example.com")))).status).toBe(403);
    await ada.allow("bea@example.com", "cy@example.com");
    expect((await s.as("bea@example.com")).id).toBe("bea");
    const cy = await s.as("cy@example.com");
    expect([cy.id, (await cy.get("/api/chats")).status]).toEqual(["cy", 200]); // isn't asked for a password
    expect(s.app.store.db.query("SELECT user_id FROM sign_in_methods WHERE kind = 'password' ORDER BY 1").all()).toEqual([{ user_id: "ada" }, { user_id: "bea" }]); // the temporary one is gone
    // After a restart nothing changes for those who came in with Google.
    await s.stop();
    const again = new Site(GOOGLE, dir);
    expect((await Object.assign(again.browser(), { cookie: cy.cookie }).get("/api/session")).body.user.id).toBe("cy");
    // Another first admin in the config: the one before is out unless listed, and the new one is an admin.
    await again.stop();
    const third = new Site({ ...GOOGLE, first_admin_email: "bea@example.com" }, dir);
    expect((await Object.assign(third.browser(), { cookie: ada.cookie }).get("/api/session")).body.user).toBeNull();
    expect((await (await third.as("bea@example.com")).get("/api/admin/allowed")).status).toBe(200);
  });
});

describe("the command that fills the list", () => {
  const config = (dir: string) => parseConfig({ ...GOOGLE, data_dir: dir }, () => "");
  /** Runs it; returns its exit code and all it said. */
  async function run(dir: string, input: string, args: string[] = [], c = config(dir)) {
    const said: string[] = [];
    const spies = (["log", "error", "warn"] as const).map((k) => spyOn(console, k).mockImplementation((...a) => void said.push(a.join(" "))));
    try {
      return { code: await allowPeople(c, args, async () => input), said: said.join("\n") };
    } finally {
      spies.forEach((x) => x.mockRestore());
    }
  }
  const FILE = "\uFEFF# made-up people\r\nBea@example.com | Bea Example\r\n\r\ncy@example.com |\r\n  dee@example.com\r\nbea@example.com | Twice\r\n";

  test("before the first start, then again: says only how many", async () => {
    const dir = join(root, "fill", "new");
    expect(existsSync(dir)).toBe(false);
    expect(await run(dir, FILE)).toEqual({ code: 0, said: "allow-people: 3 added, 1 on the list already" });
    expect(await run(dir, FILE)).toEqual({ code: 0, said: "allow-people: 0 added, 4 on the list already" });
    const s = new Site(GOOGLE, dir);
    const ada = await s.as("ada@example.com");
    const { people } = (await ada.get("/api/admin/allowed")).body;
    expect(people.map((p: any) => [p.email, p.note, p.fromServer, p.addedBy, p.person !== null])).toEqual([
      ["ada@example.com", "", true, null, true], ["bea@example.com", "Bea Example", true, null, false], ["cy@example.com", "", true, null, false], ["dee@example.com", "", true, null, false],
    ]);
    expect((await (await s.as("bea@example.com", "")).get("/api/session")).body.user).toMatchObject({ name: "Bea Example", role: "user" });
    // Next to the running server.
    expect((await run(dir, "eli@example.com | Eli")).code).toBe(0);
    expect((await s.as("eli@example.com")).id).toBeString();
  });

  test("one wrong line: its number, nothing added, no address", async () => {
    const dir = join(root, "fill-wrong");
    for (const [text, line] of [["bea@example.com\n# x\ncy at example.com | Cy\n", 3], ["bea@example.com\r\ncy@example.com, dee@example.com\r\n", 2], ["| Bea\n", 1], [`bea@example.com | ${"x".repeat(81)}`, 1]] as const) {
      const r = await run(dir, text);
      expect(r.code).toBe(1);
      expect(r.said).toStartWith(`allow-people: Line ${line}: `);
      expect(r.said).toEndWith("Nothing was added.");
      expect(r.said).not.toContain("example.com");
    }
    for (const nothing of ["", "\n\n# x\n"]) expect((await run(dir, nothing)).code).toBe(1);
    expect(existsSync(dir)).toBe(false);
    expect((await run(dir, "bea@example.com", ["bea@example.com"])).code).toBe(1);
    expect((await run(dir, "bea@example.com", [], parseConfig({ data_dir: dir }, () => ""))).said).toContain("only a list where people sign in with Google");
  });

  test("the lines", () => {
    expect(readPeople("a@b.co|x|y\r c@d.co | \n")).toEqual([{ email: "a@b.co", note: "x|y" }, { email: "c@d.co", note: "" }]);
    expect(listedEmail("  A.b+C@Example.COM\t")).toBe("a.b+c@example.com");
  });
});
