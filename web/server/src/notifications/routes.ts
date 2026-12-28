// The pages' and the programs' part of notifications (docs/notifications.md). Only one's own devices are ever found.

import { type Call, HttpError, json, type Me, readText, type Route, signedIn, withKey } from "../http.ts";
import type { KeyRow } from "../keys/store.ts";
import { ApiError, bad } from "../outside/errors.ts";
import { id as idOf, isObject, line } from "../remote/check.ts";
import { deviceId, type RemoteRow, type RemoteRows } from "../remote/rows.ts";
import { RateLimit } from "../shares/limit.ts";
import { type Notifications, pathOf } from "./notifications.ts";
import { type Kind, kindsFor, MAX_DEVICES, type NotificationStore, type Wanted } from "./store.ts";
import { areKeys, endpointOf } from "./web-push.ts";

export interface NotificationRouteDeps {
  notifications: Notifications;
  store: NotificationStore;
  /** ms, never set back. */
  clock: () => number;
}

/** Those that this person can have. A program with a key is told of none that are only for admins: it isn't one. */
const shown = ({ kinds, names }: Wanted, admin: boolean) => ({ kinds: Object.fromEntries(kindsFor(admin).map((k) => [k, kinds[k]])), names });

const GONE = "This device isn't here any more.";

export function notificationRoutes({ notifications, store, clock }: NotificationRouteDeps): Route[] {
  const tests = new RateLimit(5, 0.2, clock);
  const says = new RateLimit(60, 2, clock);
  const slowly = (limit: RateLimit, me: Me) => {
    const wait = limit.take(me.user.id);
    if (wait > 0) throw new HttpError(429, "Too many requests. Try again in a moment.", undefined, { "Retry-After": String(wait) });
  };
  const own = (c: Call, me: Me) => {
    const d = store.device(me.user.id, c.params.id!);
    if (!d) throw new HttpError(404, GONE);
    return d;
  };
  const view = (me: Me) => json({
    key: notifications.publicKey, ...shown(store.wanted(me.user.id), me.user.role === "admin"),
    devices: store.devices(me.user.id).map((d) => ({ id: d.id, name: d.name, added: d.added, last_ok: d.last_ok, here: d.login === me.session })),
  });

  return [
    signedIn("GET", "/api/notifications", (_c, me) => view(me)),
    signedIn("PATCH", "/api/notifications", (c, me) => {
      const { kinds = {}, names } = c.body;
      if (!isObject(kinds) || !Object.entries(kinds).every(([k, on]) => kindsFor(me.user.role === "admin").includes(k as Kind) && typeof on === "boolean") || (names !== undefined && typeof names !== "boolean")) throw new HttpError(400, "unknown setting");
      const now = store.wanted(me.user.id);
      store.want(me.user.id, { kinds: { ...now.kinds, ...kinds }, names: names ?? now.names });
      return view(me);
    }),
    signedIn("POST", "/api/notifications/devices", (c, me) => {
      const endpoint = endpointOf(c.body.endpoint);
      const { p256dh, auth } = isObject(c.body.keys) ? c.body.keys : {};
      if (!endpoint || !areKeys(p256dh, auth)) throw new HttpError(400, "HIC can't send notifications to this browser.");
      if (!store.add(me.user.id, me.session, { endpoint, p256dh: p256dh as string, auth: auth as string }, line(c.body.name, 60) || "Browser")) throw new HttpError(409, `You have notifications on ${MAX_DEVICES} devices already. Remove one first.`);
      return view(me);
    }),
    signedIn("DELETE", "/api/notifications/devices/:id", (c, me) => {
      store.remove(me.user.id, own(c, me).id);
      return view(me);
    }),
    signedIn("POST", "/api/notifications/devices/:id/test", async (c, me) => {
      const device = own(c, me);
      slowly(tests, me);
      const went = await notifications.test(device);
      if (went === "gone") throw new HttpError(409, "This device doesn't take notifications any more. Turn them on there again.");
      if (went === "failed") throw new HttpError(409, "The notification couldn't be sent. Try again in a moment.");
      return json({ sent: true });
    }),
    // What this page shows. `page`: which tab it is, as they all have the same login.
    signedIn("POST", "/api/notifications/seen", (c, me) => {
      slowly(says, me);
      const { path, visible, page = "" } = c.body;
      if (typeof path !== "string" || !path.startsWith("/") || path.length > 2000 || typeof visible !== "boolean" || typeof page !== "string" || !/^[\w-]{0,40}$/.test(page)) throw new HttpError(400, "unknown page");
      // (Only a session's path is ever asked for, and those are short.)
      notifications.seen.says(me.user.id, `${me.session} ${page}`, visible && path.length <= 200 ? path : null);
      return json({ ok: true });
    }),
  ];
}

