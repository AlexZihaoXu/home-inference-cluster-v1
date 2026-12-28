// Passes pi sessions through to their owner's pages, and what the owner says back (docs/remote-sessions.md). All of it is in
// memory and gone when it was passed on: nothing here writes what a session contains to a file, a log or an error.
//
// A Room is one session: the connection of its pi and the pages that have it open. Whoever gets a room was found by person
// first (rows.ts), and the ids of a room's pages, items and commands are only ever looked up inside it.

import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { newId } from "../db.ts";
import type { KeyRow, Keys } from "../keys/store.ts";
import { ApiError } from "../outside/errors.ts";
import { RateLimit } from "../shares/limit.ts";
import * as check from "./check.ts";
import { MAX_COMMANDS, MAX_FINDS, MAX_FRAME, MAX_LIVE, MAX_LOOKS, MAX_MESSAGE, MAX_NEW, MAX_SNAPSHOT, MAX_TREES, Meter, Waiting } from "./limits.ts";
import type { Load, Loads } from "./load.ts";
import { Outbox, sse } from "./outbox.ts";
import { deviceId, type RemoteRow, type RemoteRows } from "./rows.ts";

export interface Times {
  /** For the first message. */
  helloMs: number;
  /** A word after so much quiet, and the end after so much. */
  quietMs: number; deadMs: number;
  /** For pi's answer to a command. */
  answerMs: number;
  /** The same if it has to fetch files first. (Cloudflare waits for 100 s.) */
  filesMs: number;
  /** After remote control was turned off: for pi to leave by itself. */
  leaveMs: number;
  /** Changed rows go out together. */
  rowsMs: number;
  /** Before a page that couldn't keep up gets a new snapshot; each time twice as long, up to 30 s. */
  againMs: number;
}
const TIMES: Times = { helloMs: 5000, quietMs: 25_000, deadMs: 90_000, answerMs: 15_000, filesMs: 90_000, leaveMs: 1500, rowsMs: 200, againMs: 2000 };
/** Live rows are written this often: after a crash "last seen" is off by no more. */
const KEEP_MS = 60_000;

/** Why the server ends a connection. */
type No = "key" | "version" | "limit" | "busy" | "off";
type Gone = "lost" | "off" | "closed" | "new" | "removed";
/** What became of a command. "lost": the connection broke off, "late": no answer. */
export type Outcome = { ok: boolean; why?: string; /** It was a slash command, which pi did itself. */ ran?: boolean; /** What a search found. */ found?: check.Found; /** About a piece of a file that it brought. */ part?: check.Part } | "lost" | "late" | "many";

export interface HubDeps {
  rows: RemoteRows;
  keys: Keys;
  /** The key that was given, if it works; else throws an ApiError. */
  keyOf(given: string, address: string): KeyRow;
  /** Why a key that worked doesn't any more. */
  refused(key: string): string | null;
  /** Whose key it is, for pi: a permission is for one person. */
  person(id: string): { id: string; name: string };
  /** What a session is doing now, also right after its connection began (again); and that it isn't shared any more. They only take note
   * of it (notifications/). */
  heard?(user: string, row: string, state: check.State): void;
  over?(row: string): void;
  /** How the node of someone's requests is doing, for pi and the pages. */
  loads?: Loads;
  /** ms, never set back. */
  clock: () => number;
  times?: Partial<Times>;
}

/** One WebSocket. */
class Conn {
  /** Undefined until it's open. */
  ws?: ServerWebSocket<Conn>;
  room: Room | null = null;
  keyId = "";
  over = false;
  heard: number;
  said: number;
  /** It doesn't want to know any more how the node is doing. */
  unload?: () => void;
  readonly meter: Meter;
  hello?: ReturnType<typeof setTimeout>;
  constructor(readonly address: string, readonly page: string, private readonly clock: () => number) {
    this.heard = this.said = clock();
    this.meter = new Meter(clock);
  }
  /** pi hasn't read what it was sent. */
  get full(): boolean {
    return (this.ws?.getBufferedAmount() ?? 0) > 64 * 1024;
  }
  say(m: object) {
    if (this.over || !this.ws) return;
    this.said = this.clock();
    this.ws.send(JSON.stringify(m));
  }
}

