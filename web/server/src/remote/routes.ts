// The Code page's part of the API, and what a key can do besides the WebSocket. Each route finds the row by who asks, here
// (`own`) and nowhere else: a session of someone else and one that never was give the same 404, to admins too.

import { Throttle } from "../accounts/throttle.ts";
import { type Call, HttpError, json, type Me, readJson, type Route, signedIn, withKey } from "../http.ts";
import { ApiError } from "../outside/errors.ts";
import { RateLimit } from "../shares/limit.ts";
import { id as idOf } from "./check.ts";
import type { Hub, Outcome } from "./hub.ts";
import { MAX_LIVE, MAX_SEND } from "./limits.ts";
import type { Outbox } from "./outbox.ts";
import { deviceId, type RemoteRow, type RemoteRows } from "./rows.ts";

/** Where pi opens its WebSocket. */
export const REMOTE_PATH = "/v1/remote";
const MAX_BODY = 512 * 1024;

const OFFLINE = "This session isn't connected right now.";
/** Why pi refused. Only these are known: what a computer writes there isn't shown as ours. */
const WHY: Record<string, string> = {
  permission: "This computer hasn't allowed replies from here.",
  there: "Part of this question is only shown on the computer. Answer it there.",
  answered: "This question isn't open any more.",
  empty: "The message is empty.",
  long: "The message is too long.",
  model: "No model is chosen in pi. Choose one there first.",
  busy: "Too many messages are waiting in pi already. Try again in a moment.",
};
const BROKE_OFF = "The connection to the computer broke off. This may not have arrived.";

export interface RemoteDeps {
  hub: Hub;
  rows: RemoteRows;
  /** ms, never set back. */
  clock: () => number;
  /** A stream begins, which `close` ends when the person's session is over; throws when they have too many. Returns what to call
   * when it has ended. */
  follow(me: Me, close: () => void): () => void;
}

