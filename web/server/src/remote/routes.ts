// The Code page's part of the API, and what a key can do besides the WebSocket. Each route finds the row by who asks, here
// (`own`) and nowhere else: a session of someone else and one that never was give the same 404, to admins too.

import { type Call, HttpError, json, type Me, readJson, type Route, signedIn, withKey } from "../http.ts";
import { ApiError } from "../outside/errors.ts";
import { RateLimit } from "../shares/limit.ts";
import { id as idOf, sessionName } from "./check.ts";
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
  permission: "Replies are off on this computer.",
  there: "Part of this question is only shown on the computer. Answer it there.",
  answered: "This question isn't open any more.",
  empty: "The message is empty.",
  long: "The message is too long.",
  model: "No model is chosen in pi. Choose one there first.",
  busy: "Too many messages are waiting in pi already. Try again in a moment.",
  unknown: "This command isn't there any more.",
  inpi: "This command only works in pi itself, on the computer.",
  small: "There isn't enough in this conversation to summarize yet.",
  making: "pi is summarizing the conversation already.",
  level: "The model doesn't have this thinking level.",
  nomodel: "pi doesn't have this model.",
  nokey: "pi has no key for this model.",
  noname: "Write the new name after /name.",
  failed: "pi couldn't do this. Look at it on the computer.",
  stays: "It couldn't be stopped. Look at it on the computer.",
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

  /** A command in the background, by the name that pi gave it. */
  function program(v: unknown): string {
    const name = idOf(v, 40);
    if (name === undefined) throw new HttpError(400, "unknown command");
    return name;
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
    return json({ ok: true, ran: o.ran || undefined });
  }

  const words = (raw: unknown, what: string): string => {
    if (typeof raw !== "string" || !raw.trim()) throw new HttpError(400, `empty ${what}`);
    if (raw.length > MAX_SEND) throw new HttpError(413, `${what} too long`);
    return raw;
  };

  const post = (path: string, run: (c: Call, me: Me) => Promise<Response>) => signedIn("POST", `/api/remote/:id/${path}`, run, true);
  return [
    signedIn("GET", "/api/remote", (_c, me) => json({ ...hub.list(me.user.id), max: MAX_LIVE })),
    signedIn("GET", "/api/remote/stream", (c, me) => stream(c, me, (closed) => hub.follow(me.user.id, closed))),
    signedIn("GET", "/api/remote/:id/stream", (c, me) => {
      const row = own(c, me);
      return stream(c, me, (closed) => hub.open(row, me.session, closed));
    }),
    signedIn("GET", "/api/remote/:id/output", (c, me) => {
      const row = own(c, me);
      const name = program(c.url.searchParams.get("program"));
      if (hub.isLive(row) && !hub.can(row, "programs")) throw new HttpError(409, WHY.unknown!);
      return stream(c, me, (closed) => {
        const out = hub.look(row, name, closed);
        if (out !== "many") return out;
        closed();
        throw new HttpError(429, "The output of too many commands is open. Close some of it first.", undefined, { "Retry-After": "5" });
      });
    }),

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
    post("end", async (c, me) => {
      const { row, body } = await sent(c, me);
      const name = program(body.program);
      if (!hub.can(row, "programs")) throw new HttpError(409, WHY.unknown!);
      return answer(await hub.command(row, { t: "end", program: name })); // once it has ended
    }),
    post("name", async (c, me) => {
      const { row, body } = await sent(c, me);
      const name = sessionName(body.name);
      if (!name) throw new HttpError(400, "empty name");
      if (!hub.can(row, "name")) throw new HttpError(409, `To rename it from here, update HIC on ${row.device_name}: run the command in Settings > API keys there again.`);
      return answer(await hub.command(row, { t: "name", text: name })); // the row follows, once pi calls it that
    }),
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