// ---- programs with a key ----

export const MESSAGES = { chars: 200, few: 10, fewMs: 10 * 60_000, day: 60, dayMs: 24 * 60 * 60_000 };

export interface NotificationKeyDeps extends NotificationRouteDeps {
  rows: RemoteRows;
  /** Whether a session is shared right now. */
  live(row: RemoteRow): boolean;
  /** Why a key doesn't work any more, or null. */
  refused(keyId: string): string | null;
}

export function notificationKeyRoutes({ notifications, store, rows, live, clock, refused }: NotificationKeyDeps): Route[] {
  const asks = new RateLimit(60, 2, clock);
  const answer = (body: object) => Response.json(body, { headers: { "Cache-Control": "no-store" } });
  const mayAsk = (key: KeyRow) => {
    const wait = asks.take(key.user_id);
    if (wait > 0) throw new ApiError(429, "too_many_requests", "Too many requests. Try again in a moment.", null, wait);
  };

  /** When each person's last ones were sent. */
  const sent = new Map<string, number[]>();
  /** Counts one more. An agent that goes wrong shouldn't ring someone's phone all night. */
  function count(user: string) {
    const now = clock();
    const times = (sent.get(user) ?? []).filter((t) => now - t < MESSAGES.dayMs);
    const few = times.filter((t) => now - t < MESSAGES.fewMs);
    // The first of those that count has to be old enough.
    const wait = Math.max(few.length >= MESSAGES.few ? few[0]! + MESSAGES.fewMs - now : 0, times.length >= MESSAGES.day ? times[0]! + MESSAGES.dayMs - now : 0);
    if (wait > 0) throw new ApiError(429, "too_many_notifications", `This person got too many notifications already: ${MESSAGES.few} in 10 minutes and ${MESSAGES.day} a day are allowed.`, null, Math.ceil(wait / 1000));
    sent.set(user, [...times, now]);
  }

  async function read(c: Call, key: KeyRow): Promise<{ message: string; anyway: boolean; session: { id: string; device: string } | null }> {
    const text = await readText(c.req, 16 * 1024);
    const why = refused(key.id); // the body can take a while
    if (why !== null) throw new ApiError(401, "invalid_api_key", why);
    if (text === null) throw new ApiError(413, "too_large", "This is too large for a notification.");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ApiError(400, "invalid_json", "The body isn't valid JSON.");
    }
    if (!isObject(body)) throw new ApiError(400, "invalid_json", "The body has to be a JSON object.");
    const message = line(body.message, 16 * 1024);
    if (!message || [...message].length > MESSAGES.chars) throw bad("message", `message is needed: one line of at most ${MESSAGES.chars} characters.`);
    const anyway = body.anyway === true;
    if (body.session === undefined || body.session === null) return { message, anyway, session: null };
    const [id, device] = isObject(body.session) ? [idOf(body.session.id), idOf(body.session.device)] : [];
    if (id === undefined || device === undefined) throw bad("session", "session needs an id and a device.");
    return { message, anyway, session: { id, device } };
  }

  return [
    withKey("GET", "/v1/notifications", (_c, key) => {
      mayAsk(key);
      const why = notifications.why(key.user_id, "pi_message");
      return answer({ devices: store.devices(key.user_id).length, ...shown(store.wanted(key.user_id), false), can_send: why === null, why });
    }),
    withKey("POST", "/v1/notifications", async (c, key) => {
      mayAsk(key);
      const { message, anyway, session } = await read(c, key);
      const user = key.user_id;
      const row = session && rows.find(user, deviceId(user, session.device), session.id);
      // `anyway`: also when they look at the session. What they turned off stays off.
      const why = notifications.why(user, "pi_message", !anyway && row && live(row) ? pathOf(row.id) : null);
      if (why) return answer({ sent: false, why });
      count(user);
      // (Of a session that was never shared, a name that says nothing about it.)
      const devices = await notifications.message(user, message, row?.id ?? null, session ? deviceId(user, `${session.device} ${session.id}`).slice(0, 16) : key.id);
      return answer(devices ? { sent: true, devices } : { sent: false, why: "failed" });
    }),
  ];
}