/** A page that has a session open. */
class Viewer {
  /** Of the snapshot it has or waits for; null: it gets none now. */
  id: string | null = null;
  /** asked: nothing came yet. filling: parts came, what happens meanwhile is held back. live. behind: it has to read first. */
  phase: "asked" | "filling" | "live" | "behind" = "behind";
  part = 0;
  bytes = 0;
  /** How often it fell behind, and since when it keeps up. */
  behind = 0;
  since = 0;
  timer?: ReturnType<typeof setTimeout>;
  out!: Outbox;
  constructor(readonly session: string) {}
}

/** What a page looks at beside the conversation: what one command in the background writes, the steps of a helper, a file or folder, or the open folders of a
 * tree besides the session's own. `tree`: what the page calls it, to open and close more. */
export type Seen = { program: string } | { agent: string } | { path: string } | { tree: string; open: readonly string[] };
/** The message that pi sends it with. */
const saidOf = (s: Seen) => ("program" in s ? "out" : "agent" in s ? "agent" : "path" in s ? "file" : "tree");
interface Look { /** Of what pi sends it now; a new one each time it begins again. */ id: string; what: Seen; behind: number; timer?: ReturnType<typeof setTimeout>; /** pi will hear of other folders. */ later?: ReturnType<typeof setTimeout>; out: Outbox }

class Room {
  conn: Conn | null = null;
  readonly viewers = new Set<Viewer>();
  readonly looks = new Set<Look>();
  readonly commands = new Map<string, (o: Outcome) => void>();
  /** Calls off a search, the oldest first. */
  readonly finds = new Set<() => void>();
  state!: check.State;
  facts!: check.Facts;
  allowed = false;
  can: string[] = [];
  /** The row of the session that this one was begun from, with /new on the page. */
  after: string | null = null;
  /** Open questions that can only be answered on the computer (check.ts). */
  readonly there = new Set<string>();
  /** How the node is doing, while a page shows it. */
  load?: Load;
  unload?: () => void;
  constructor(readonly user: string, readonly id: string, readonly device: string) {}
  name = "";
}

export type RowView = ReturnType<Hub["view"]>;

export class Hub {
  private readonly rooms = new Map<string, Room>();
  private readonly fresh = new Set<Conn>();
  private readonly lists = new Map<string, Set<Outbox>>();
  private readonly changed = new Map<string, Set<string>>();
  private readonly waiting = new Waiting();
  private readonly upgrades: RateLimit;
  private readonly hellos: RateLimit;
  private readonly times: Times;
  private readonly ticker: ReturnType<typeof setInterval>;
  private flushing?: ReturnType<typeof setTimeout>;
  private kept: number;
  private stopped = false;

  constructor(private readonly d: HubDeps) {
    this.times = { ...TIMES, ...d.times };
    this.kept = d.clock();
    this.upgrades = new RateLimit(100, 5, d.clock);
    this.hellos = new RateLimit(60, 1, d.clock);
    this.ticker = setInterval(() => this.guarded(() => this.tick()), Math.min(5000, this.times.quietMs / 4));
  }

  /** Nothing of a message may end up in the log, and an error's text can repeat it. */
  private guarded(f: () => void) {
    try {
      f();
    } catch (err) {
      console.error("remote: failed:", err instanceof Error ? err.name : typeof err, err instanceof Error ? (err.stack ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("at ")).slice(0, 4).join(" ") : "");
    }
  }

  get busy(): boolean {
    return this.fresh.size > 0 || [...this.rooms.values()].some((r) => r.conn);
  }

  // ---- the WebSocket ----

  readonly socket: WebSocketHandler<Conn> = {
    maxPayloadLength: MAX_FRAME,
    // To a pi that doesn't read: what the owner sends is short, so this much waiting means nobody is there.
    backpressureLimit: 1024 * 1024,
    closeOnBackpressureLimit: true,
    perMessageDeflate: false,
    // We ask ourselves (tick), with a word that pi can see.
    idleTimeout: 240,
    open: (ws) => {
      const c = ws.data;
      c.ws = ws;
      if (this.stopped || c.over) return ws.terminate();
      c.hello = setTimeout(() => this.end(c), this.times.helloMs);
    },
    message: (ws, data) => this.guarded(() => this.hear(ws.data, data)),
    pong: (ws) => void (ws.data.heard = this.d.clock()),
    close: (ws) => this.guarded(() => this.left(ws.data, "lost")),
  };

