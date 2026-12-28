// The Code page's part of the API, and what a key can do besides the WebSocket. Each route finds the row by who asks, here
// (`own`) and nowhere else: a session of someone else and one that never was give the same 404, to admins too.

import { type Call, HttpError, json, type Me, readJson, type Route, signedIn, withKey } from "../http.ts";
import { ApiError } from "../outside/errors.ts";
import { RateLimit } from "../shares/limit.ts";
import { newId } from "../db.ts";
import { id as idOf, isPath, type Part, sessionName } from "./check.ts";
import { type Attached, type Carry, pictureType } from "./carry.ts";
import { saveAs } from "../range.ts";
import type { Hub, Outcome, Seen } from "./hub.ts";
import { FILES, MAX_LIVE, MAX_SEND, MAX_WORDS, OPEN } from "./limits.ts";
import type { Outbox } from "./outbox.ts";
import { deviceId, type RemoteRow, type RemoteRows } from "./rows.ts";

/** Where pi opens its WebSocket. */
export const REMOTE_PATH = "/v1/remote";
const MAX_BODY = 512 * 1024;
/** Of a file that is saved or played; pi gives no more at once. */
const PIECE = 4 * 1024 * 1024;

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
  atwork: "pi is still working. Try again when it's done, or stop it first.",
  small: "There isn't enough in this conversation to summarize yet.",
  making: "pi is summarizing the conversation already.",
  level: "The model doesn't have this thinking level.",
  nomodel: "pi doesn't have this model.",
  nokey: "pi has no key for this model.",
  noname: "Write the new name after /name.",
  failed: "pi couldn't do this. Look at it on the computer.",
  files: "The computer couldn't fetch the files. Try again.",
  disk: "The files couldn't be saved on the computer.",
  plain: "Files can't go along with this command. Send them with a message.",
  missing: "This file isn't there any more.",
  outside: "Only files in the session's folder can be shown.",
  secret: "This file isn't shown, as it may hold passwords or keys.",
  denied: "pi may not read this file.",
  large: "This picture is too large to show here.",
  other: "This isn't a picture.",
  stays: "It couldn't be stopped. Look at it on the computer.",
  over: "This subagent takes no messages any more, or is being stopped.",
  full: "Too many subagents are at work or wait for their turn. Try again when one is done.",
  many: "This subagent hasn't read your last messages yet. Try again in a moment.",
};
const NO_HELPER = "This subagent isn't there any more.";
const NO_JOB = "This job isn't there any more.";
const BROKE_OFF = "The connection to the computer broke off. This may not have arrived.";

export interface RemoteDeps {
  hub: Hub;
  carry: Carry;
  rows: RemoteRows;
  /** ms, never set back. */
  clock: () => number;
  /** A stream begins, which `close` ends when the person's session is over; throws when they have too many. Returns what to call
   * when it has ended. */
  follow(me: Me, close: () => void): () => void;
}