export function remoteRoutes({ hub, rows, clock, follow }: RemoteDeps): Route[] {
  const opens = new RateLimit(60, 1, clock);
  /** Wrong codes, by person and computer. pi counts too and decides; this also holds when it doesn't. */
  const codes = new Throttle(clock);
  const pauses = new Map<string, number>();

  /** The person's own session from the path, else 404. */
  function own(c: Call, me: Me): RemoteRow {
    const row = rows.get(me.user.id, c.params.id!);
    if (!row) throw new HttpError(404, "This session isn't here any more.");
    return row;
  }

  function stream(c: Call, me: Me, open: (closed: () => void) => Outbox | null): Response {
    const wait = opens.take(me.user.id);
    if (wait > 0) throw new HttpError(429, "Too many requests. Try again in a moment.", undefined, { "Retry-After": String(wait) });
    let out: Outbox | null = null;
    const over = follow(me, () => out?.close());
    out = open(over);
    if (!out) {
      over();
      throw new HttpError(409, OFFLINE);
    }
    c.server.timeout(c.req, 0); // it may be quiet for as long as it takes
    return out.response();
  }

  /** What was sent, and the session it's for, both looked at once the body is here: until then anything can have changed. */
  async function sent(c: Call, me: Me, replies = true): Promise<{ row: RemoteRow; body: Record<string, unknown> }> {
    own(c, me);
    const body = await readJson(c.req, MAX_BODY);
    me.check();
    const row = own(c, me);
    if (!hub.isLive(row)) throw new HttpError(409, OFFLINE);
    if (replies && !hub.allows(row)) throw new HttpError(403, WHY.permission!);
    return { row, body };
  }

  function answer(o: Outcome): Response {
    if (o === "lost") throw new HttpError(409, BROKE_OFF);
    if (o === "late") throw new HttpError(504, "The computer didn't answer. This may not have arrived.");
    if (o === "many") throw new HttpError(429, "Too much is on its way to this session. Wait a moment.", undefined, { "Retry-After": "2" });
    if (!o.ok) {
      const why = o.why !== undefined && Object.hasOwn(WHY, o.why) ? WHY[o.why]! : "pi didn't take this.";
      throw new HttpError(o.why === "permission" ? 403 : 409, why);
    }
    return json({ ok: true });
  }

  const words = (raw: unknown, what: string): string => {
    if (typeof raw !== "string" || !raw.trim()) throw new HttpError(400, `empty ${what}`);
    if (raw.length > MAX_SEND) throw new HttpError(413, `${what} too long`);
    return raw;
  };

  async function code(c: Call, me: Me): Promise<Response> {
    const { row, body } = await sent(c, me, false);
    const given = typeof body.code === "string" ? body.code.trim() : "";
    if (!/^[0-9A-Za-z -]{1,20}$/.test(given)) throw new HttpError(400, "Type the code that pi shows.", "code");
    const of = JSON.stringify([me.user.id, row.device_id]);
    const t = codes.begin(of, me.user.id);
    const wait = Math.max(t.waitMs, (pauses.get(of) ?? 0) - clock());
    if (wait > 0 || !("passed" in t)) {
      if ("undo" in t) t.undo();
      const s = Math.ceil(wait / 1000);
      throw new HttpError(429, `Too many wrong codes. Try again in ${s < 90 ? `${s} second${s === 1 ? "" : "s"}` : `${Math.ceil(s / 60)} minutes`}.`, "code", { "Retry-After": String(s) });
    }
    pauses.delete(of);
    const asked = hub.pair(row, me.session, given);
    if (typeof asked === "string") {
      t.undo();
      throw new HttpError(409, asked === "none" ? "Open the session first." : "Another code is being checked.");
    }
    const p = await asked;
    if (!p) throw new HttpError(504, BROKE_OFF);
    if (p.ok) t.passed();
    else if (p.wait) {
      pauses.set(of, clock() + p.wait * 1000);
      if (pauses.size > 10_000) pauses.delete(pauses.keys().next().value!);
    }
    return json(p);
  }

  const post = (path: string, run: (c: Call, me: Me) => Promise<Response>) => signedIn("POST", `/api/remote/:id/${path}`, run, true);
  return [
    signedIn("GET", "/api/remote", (_c, me) => json({ ...hub.list(me.user.id), max: MAX_LIVE })),
    signedIn("GET", "/api/remote/stream", (c, me) => stream(c, me, (closed) => hub.follow(me.user.id, closed))),
    signedIn("GET", "/api/remote/:id/stream", (c, me) => {
      const row = own(c, me);
      return stream(c, me, (closed) => hub.open(row, me.session, closed));
    }),

    post("code", code),
    post("send", async (c, me) => {
      const { row, body } = await sent(c, me);
      return answer(await hub.command(row, { t: "send", text: words(body.text, "message") }));
    }),
    post("answer", async (c, me) => {
      const { row, body } = await sent(c, me);
      const item = idOf(body.item);
      if (item === undefined) throw new HttpError(400, "unknown question");
      if (hub.onlyThere(row, item)) throw new HttpError(409, WHY.there!);
      const { choice } = body;
      if (choice === undefined) return answer(await hub.command(row, { t: "answer", item, text: words(body.text, "answer") }));
      if (!Number.isInteger(choice) || (choice as number) < 0 || (choice as number) > 1000) throw new HttpError(400, "unknown choice");
      return answer(await hub.command(row, { t: "answer", item, choice }));
    }),
    post("stop", async (c, me) => answer(await hub.command((await sent(c, me)).row, { t: "stop" }))),
    post("off", async (c, me) => {
      await hub.off((await sent(c, me, false)).row);
      return json({ ok: true });
    }),

    signedIn("DELETE", "/api/remote/:id", (c, me) => {
      const row = own(c, me);
      if (hub.isLive(row)) throw new HttpError(409, "This session is live. Stop sharing it first.");
      hub.remove(me.user.id, [row]);
      return json({ ok: true });
    }),
    signedIn("DELETE", "/api/remote/devices/:id", (c, me) => {
      const all = rows.ofDevice(me.user.id, c.params.id!);
      if (!all.length) throw new HttpError(404, "This computer isn't here any more.");
      hub.remove(me.user.id, all.filter((r) => !hub.isLive(r)));
      return json({ ok: true });
    }),
  ];
}

/** HIC is removed from a computer: its sessions end and its rows go. The same answer when there were none. */
export const remoteKeyRoutes = ({ hub, rows }: Pick<RemoteDeps, "hub" | "rows">): Route[] => [
  withKey("DELETE", `${REMOTE_PATH}/device`, (c, key) => {
    const id = idOf(c.url.searchParams.get("id"));
    if (id === undefined) throw new ApiError(400, "missing_required_parameter", "Say which computer with ?id=.", "id");
    const device = deviceId(key.user_id, id);
    hub.remove(key.user_id, rows.ofDevice(key.user_id, device));
    rows.forget(key.user_id, device);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  }),
];