  /** Makes it a WebSocket or throws an ApiError. `address`: the client's. `site`: ours, "https://HOST". */
  upgrade(req: Request, server: Server<unknown>, address: string, site: string) {
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new ApiError(426, "websocket_only", "This address is for the remote sessions of pi, over a WebSocket.");
    // Neither Node nor Bun sends one; a browser always does, and pi doesn't run there.
    const origin = req.headers.get("origin");
    if (origin !== null && origin !== new URL(site).origin) throw new ApiError(403, "cross_site", "Web pages of other sites can't connect here.");
    const wait = this.upgrades.take(address);
    if (wait > 0) throw new ApiError(429, "too_many_requests", "Too many connections. Try again in a moment.", null, wait);
    if ([...this.fresh].filter((c) => c.address === address).length >= MAX_NEW.address) throw new ApiError(503, "busy", "Too many connections are being opened. Try again in a moment.", null, 5);
    const c = new Conn(address, `${site}/code`, this.d.clock);
    this.fresh.add(c);
    if ((server as Server<Conn>).upgrade(req, { data: c })) {
      const [oldest] = this.fresh;
      if (this.fresh.size > MAX_NEW.all && oldest) this.no(oldest, "busy", "Too many connections are being opened. Try again in a moment.", 5);
      return;
    }
    this.fresh.delete(c);
    throw new ApiError(400, "invalid_request", "This isn't a WebSocket request.");
  }

  private hear(c: Conn, data: string | Buffer) {
    if (c.over || this.stopped) return;
    c.heard = this.d.clock();
    const size = Buffer.byteLength(data);
    if (size > MAX_MESSAGE) return this.no(c, "limit", "A message was too large.");
    if (!c.meter.take(size)) return this.no(c, "limit", "This session sent too much at once.", 30);
    let m: unknown;
    try {
      m = typeof data === "string" ? JSON.parse(data) : null;
    } catch {
      m = null;
    }
    if (!check.isObject(m)) return void (c.room ?? this.end(c));
    if (c.room) this.fromPi(c.room, c, m, size);
    else this.greet(c, m);
  }

  private greet(c: Conn, m: Record<string, unknown>) {
    const h = check.hello(m);
    if (h === "version") return this.no(c, "version", "This version of the HIC package is too old or too new for the server. Run the setup command again to update it.");
    if (!h) return this.end(c);
    let key: KeyRow;
    try {
      key = this.d.keyOf(h.key, c.address);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      return err.status === 429 ? this.no(c, "busy", err.message, err.retryAfterS) : this.no(c, "key", err.message);
    }
    const user = key.user_id;
    const wait = this.hellos.take(user);
    if (wait > 0) return this.no(c, "busy", "Your sessions connect too often. Try again in a moment.", wait);
    const device = { ...h.device, id: deviceId(user, h.device.id) };
    const known = this.d.rows.find(user, device.id, h.session.id);
    if (this.live(user).filter((r) => r.id !== known?.id).length >= MAX_LIVE) return this.no(c, "limit", `At most ${MAX_LIVE} sessions can have remote control at the same time. Turn it off for one first.`);

    const row = this.d.rows.seenNow(user, device, h.session);
    if (!known) for (const id of this.d.rows.trim(user, (id) => id === row.id || !!this.rooms.get(id)?.conn)) this.tellLists(user, sse("removed", { id }));
    this.d.keys.used(key);
    this.fresh.delete(c);
    clearTimeout(c.hello);

    let room = this.rooms.get(row.id);
    if (!room) this.rooms.set(row.id, (room = new Room(user, row.id, row.device_id)));
    const old = room.conn;
    if (old) {
      this.detach(room); // first, so that the pages don't hear of an end
      this.no(old, "busy", "Another pi has this session open now, and has its remote control.");
    }
    c.keyId = key.id;
    c.room = room;
    Object.assign(room, { conn: c, state: h.state, facts: h.facts, allowed: h.allowed, can: h.can, after: (h.after !== undefined && this.d.rows.find(user, device.id, h.after)?.id) || null, name: row.name });
    c.say({ t: "welcome", row: row.id, address: `${c.page}/${row.id}`, person: this.d.person(user) });
    c.say({ t: "watching", n: room.viewers.size });
    for (const v of room.viewers) if (v.phase !== "behind") this.begin(room, v);
    this.touch(room);
    this.d.heard?.(user, row.id, room.state);
    if (room.can.includes("server")) c.unload = this.d.loads?.follow(user, (load) => (c.full ? false : c.say({ t: "server", ...load })));
    this.loadForPages(room);
  }

  /** The pages of a session are told how the node is doing too, as long as pi says that its model is one of ours. */
  private loadForPages(room: Room) {
    const wanted = !!room.conn && room.viewers.size > 0 && room.facts.own;
    if (wanted === !!room.unload) return;
    room.unload?.();
    room.unload = room.load = undefined;
    if (!wanted) return;
    room.unload = this.d.loads?.follow(room.user, (load, changed) => {
      if (!changed) return;
      room.load = load;
      this.toViewers(room, "server", load);
    });
  }