export function remoteRoutes({ hub, carry, rows, clock, follow }: RemoteDeps): Route[] {
  const opens = new RateLimit(60, 1, clock);
  /** Folders that are opened or closed in a tree, and searches. */
  const clicks = new RateLimit(100, 10, clock);

  /** The person's own session from the path, else 404. */
  function own(c: Call, me: Me): RemoteRow {
    const row = rows.get(me.user.id, c.params.id!);
    if (!row) throw new HttpError(404, "This session isn't here any more.");
    return row;
  }

  function slowly(limit: RateLimit, me: Me) {
    const wait = limit.take(me.user.id);
    if (wait > 0) throw new HttpError(429, "Too many requests. Try again in a moment.", undefined, { "Retry-After": String(wait) });
  }
  function stream(c: Call, me: Me, open: (closed: () => void) => Outbox | null): Response {
    slowly(opens, me);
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

  /** A command in the background or a helper, by the name that pi gave it. */
  function program(v: unknown, what = "command"): string {
    const name = idOf(v, 40);
    if (name === undefined) throw new HttpError(400, `unknown ${what}`);
    return name;
  }

  /** A path in the session's folder; "" is that folder. pi decides where it leads (remote/pi/hic-core/src/browse.ts). */
  function pathOf(c: Call): string {
    const path = c.url.searchParams.get("path");
    if (path === null || path.length > 2000 || /\p{C}/u.test(path)) throw new HttpError(400, "unknown path");
    return path;
  }
  function nth(c: Call): number {
    const n = Number(c.url.searchParams.get("n") ?? 0);
    if (!Number.isInteger(n) || n < 0 || n > 999) throw new HttpError(400, "unknown picture");
    return n;
  }
  function look(c: Call, me: Me, row: RemoteRow, what: Seen): Response {
    return stream(c, me, (closed) => {
      const out = hub.look(row, what, closed);
      if (out !== "many") return out;
      closed();
      throw new HttpError(429, "Too many commands, subagents and files of this session are open. Close some of them first.", undefined, { "Retry-After": "5" });
    });
  }
  const mayBrowse = (row: RemoteRow) => {
    if (hub.isLive(row) && !hub.can(row, "browse")) throw new HttpError(409, `To see files from here, update HIC on ${row.device_name}: run the command in Settings > API keys there again, then type /reload in pi.`);
  };

  /** 501 tells the page to do without: it can look at single folders (web/ui/src/remote/tree.ts). */
  const mayFollow = (row: RemoteRow) => {
    mayBrowse(row);
    if (hub.isLive(row) && !hub.can(row, "tree")) throw new HttpError(501, `To find files from here, update HIC on ${row.device_name}: run the command in Settings > API keys there again, then type /reload in pi.`);
  };

  /** What was sent, and the session it's for, both looked at once the body is here: until then anything can have changed. */
  async function sent<B = Record<string, unknown>>(c: Call, me: Me, replies = true, read = () => readJson(c.req, MAX_BODY) as Promise<B>): Promise<{ row: RemoteRow; body: B }> {
    own(c, me);
    const body = await read();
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
  function answerOfHelper(o: Outcome, gone = NO_HELPER): Response {
    if (typeof o === "object" && !o.ok && o.why === "unknown") throw new HttpError(409, gone);
    return answer(o);
  }

  const words = (raw: unknown, what: string): string => {
    if (typeof raw !== "string" || !raw.trim()) throw new HttpError(400, `empty ${what}`);
    if (raw.length > MAX_SEND) throw new HttpError(413, `${what} too long`);
    return raw;
  };

  const most = `${FILES.message / 1024 / 1024} MB`;
  /** A message with files: a form with `text` and each `file`. They are kept until pi has them, and no longer. */
  async function withFiles(c: Call, me: Me): Promise<Response> {
    const row = own(c, me);
    if (!hub.isLive(row)) throw new HttpError(409, OFFLINE);
    if (!hub.can(row, "files")) throw new HttpError(409, `To send files from here, update HIC on ${row.device_name}: run the command in Settings > API keys there again, then type /reload in pi.`);
    const size = Number(c.req.headers.get("content-length") ?? "0");
    if (!size) throw new HttpError(411, "say how long it is");
    if (size > FILES.message + MAX_BODY) throw new HttpError(413, `The files are too large: a message can have ${most}.`);
    const leave = carry.room(me.user.id, size);
    if (!leave) throw new HttpError(429, "Too many files are on their way already. Try again in a moment.", undefined, { "Retry-After": "5" });
    let held: Awaited<ReturnType<Carry["hold"]>> = [];
    try {
      const { row, body } = await sent(c, me, true, () => c.req.formData().catch(() => { throw new HttpError(400, "This didn't arrive whole. Try again."); }));
      const files = body.getAll("file").flatMap((f) => (typeof f === "string" ? [] : [f as Attached]));
      const text = body.get("text") ?? "";
      if (typeof text !== "string" || !files.length) throw new HttpError(400, "send a form with a text and files");
      if (text.length > MAX_SEND) throw new HttpError(413, "message too long");
      if (files.length > FILES.count) throw new HttpError(413, `A message can have ${FILES.count} files.`);
      if (files.some((f) => !f.size)) throw new HttpError(400, "One of the files is empty.");
      if (files.reduce((n, f) => n + f.size, 0) > FILES.message) throw new HttpError(413, `The files are too large: a message can have ${most}.`);
      held = await carry.hold(me.user.id, files);
      me.check();
      return answer(await hub.command(row, { t: "send", text, files: held }));
    } finally {
      carry.drop(held);
      leave();
    }
  }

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
      return look(c, me, row, { program: name });
    }),
    // What a helper does.
    signedIn("GET", "/api/remote/:id/agent", (c, me) => {
      const row = own(c, me);
      const agent = program(c.url.searchParams.get("agent"), "helper");
      if (hub.isLive(row) && !hub.can(row, "agents")) throw new HttpError(409, NO_HELPER);
      return look(c, me, row, { agent });
    }),
    signedIn("GET", "/api/remote/:id/file", (c, me) => {
      const row = own(c, me);
      const path = pathOf(c);
      mayBrowse(row);
      return look(c, me, row, { path });
    }),
    // The open folders of a tree, in one stream. The page says which with POST, by the id that the stream begins with.
    signedIn("GET", "/api/remote/:id/tree", (c, me) => {
      const row = own(c, me);
      mayFollow(row);
      return look(c, me, row, { tree: newId(), open: [] });
    }),
    // pi brings it to a place that is only there while this waits.
    signedIn("GET", "/api/remote/:id/picture", async (c, me) => {
      const row = own(c, me);
      // One of the folder, or the nth of a message or a step.
      const item = idOf(c.url.searchParams.get("item"), 100);
      const what = item === undefined ? { path: pathOf(c) } : { item, n: nth(c) };
      if (!hub.isLive(row)) throw new HttpError(409, OFFLINE);
      mayBrowse(row);
      const place = carry.expect(me.user.id);
      try {
        answer(await hub.command(row, { t: "give", ...what, to: place.id }));
        me.check();
        const bytes = place.bytes();
        const type = bytes && pictureType(bytes);
        if (!type) throw new HttpError(409, WHY.other!);
        return new Response(bytes, { headers: { "Content-Type": type, "Cache-Control": "private, no-store", "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; sandbox" } });
      } finally {
        place.drop();
      }
    }),

    // Any file of the folder, to save it or to play it. It comes from pi in pieces, and only one or two of them are ever here.
    signedIn("GET", "/api/remote/:id/raw", async (c, me) => {
      own(c, me);
      const path = pathOf(c), name = path.split("/").pop() || "file";
      const asked = c.req.headers.get("range"), first = /^bytes=(\d{1,15})-(\d{0,15})$/.exec(asked?.trim() ?? "");
      const load = newId();
      const piece = async (from: number, most: number): Promise<{ part: Part; bytes: Uint8Array<ArrayBuffer> }> => {
        // (Looked at anew for each piece: a long download shouldn't outlive the session of whoever began it.)
        me.check();
        const row = own(c, me);
        if (!hub.isLive(row)) throw new HttpError(409, OFFLINE);
        mayBrowse(row);
        if (!hub.can(row, "parts")) throw new HttpError(409, `To download or play files from here, update HIC on ${row.device_name}: run the command in Settings > API keys there again, then type /reload in pi.`);
        const place = carry.expect(me.user.id);
        try {
          const o = await hub.command(row, { t: "give", path, from, most, load, to: place.id });
          answer(o);
          me.check();
          const part = typeof o === "object" ? o.part : undefined, bytes = part?.n === 0 ? new Uint8Array(0) : place.bytes();
          if (!part || !bytes || bytes.length !== part.n) throw new HttpError(409, WHY.failed!);
          return { part, bytes };
        } finally {
          place.drop();
        }
      };
      const about = { "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; sandbox" };
      const save = c.url.searchParams.has("save");
      const shown = (p: Part) => ({ ...about, "Content-Type": p.media && !save ? p.media : "application/octet-stream", "Content-Disposition": p.media && !save ? "inline" : saveAs(name) });

      // A part: at most one piece. A player asks for the next one when it needs it.
      if (first && !save) {
        const from = Number(first[1]), most = Math.min(PIECE, first[2] ? Number(first[2]) - from + 1 : PIECE);
        if (most > 0) {
          const { part, bytes } = await piece(from, most);
          if (part.size !== undefined) {
            if (!bytes.length) return new Response(null, { status: 416, headers: { ...about, "Content-Range": `bytes */${part.size}` } });
            return new Response(bytes, { status: 206, headers: { ...shown(part), "Accept-Ranges": "bytes", "Content-Range": `bytes ${from}-${from + bytes.length - 1}/${part.size}` } });
          }
          // (A text has no size before its end: it goes as a whole.)
        }
      }
      let at = await piece(0, PIECE), sent = 0;
      const { part: begin } = at;
      let gone = false;
      const over = follow(me, () => (gone = true));
      c.server.timeout(c.req, 0);
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            if (sent) at = await piece(sent, PIECE);
            // What was half sent isn't mixed with what it became.
            if (gone || at.part.v !== begin.v) throw new Error("changed");
            sent += at.bytes.length;
            if (at.bytes.length) controller.enqueue(at.bytes);
            if (at.part.last || !at.bytes.length) {
              over();
              controller.close();
            }
          } catch {
            over();
            controller.error(new Error("broke off"));
          }
        },
        cancel: over,
      }, { highWaterMark: 1 });
      return new Response(body, { headers: { ...shown(begin), ...(begin.size === undefined ? {} : { ...(save ? {} : { "Accept-Ranges": "bytes" }), "Content-Length": String(begin.size) }) } });
    }),

    post("tree", async (c, me) => {
      slowly(clicks, me);
      const { row, body } = await sent(c, me, false);
      const { tree, open } = body;
      if (!Array.isArray(open) || !open.every(isPath)) throw new HttpError(400, "unknown path");
      if (open.length > OPEN.folders || open.reduce((n: number, p: string) => n + p.length, 0) > OPEN.chars) throw new HttpError(413, "Too many folders are open.");
      if (typeof tree !== "string" || !hub.folders(row, tree, open)) throw new HttpError(404, "This tree isn't open any more.");
      return json({ ok: true });
    }),
    // With POST, as what is looked for shouldn't stand in an address: those are written down on the way.
    post("find", async (c, me) => {
      slowly(clicks, me);
      const { row, body } = await sent(c, me, false);
      const { words } = body;
      if (typeof words !== "string" || !words.trim() || words.length > MAX_WORDS) throw new HttpError(400, "unknown words");
      mayFollow(row);
      const o = await hub.find(row, words, c.req.signal);
      if (typeof o === "object" && o.ok && o.found) {
        me.check();
        return json(o.found);
      }
      return answer(typeof o === "object" && o.ok ? { ok: false } : o);
    }),

    post("send", async (c, me) => {
      if (c.req.headers.get("content-type")?.startsWith("multipart/form-data")) return withFiles(c, me);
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
    // Stops it too, but what waits is read at once. `agent`: the same for one of its subagents.
    post("interrupt", async (c, me) => {
      const { row, body } = await sent(c, me);
      if (body.agent !== undefined) {
        const agent = program(body.agent, "helper");
        // (Not as "interrupt": an older package would interrupt pi itself.)
        if (!hub.can(row, "ready")) throw new HttpError(409, `To interrupt a subagent from here, update HIC on ${row.device_name}: run the command in Settings > API keys there again, then type /reload in pi.`);
        return answerOfHelper(await hub.command(row, { t: "tell", program: agent, interrupt: true }));
      }
      if (!hub.can(row, "interrupt")) throw new HttpError(409, `pi on ${row.device_name} can't be interrupted from here. Stop it, or update HIC there: run the command in Settings > API keys again, then type /reload in pi.`);
      return answer(await hub.command(row, { t: "interrupt" }));
    }),
    post("end", async (c, me) => {
      const { row, body } = await sent(c, me);
      if (body.job !== undefined) {
        const job = program(body.job, "job");
        if (!hub.can(row, "jobs")) throw new HttpError(409, NO_JOB);
        return answerOfHelper(await hub.command(row, { t: "end", program: job }), NO_JOB);
      }
      const helper = body.agent !== undefined;
      const name = helper ? program(body.agent, "helper") : program(body.program);
      if (!hub.can(row, helper ? "agents" : "programs")) throw new HttpError(409, helper ? NO_HELPER : WHY.unknown!);
      const o = await hub.command(row, { t: "end", program: name }); // once it has ended
      return helper ? answerOfHelper(o) : answer(o);
    }),
    // A message for a helper: one at work reads it after the step it's at, one that is done goes on with it.
    post("tell", async (c, me) => {
      const { row, body } = await sent(c, me);
      const [agent, text] = [program(body.agent, "helper"), words(body.text, "message")];
      if (!hub.can(row, "steer")) throw new HttpError(409, `To write to a subagent from here, update HIC on ${row.device_name}: run the command in Settings > API keys there again, then type /reload in pi.`);
      return answerOfHelper(await hub.command(row, { t: "tell", program: agent, text }));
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
      if (hub.isLive(row)) throw new HttpError(409, "This session is live. Turn off its remote control first.");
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

export const remoteKeyRoutes = ({ hub, carry, rows }: Pick<RemoteDeps, "hub" | "carry" | "rows">): Route[] => [
  // pi fetches what a message brought along: it was told the ids.
  withKey("GET", `${REMOTE_PATH}/files/:id`, (c, key) => {
    const bytes = carry.get(key.user_id, c.params.id!);
    if (!bytes) throw new ApiError(404, "not_found", "This file isn't here any more.");
    return new Response(bytes, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }),
  // It brings a picture that a page waits for: it was told the id.
  withKey("POST", `${REMOTE_PATH}/files/:id`, async (c, key) => {
    const status = await carry.take(key.user_id, c.params.id!, c.req);
    if (status !== 200) throw new ApiError(status, status === 404 ? "not_found" : status === 429 ? "too_many_requests" : "invalid_request", "Nobody waits for this file, or it's too large.");
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  }),
  // HIC is removed from a computer: its sessions end and its rows go. The same answer when there were none.
  withKey("DELETE", `${REMOTE_PATH}/device`, (c, key) => {
    const id = idOf(c.url.searchParams.get("id"));
    if (id === undefined) throw new ApiError(400, "missing_required_parameter", "Say which computer with ?id=.", "id");
    const device = deviceId(key.user_id, id);
    hub.remove(key.user_id, rows.ofDevice(key.user_id, device));
    rows.forget(key.user_id, device);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  }),
];
