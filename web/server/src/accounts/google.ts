// Signing in with Google (INF-12): checks the ID token that Firebase gave the browser. Google signs these tokens, and its
// public keys are enough to check one, so there is no service account and nothing secret here.
//
// The Firebase project also serves other apps, and anyone with a Google account can get a valid token from it. So a token only
// says who someone is. Whether they may come in is for the list to say (allowed.ts), always.
//
// Nothing is guessed: whatever is missing, odd or can't be checked is a no.

/** Google's keys for the ID tokens of all Firebase projects; `aud` and `iss` say which project one is for. */
const KEYS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

/** Why a token isn't accepted, as a word for the log. The person only hears that it didn't work. */
export class TokenRefused extends Error {}
/** Google's keys can't be had right now, so nothing can be checked. */
export class KeysUnreachable extends Error {}

/** Gets Google's keys; tests bring their own. */
export type FetchKeys = () => Promise<Response>;
const fromGoogle: FetchKeys = () => fetch(KEYS_URL, { signal: AbortSignal.timeout(5000), redirect: "error" });

const RSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
/** After a try that failed, the next one waits this long. */
const RETRY_MS = 5_000;
/** For a key that isn't known they are asked for again at most this often: anyone can make up key names. */
const UNKNOWN_MS = 60_000;
const [KEEP_MIN_S, KEEP_MAX_S] = [60, 86_400];

/** How long an answer may be kept. */
export function keepSeconds(h: Headers): number {
  const maxAge = Number(/(?:^|[\s,])max-age=(\d{1,9})/i.exec(h.get("cache-control") ?? "")?.[1] ?? 0);
  return Math.min(KEEP_MAX_S, Math.max(KEEP_MIN_S, maxAge - (Number(h.get("age")) || 0)));
}

export class GoogleKeys {
  private keys = new Map<string, CryptoKey>();
  private until = -Infinity;
  private asked = -Infinity;
  private loading: Promise<void> | null = null;

  /** `clock`: ms, never set back. */
  constructor(private readonly clock: () => number, private readonly get: FetchKeys = fromGoogle) {}

  /** The key with this name, or null: Google has none. Old keys aren't used past their time, also when there are no new ones. */
  async key(kid: string): Promise<CryptoKey | null> {
    const now = this.clock();
    const fresh = now < this.until;
    const known = fresh ? this.keys.get(kid) : undefined;
    if (known) return known;
    if (!this.loading) {
      if (fresh && now < this.asked + UNKNOWN_MS) return null;
      if (!fresh && now < this.asked + RETRY_MS) throw new KeysUnreachable();
      this.asked = now;
      this.loading = this.load().finally(() => (this.loading = null));
    }
    await this.loading;
    return this.keys.get(kid) ?? null;
  }

  private async load() {
    try {
      const res = await this.get();
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const { keys } = (await res.json()) as { keys?: unknown };
      const next = new Map<string, CryptoKey>();
      for (const k of Array.isArray(keys) ? (keys as Array<Record<"kid" | "kty" | "alg" | "use" | "n" | "e", string | undefined>>) : []) {
        if (typeof k?.kid !== "string" || !k.kid || k.kty !== "RSA" || (k.alg ?? "RS256") !== "RS256" || (k.use ?? "sig") !== "sig") continue;
        const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: k.n, e: k.e }, RSA, false, ["verify"]);
        if ((key.algorithm as { modulusLength?: number }).modulusLength! >= 2048) next.set(k.kid, key);
      }
      if (next.size === 0) throw new Error("no keys in the answer");
      this.keys = next;
      this.until = this.clock() + keepSeconds(res.headers) * 1000;
    } catch (err) {
      console.warn("google sign-in: can't get Google's keys:", (err as Error).message);
      throw new KeysUnreachable();
    }
  }
}

/** Who a token is about. */
export interface GooglePerson {
  /** As in the token. */
  email: string;
  /** Their Google account's own id. It stays the same for good, unlike an address. */
  google: string;
  name: string;
}

const MAX_TOKEN = 8192;
/** How far the clocks here and at Google may be apart. */
const LEEWAY_S = 30;
/** Someone has to have signed in just now: a token that was lying around somewhere isn't enough. */
const RECENT_S = 5 * 60;

function parts(token: unknown): { header: string; payload: string; signature: string } {
  const m = typeof token === "string" && token.length <= MAX_TOKEN ? /^([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(token) : null;
  if (!m) throw new TokenRefused("not-a-token");
  return { header: m[1]!, payload: m[2]!, signature: m[3]! };
}
function object(part: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // as below
  }
  throw new TokenRefused("not-a-token");
}

/** The email a token names, before anything is checked: only good for counting tries. */
export function claimedEmail(token: unknown): string {
  try {
    const { email } = object(parts(token).payload);
    return typeof email === "string" ? email.slice(0, 254) : "";
  } catch {
    return "";
  }
}

/** Throws TokenRefused, or KeysUnreachable. `now`: ms, the time of day. */
export async function checkToken(token: unknown, projectId: string, keys: Pick<GoogleKeys, "key">, now: () => number): Promise<GooglePerson> {
  const refuse = (why: string): never => {
    throw new TokenRefused(why);
  };
  const p = parts(token);
  const head = object(p.header);
  // The one algorithm, by its name here: what a token says about itself picks nothing. (HS256 with the public key as its
  // secret, and "none", are the classic tricks.)
  if (head.alg !== "RS256" || head.crit !== undefined) refuse("algorithm");
  if (typeof head.kid !== "string" || !head.kid || head.kid.length > 200) refuse("key");
  const key = (await keys.key(head.kid as string)) ?? refuse("key");
  if (!(await crypto.subtle.verify(RSA, key, Buffer.from(p.signature, "base64url"), Buffer.from(`${p.header}.${p.payload}`)))) refuse("signature");

  const c = object(p.payload);
  if (c.aud !== projectId || c.iss !== `https://securetoken.google.com/${projectId}`) refuse("project");
  const s = now() / 1000;
  const time = (v: unknown, why: string): number => (typeof v === "number" && Number.isFinite(v) ? v : refuse(why));
  if (time(c.exp, "exp") <= s - LEEWAY_S) refuse("expired");
  if (time(c.iat, "iat") > s + LEEWAY_S) refuse("iat");
  const at = time(c.auth_time, "auth_time");
  if (at > s + LEEWAY_S || at < s - RECENT_S - LEEWAY_S) refuse("auth_time");
  if (typeof c.sub !== "string" || !c.sub) refuse("sub");

  const f = (c.firebase ?? {}) as { sign_in_provider?: unknown; tenant?: unknown; identities?: Record<string, unknown> };
  // Other ways into the same project (a password, a link by email) prove less, and a tenant has rules of its own.
  if (f.sign_in_provider !== "google.com" || f.tenant !== undefined) refuse("provider");
  // Someone can change the address of their Firebase account, but it's verified only when they can read the mail sent there.
  if (typeof c.email !== "string" || !c.email || c.email_verified !== true) refuse("email");
  const ids = f.identities?.["google.com"];
  if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== "string" || !ids[0]) refuse("identity");
  return { email: c.email as string, google: (ids as string[])[0]!, name: typeof c.name === "string" ? c.name : "" };
}