  /** Ends a connection and says why. Without `retry` pi doesn't come back. */
  private no(c: Conn, code: No, text: string, retry?: number, gone?: Gone) {
    c.say({ t: "no", code, text, retry });
    this.end(c, gone);
  }

  private end(c: Conn, gone: Gone = "lost") {
    this.left(c, gone);
    c.ws?.close(1000);
  }

  /** A connection is over, whoever ended it. */
  private left(c: Conn, gone: Gone) {
    clearTimeout(c.hello);
    c.unload?.();
    this.fresh.delete(c);
    c.over = true;
    const room = c.room;
    c.room = null;
    if (!room || room.conn !== c || this.stopped) return;
    this.detach(room);
    this.d.rows.keep([room]);
    this.gone(room, gone);
    this.touch(room);
  }

  /** What was asked of this connection gets no answer any more. */
  private detach(room: Room) {
    if (room.conn) room.conn.room = null;
    room.conn = null;
    this.loadForPages(room);
    for (const v of room.viewers) v.id = null;
    for (const l of [...room.looks]) this.unlook(room, l); // the page asks again
    for (const done of [...room.commands.values()]) done("lost");
  }

  private gone(room: Room, why: Gone) {
    if (why !== "lost") this.d.over?.(room.id);
    for (const v of [...room.viewers]) {
      if (v.phase !== "behind") {
        v.phase = "asked";
        if (!v.out.push(sse("gone", { why }))) this.fellBehind(room, v);
      }
      if (why === "lost") continue; // it goes on when pi is back
      room.viewers.delete(v);
      clearTimeout(v.timer);
      v.out.end();
    }
    this.tidy(room);
  }

  private tidy(room: Room) {
    if (!room.conn && !room.viewers.size && this.rooms.get(room.id) === room) this.rooms.delete(room.id);
  }

  /** What can be sent to it. */
  private replies = (room: Room) => ({ allowed: room.allowed, files: room.can.includes("files"), browse: room.can.includes("browse"), parts: room.can.includes("parts") || undefined, interrupt: room.can.includes("interrupt"), agents: room.can.includes("agents") || undefined, steer: room.can.includes("steer") || undefined, ready: room.can.includes("ready") || undefined, jobs: room.can.includes("jobs") || undefined });

  // ---- what pi says ----

  private fromPi(room: Room, c: Conn, m: Record<string, unknown>, size: number) {
    switch (m.t) {
      case "ping": // it wants to know how far we are
        return m.n === undefined ? undefined : c.say({ t: "pong", n: check.number(m.n) });
      case "state": {
        const s = check.state(m);
        if (!s) return;
        room.state = s;
        this.toViewers(room, "state", s);
        this.touch(room);
        return this.d.heard?.(room.user, room.id, s);
      }
      case "facts": {
        room.facts = check.facts(m, room.facts);
        room.name = check.sessionName(m.name) ?? room.name;
        this.toViewers(room, "facts", { ...room.facts, name: room.name });
        this.loadForPages(room);
        return this.touch(room);
      }
      case "replies":
        room.allowed = m.allowed === true;
        this.toViewers(room, "replies", this.replies(room));
        return this.touch(room);
      case "programs":
        return this.toViewers(room, "programs", { list: check.programs(m.list) });
      case "agents": // (from a package that said it has them: a page takes the rest for older)
        return room.can.includes("agents") ? this.toViewers(room, "agents", { list: check.agents(m.list), asks: check.asks(m.asks) }) : undefined;
      case "jobs":
        return room.can.includes("jobs") ? this.toViewers(room, "jobs", { list: check.jobs(m.list) }) : undefined;
      case "waits":
        return this.toViewers(room, "waits", { list: check.waits(m.list) });
      case "todos":
        return this.toViewers(room, "todos", { list: check.todos(m.list) });
      case "commands":
        return this.toViewers(room, "commands", { list: check.commands(m.list) });
      case "out":
      case "agent":
      case "file":
      case "tree":
        return this.seen(room, m);
      case "snap":
        return this.snap(room, c, m, size);
      case "item": {
        if (!this.wanted(room)) return;
        const item = this.item(room, m.item);
        return item ? this.toFollowers(room, sse("item", { item })) : undefined;
      }
      case "add": {
        if (!this.wanted(room)) return;
        const id = check.id(m.id);
        return id !== undefined && typeof m.text === "string" ? this.toFollowers(room, sse("add", { id, text: m.text })) : undefined;
      }
      case "ack":
        if (typeof m.id === "string") room.commands.get(m.id)?.({ ok: m.ok === true, why: check.line(m.why, 300), ran: m.ran === true, found: check.found(m), part: check.part(m.part) });
        return;
      case "bye":
        return this.end(c, m.why === "off" || m.why === "new" ? m.why : "closed");
    }
  }

