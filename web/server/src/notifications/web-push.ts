// Web Push: a message to a browser goes over a service of the browser's maker, which can't read it. How it's encrypted is RFC 8291
// (with RFC 8188 below it), how we say who we are RFC 8292, and how it's sent RFC 8030.

import { createCipheriv, createECDH, createPrivateKey, type ECDH, generateKeyPairSync, hkdfSync, type KeyObject, randomBytes, sign } from "node:crypto";

const CURVE = "prime256v1"; // P-256
const b64 = (b: Uint8Array | string) => Buffer.from(b).toString("base64url");

/** Where a browser gets its messages, with its keys (base64url). */
export interface Subscription { endpoint: string; p256dh: string; auth: string }

/** The services of the browsers there are: Chrome and those made from it, Firefox, Safari, Edge. */
const HOSTS = /^(fcm\.googleapis\.com|web\.push\.apple\.com|([a-z0-9-]+\.)+(push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com))$/;

/** The address as we call it, or null. A browser says it, so it can be anything: only these services are ever called. */
export function endpointOf(v: unknown): string | null {
  const u = typeof v === "string" && v.length <= 2048 ? URL.parse(v) : null;
  // (`port` is empty for 443.)
  return u && u.protocol === "https:" && u.port === "" && !u.username && !u.password && !u.hash && HOSTS.test(u.hostname) ? u.href : null;
}

/** Whether these are a browser's keys: a point of the curve, and 16 bytes. */
export function areKeys(p256dh: unknown, auth: unknown): boolean {
  if (typeof p256dh !== "string" || typeof auth !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return false;
  const point = Buffer.from(p256dh, "base64url");
  try {
    fresh().computeSecret(point);
    return point[0] === 4;
  } catch {
    return false;
  }
}

function fresh(): ECDH {
  const e = createECDH(CURVE);
  e.generateKeys();
  return e;
}

const RECORD = 4096;
const hkdf = (secret: Uint8Array, salt: Uint8Array, info: Uint8Array | string, length: number) => Buffer.from(hkdfSync("sha256", secret, salt, info, length));

/** The body for this browser: the salt, our key for this one message, and the text in one record. `own`, `salt`: only for tests. */
export function encrypt(text: string, to: Pick<Subscription, "p256dh" | "auth">, own = fresh(), salt: Uint8Array = randomBytes(16)): Buffer<ArrayBuffer> {
  const [theirs, ours] = [Buffer.from(to.p256dh, "base64url"), own.getPublicKey()];
  const secret = hkdf(own.computeSecret(theirs), Buffer.from(to.auth, "base64url"), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours]), 32);
  const c = createCipheriv("aes-128-gcm", hkdf(secret, salt, "Content-Encoding: aes128gcm\0", 16), hkdf(secret, salt, "Content-Encoding: nonce\0", 12));
  const head = Buffer.alloc(5);
  head.writeUInt32BE(RECORD, 0);
  head[4] = ours.length;
  // 2: this is the last record.
  return Buffer.concat([salt, head, ours, c.update(text, "utf8"), c.update(Buffer.from([2])), c.final(), c.getAuthTag()]);
}

/** This server's key pair: a browser takes messages only from who has the private half (VAPID). */
export interface PushKey { public: string; private: string }

export function newPushKey(): PushKey {
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  return { public: b64(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")])), private: jwk.d! };
}

/** The key as it signs. */
export function signing({ public: pub, private: d }: PushKey): KeyObject {
  const point = Buffer.from(pub, "base64url");
  return createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d, x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) } });
}

/** At most 24 hours are allowed, and clocks differ. */
const VALID_S = 12 * 3600;

/** The header that says who we are. `site`: our own https address, for the service's people to find us; null: we have none. */
export function authorization(endpoint: string, key: { public: string; signs: KeyObject }, site: string | null, now: number): string {
  const said = `${b64(JSON.stringify({ typ: "JWT", alg: "ES256" }))}.${b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + VALID_S, ...(site ? { sub: site } : {}) }))}`;
  return `vapid t=${said}.${b64(sign("sha256", Buffer.from(said), { key: key.signs, dsaEncoding: "ieee-p1363" }))}, k=${key.public}`;
}