  /** Checked, and remembered if it's a question that can't be answered from here. */
  private item(room: Room, v: unknown) {
    const item = check.item(v);
    if (item?.kind !== "question") return item;
    const id = item.id as string;
    room.there.delete(id);
    if (item.there && item.answer === undefined && item.by === undefined) room.there.add(id);
    if (room.there.size > 100) room.there.delete(room.there.values().next().value!);
    return item;
  }

  private snap(room: Room, c: Conn, m: Record<string, unknown>, size: number) {
    const v = [...room.viewers].find((v) => v.id !== null && v.id === m.to);
    if (!v || v.phase === "behind" || !Array.isArray(m.items)) return;
    if (m.n === 0) {
      // Also when pi begins again: what was kept back is in this one.
      Object.assign(v, { part: 0, bytes: 0 });
      v.out.drop();
    } else if (v.phase !== "filling" || m.n !== v.part) return;
    v.bytes += size;
    if (v.bytes > MAX_SNAPSHOT) return this.no(c, "limit", "This session's history was too large.");
    v.phase = "filling";
    v.part++;
    const items = m.items.flatMap((i) => this.item(room, i) ?? []);
    if (!v.out.push(sse("snap", { n: m.n, items, more: m.more === true, last: m.last === true }))) return this.fellBehind(room, v);
    if (m.last !== true) return;
    v.phase = "live";
    v.since = this.d.clock();
    v.out.release();
  }

  // ---- what a command in the background writes, what a helper does, and files ----

  /** A page looks at one. Null: the session is offline. */
  look(row: RemoteRow, what: Seen, closed: () => void): Outbox | "many" | null {
    const room = this.rooms.get(row.id);
    if (!room?.conn) return null;
    const same = [...room.looks].filter((l) => "tree" in l.what === "tree" in what).length;
    if (same >= ("tree" in what ? MAX_TREES : MAX_LOOKS)) return "many";
    const l: Look = { id: "", what, behind: 0, out: undefined! };
    l.out = new Outbox({
      person: row.user_id, waiting: this.waiting, clock: this.d.clock,
      drained: () => {
        if (l.id || l.timer || !room.looks.has(l)) return;
        l.timer = setTimeout(() => this.guarded(() => {
          l.timer = undefined;
          if (room.looks.has(l)) this.ask(room, l);
        }), Math.min(30_000, this.times.againMs * 2 ** (l.behind - 1)));
      },
      closed: () => {
        closed();
        clearTimeout(l.timer);
        if (room.looks.delete(l) && l.id) room.conn?.say({ t: "unlook", id: l.id });
      },
    });
    room.looks.add(l);
    if ("tree" in what) l.out.push(sse("tree", { id: what.tree }));
    this.ask(room, l);
    return l.out;
  }

  /** The page has other folders of its tree open now. False: there is no such tree (any more). */
  folders(row: RemoteRow, tree: string, open: readonly string[]): boolean {
    const room = this.rooms.get(row.id);
    const l = [...(room?.looks ?? [])].find((l) => "tree" in l.what && l.what.tree === tree);
    if (!room || !l) return false;
    l.what = { tree, open };
    this.tellLast(room, l);
    return true;
  }

  /** Only what is open last counts, so to a pi that can't read that fast nothing in between is sent. */
  private tellLast(room: Room, l: Look) {
    if (!room.conn?.full) return void (l.id && this.tell(room, l)); // without an id it's told when it begins again
    l.later ??= setTimeout(() => this.guarded(() => {
      l.later = undefined;
      if (room.looks.has(l)) this.tellLast(room, l);
    }), 100);
  }

  private ask(room: Room, l: Look) {
    l.id = newId();
    this.tell(room, l);
  }
  private tell(room: Room, l: Look) {
    const { what, id } = l;
    // pi finds a helper by its id, which no command has.
    room.conn?.say("tree" in what ? { t: "tree", id, open: what.open } : { t: "look", id, ...("agent" in what ? { program: what.agent } : what) });
  }

  /** Ends a look once the page has read what is there. */
  private unlook(room: Room, l: Look) {
    room.looks.delete(l);
    clearTimeout(l.timer);
    l.out.end();
  }

  private seen(room: Room, m: Record<string, unknown>) {
    const l = [...room.looks].find((l) => l.id !== "" && l.id === m.to);
    if (!l) return;
    // "There is no such thing" may come from where the commands are.
    if (saidOf(l.what) !== m.t && !("agent" in l.what && m.t === "out" && m.gone === true)) return;
    if (m.gone === true && m.t !== "file") {
      l.out.push(sse("gone", {}));
      return this.unlook(room, l);
    }
    const e = this.event(l.what, m);
    if (!e || l.out.push(e)) return;
    // It doesn't read that fast: what waited is thrown away, and later it begins with the end of the output, or the file from its beginning.
    room.conn?.say({ t: "unlook", id: l.id });
    l.id = "";
    l.behind++;
  }

  /** What a page gets of it; null: nothing that makes sense. */
  private event(what: Seen, m: Record<string, unknown>): Uint8Array | null {
    if ("program" in what) return sse("out", { text: check.output(m.text), fresh: m.fresh === true || undefined, cut: m.cut === true || undefined });
    if ("agent" in what) {
      const steps = check.agent(m);
      return steps && sse("agent", steps);
    }
    if ("tree" in what) {
      const open = new Set(what.open);
      const folders = check.folders(m.folders, (p) => p === "" || open.has(p));
      return folders && sse("folders", { folders });
    }
    const file = check.file(m);
    return file && sse("file", file);
  }

  // ---- to the pages ----

  private wanted = (room: Room) => [...room.viewers].some((v) => v.phase === "live" || v.phase === "filling");

  private toViewers(room: Room, event: string, data: object) {
    if (!room.viewers.size) return;
    const e = sse(event, data);
    for (const v of room.viewers) if (v.phase !== "behind" && !v.out.push(e)) this.fellBehind(room, v);
  }

  /** To those with a snapshot; the others get this in theirs. */
  private toFollowers(room: Room, e: Uint8Array) {
    for (const v of room.viewers) {
      if (v.phase === "live" ? !v.out.push(e) : v.phase === "filling" && !v.out.push(e, true)) this.fellBehind(room, v);
    }
  }

  /** Asks pi for a snapshot. The facts first: they are here already. */
  private begin(room: Room, v: Viewer) {
    if (v.id) room.conn?.say({ t: "close", viewer: v.id });
    Object.assign(v, { id: null, phase: "asked", part: 0, bytes: 0 });
    v.out.drop();
    if (!room.conn) return;
    const first = [sse("state", room.state), sse("facts", { ...room.facts, name: room.name }), sse("replies", this.replies(room)), ...(room.load ? [sse("server", room.load)] : [])];
    if (!first.every((e) => v.out.push(e))) return this.fellBehind(room, v);
    v.id = newId();
    room.conn.meter.allowSnapshot();
    room.conn.say({ t: "open", viewer: v.id });
  }

  /** What waited for it was thrown away. Once it has read the rest, it gets a new snapshot. */
  private fellBehind(room: Room, v: Viewer) {
    if (v.id) room.conn?.say({ t: "close", viewer: v.id });
    if (v.phase === "live" && this.d.clock() - v.since > 60_000) v.behind = 0;
    v.id = null;
    v.phase = "behind";
    v.behind++;
  }

  private drained(room: Room, v: Viewer) {
    if (v.phase !== "behind" || v.timer || !room.viewers.has(v)) return;
    v.timer = setTimeout(() => this.guarded(() => {
      v.timer = undefined;
      if (this.stopped || !room.viewers.has(v)) return;
      if (room.conn) return this.begin(room, v);
      v.phase = "asked"; // it broke off meanwhile
      v.out.push(sse("gone", { why: "lost" }));
    }), Math.min(30_000, this.times.againMs * 2 ** (v.behind - 1)));
  }

  /** A page opens a session; null: it's offline. `session`: how the page is signed in. */
  open(row: RemoteRow, session: string, closed: () => void): Outbox | null {
    const room = this.rooms.get(row.id);
    if (!room?.conn) return null;
    const v = new Viewer(session);
    v.out = new Outbox({
      person: row.user_id, waiting: this.waiting, clock: this.d.clock, drained: () => this.drained(room, v),
      closed: () => {
        closed();
        clearTimeout(v.timer);
        if (!room.viewers.delete(v) || this.stopped) return;
        if (v.id) room.conn?.say({ t: "close", viewer: v.id });
        room.conn?.say({ t: "watching", n: room.viewers.size });
        this.loadForPages(room);
        this.tidy(room);
      },
    });
    room.viewers.add(v);
    if (this.d.rows.known(row)) this.touch(room, this.d.rows.ofDevice(row.user_id, row.device_id).map((r) => r.id)); // no new computer any more, in all its rows
    room.conn.say({ t: "watching", n: room.viewers.size });
    this.begin(room, v);
    this.loadForPages(room);
    return v.out;
  }

  // ---- the rows ----

  private live = (user: string) => [...this.rooms.values()].filter((r) => r.user === user && r.conn);

  view(row: RemoteRow) {
    const room = this.rooms.get(row.id);
    const live = room?.conn ? room : null;
    return {
      id: row.id, name: live?.name ?? row.name, folder: row.folder, device: { id: row.device_id, name: row.device_name, os: row.device_os, new: this.d.rows.isNew(row) }, live: !!live, seenAt: row.seen_at,
      state: live?.state.state ?? null, since: live?.state.since ?? null, ended: live?.state.ended ?? null, running: live?.state.running ?? null,
      model: live?.facts.model ?? null, level: live?.facts.level ?? null, context: live?.facts.context ?? null, replies: live?.allowed ?? null, after: live?.after ?? undefined,
    };
  }

  list = (user: string) => ({ rows: this.d.rows.of(user).map((r) => this.view(r)) });

  /** The rows as they change, for one page. */
  follow(user: string, closed: () => void): Outbox {
    const all = () => out.push(sse("rows", this.list(user)));
    const out: Outbox = new Outbox({
      person: user, waiting: this.waiting, clock: this.d.clock,
      drained: () => {
        if (!behind.delete(out)) return;
        if (!all()) behind.add(out);
      },
      closed: () => {
        closed();
        behind.delete(out);
        const mine = this.lists.get(user);
        mine?.delete(out);
        if (!mine?.size) this.lists.delete(user);
      },
    });
    const behind = this.behind;
    if (!all()) behind.add(out);
    this.lists.set(user, (this.lists.get(user) ?? new Set()).add(out));
    return out;
  }
  /** Lists that couldn't keep up: they get all rows again. */
  private readonly behind = new Set<Outbox>();

  private tellLists(user: string, e: Uint8Array) {
    for (const out of this.lists.get(user) ?? []) if (!this.behind.has(out) && !out.push(e)) this.behind.add(out);
  }

  /** The row looks different now. */
  private touch(room: Room, ids: readonly string[] = [room.id]) {
    if (!this.lists.has(room.user)) return;
    const mine = this.changed.get(room.user) ?? new Set();
    for (const id of ids) mine.add(id);
    this.changed.set(room.user, mine);
    this.flushing ??= setTimeout(() => this.guarded(() => {
      this.flushing = undefined;
      const all = [...this.changed];
      this.changed.clear();
      if (this.stopped) return;
      for (const [user, ids] of all) {
        for (const id of ids) {
          const row = this.d.rows.get(user, id);
          if (row) this.tellLists(user, sse("row", { row: this.view(row) }));
        }
      }
    }), this.times.rowsMs);
  }

  isLive = (row: RemoteRow) => !!this.rooms.get(row.id)?.conn;
  /** A question that is only answered on the computer. */
  onlyThere = (row: RemoteRow, item: string) => this.rooms.get(row.id)?.there.has(item) === true;
  allows = (row: RemoteRow) => this.rooms.get(row.id)?.allowed === true;

  can = (row: RemoteRow, what: "name" | "programs" | "files" | "browse" | "parts" | "tree" | "interrupt" | "agents" | "steer" | "ready" | "jobs") => this.rooms.get(row.id)?.can.includes(what) === true;

  /** Removes rows of one person, live or not. */
  remove(user: string, rows: readonly RemoteRow[]) {
    this.d.rows.remove(user, rows.map((r) => r.id));
    for (const r of rows) {
      const room = this.rooms.get(r.id);
      if (room?.conn) {
        this.no(room.conn, "off", "HIC was removed from this computer.", undefined, "removed");
      } else if (room) this.gone(room, "removed");
      this.tellLists(user, sse("removed", { id: r.id }));
    }
  }

  // ---- what the owner says ----

  /** Files by a part of their name. `signal`: the page doesn't want to know any more. */
  async find(row: RemoteRow, words: string, signal: AbortSignal): Promise<Outcome> {
    const room = this.rooms.get(row.id);
    if (!room?.conn || signal.aborted) return "lost";
    const [oldest] = room.finds;
    if (oldest && room.finds.size >= MAX_FINDS) oldest();
    const off = new AbortController();
    const stop = () => {
      room.finds.delete(stop);
      off.abort();
    };
    room.finds.add(stop);
    signal.addEventListener("abort", stop, { once: true });
    try {
      return await this.command(row, { t: "find", words }, off.signal);
    } finally {
      room.finds.delete(stop);
      signal.removeEventListener("abort", stop);
    }
  }

  /** Tells pi something and waits for what became of it. `off`: calls it off, where pi knows how to. */
  command(row: RemoteRow, m: { t: "send" | "answer" | "stop" | "interrupt" | "name" | "end" | "tell" | "give" | "off" | "find" } & Record<string, unknown>, off?: AbortSignal): Promise<Outcome> {
    const room = this.rooms.get(row.id);
    if (!room?.conn) return Promise.resolve("lost");
    if (room.commands.size >= MAX_COMMANDS) return Promise.resolve("many");
    const id = newId(16);
    const conn = room.conn;
    return new Promise((resolve) => {
      const done = (o: Outcome) => {
        clearTimeout(timer);
        room.commands.delete(id);
        resolve(o);
      };
      const callOff = (o: Outcome) => {
        done(o);
        conn.say({ t: "unlook", id });
      };
      const timer = setTimeout(() => (off ? callOff("late") : done("late")), m.files || m.t === "give" ? this.times.filesMs : this.times.answerMs);
      room.commands.set(id, done);
      off?.addEventListener("abort", () => {
        if (room.commands.get(id) === done) callOff("many");
      }, { once: true });
      conn.say({ ...m, id });
    });
  }

  /** Turns remote control off. Pi is asked to leave; if it doesn't, it's shown out. */
  async off(row: RemoteRow): Promise<void> {
    const conn = this.rooms.get(row.id)?.conn;
    if (!conn) return;
    void this.command(row, { t: "off" });
    for (const end = performance.now() + this.times.leaveMs; !conn.over && performance.now() < end; ) await Bun.sleep(20);
    if (conn.over || this.stopped) return;
    this.no(conn, "off", "Remote control was turned off in HIC.", undefined, "off");
  }

  // ---- now and then ----

  /** A key was deleted or switched off, or its owner can't use it any more: its connections end. */
  recheck() {
    const seen = new Map<string, string | null>();
    for (const { conn } of [...this.rooms.values()]) {
      if (!conn) continue;
      if (!seen.has(conn.keyId)) seen.set(conn.keyId, this.d.refused(conn.keyId));
      const why = seen.get(conn.keyId);
      if (why) this.no(conn, "key", why);
    }
  }

  private tick() {
    const now = this.d.clock();
    for (const { conn: c, viewers, looks } of [...this.rooms.values()]) {
      for (const v of [...viewers, ...looks]) v.out.tick();
      if (!c) continue;
      if (now - c.heard >= this.times.deadMs) {
        this.left(c, "lost");
        c.ws?.terminate(); // nobody would answer a goodbye
      } else if (now - c.said >= this.times.quietMs) {
        c.say({ t: "ping" });
        c.ws?.ping(); // answered by the other side's WebSocket itself
      }
    }
    for (const list of this.lists.values()) for (const out of list) out.tick();
    if (now - this.kept < KEEP_MS) return;
    this.kept = now;
    this.d.rows.keep([...this.rooms.values()].filter((r) => r.conn));
  }

  /** What is waiting to be read by pages, in bytes (for tests). */
  get unread(): number {
    return this.waiting.all;
  }

  /** The server stops soon and is back after that: pi waits then (docs/remote-sessions.md). */
  goodbye() {
    this.guarded(() => { for (const r of this.rooms.values()) r.conn?.say({ t: "restarting" }); });
  }

  shutdown() {
    if (this.stopped) return;
    this.d.rows.keep([...this.rooms.values()].filter((r) => r.conn));
    this.stopped = true;
    clearInterval(this.ticker);
    clearTimeout(this.flushing);
    for (const c of this.fresh) clearTimeout(c.hello);
    for (const room of this.rooms.values()) {
      const conn = room.conn;
      this.detach(room);
      conn?.ws?.terminate();
      for (const v of [...room.viewers, ...room.looks]) v.out.close();
    }
    for (const list of [...this.lists.values()]) for (const out of [...list]) out.close();
  }
}
