// Notifications on people's phones and computers (docs/notifications.md): whether one goes out, what it says, and to which
// devices. Nothing of one is stored or logged.

import type { KeyBox } from "../nodes/secrets.ts";
import { line, type State } from "../remote/check.ts";
import { Outgoing, type PushFetch, type Went } from "./outgoing.ts";
import { Seen } from "./seen.ts";
import type { Kind, NotificationStore, PushDevice } from "./store.ts";
import { type Needs, Turns } from "./turns.ts";
import { authorization, encrypt, signing } from "./web-push.ts";

/** What the service worker gets (web/ui/public/sw.js). `path`: of our site, for a click. `tag`: a newer one takes the place of the one
 * with the same. */
export interface Note { v: 1; kind: Kind | "test"; title: string; body: string; path: string; tag: string }
/** What people call a session, and whether it's shared right now. */
export interface SessionView { name: string; folder: string; live: boolean }

export type Why = "off" | "no_device" | "open";

const HOUR = 3600;
/** For so many seconds a device that is off can still get it. */
const TTL: Record<Note["kind"], number> = { pi_question: 4 * HOUR, pi_message: 4 * HOUR, pi_done: 24 * HOUR, test: 300 };

export interface NotificationDeps {
  store: NotificationStore;
  box: KeyBox;
  /** Our own address, for the services; null when it isn't an https one. */
  site: string | null;
  /** A shared session by its row, if it's this person's. */
  session(user: string, row: string): SessionView | null;
  now?: () => number;
  fetch?: PushFetch;
}

/** Where a shared session is. */
export const pathOf = (row: string) => `/code/${row}`;

export class Notifications {
  readonly publicKey: string;
  readonly seen: Seen;
  private readonly signs;
  private readonly now: () => number;
  private readonly turns: Turns;
  private readonly out: Outgoing;
  private readonly ticker: ReturnType<typeof setInterval>;

  constructor(private readonly d: NotificationDeps) {
    this.now = d.now ?? Date.now;
    const key = d.store.key(d.box);
    this.publicKey = key.public;
    this.signs = signing(key);
    this.seen = new Seen(this.now);
    this.out = new Outgoing(d.fetch ?? fetch);
    this.turns = new Turns((n) => this.needs(n), this.now);
    this.ticker = setInterval(() => this.tick(), 1000);
  }

  tick() {
    try {
      this.turns.tick();
    } catch (err) {
      console.error("notifications: failed:", (err as Error).name); // without its text, which could repeat one
    }
  }

  // ---- from the hub ----

  heard = (user: string, row: string, state: State) => this.turns.heard(user, row, state);
  over = (row: string) => this.turns.over(row);

  private needs(n: Needs) {
    if (this.why(n.user, n.kind, n.row)) return;
    const says = n.kind === "pi_question" ? "pi needs your answer" : n.error ? "pi stopped with an error" : "pi is done";
    const name = this.nameOf(n.user, n.row);
    void this.toAll(n.user, { v: 1, kind: n.kind, ...(name ? { title: name, body: says } : { title: says, body: "" }), path: pathOf(n.row), tag: `${n.kind}:${n.row}` });
  }

  // ---- from pi's agent ----

  /** `row`: the session, if it was ever shared. `from`: whose messages these are, so that a newer one takes the place of the older. The
   * number of devices that got it. */
  async message(user: string, text: string, row: string | null, from: string): Promise<number> {
    const live = row !== null && this.d.session(user, row)?.live === true;
    const sent = await this.toAll(user, { v: 1, kind: "pi_message", title: (row !== null && this.nameOf(user, row)) || "pi", body: text, path: live ? pathOf(row) : "/code", tag: `pi_message:${row ?? from}` });
    if (sent && row !== null) this.turns.told(row);
    return sent;
  }

  // ---- all of them ----

  /** Why none goes out now; null: one would. */
  why(user: string, kind: Kind, row: string | null = null): Why | null {
    if (!this.d.store.wanted(user).kinds[kind]) return "off";
    if (!this.d.store.devices(user).length) return "no_device";
    return row !== null && this.seen.sees(user, pathOf(row)) ? "open" : null;
  }

  /** What the person calls it; "" when it has no name, or when notifications shouldn't say it. */
  private nameOf(user: string, row: string): string {
    const s = this.d.store.wanted(user).names ? this.d.session(user, row) : null;
    return line(s && (s.name || s.folder.split(/[\\/]/).filter(Boolean).at(-1)), 120) ?? "";
  }

  private async toAll(user: string, note: Note): Promise<number> {
    const went = await Promise.all(this.d.store.devices(user).map((d) => this.send(d, note)));
    return went.filter((w) => w === "ok").length;
  }

  test = (device: PushDevice): Promise<Went> => this.send(device, { v: 1, kind: "test", title: "Notifications work", body: "This is how they look on this device.", path: "/", tag: "test" });

  private async send(device: PushDevice, note: Note): Promise<Went> {
    const went = await this.out.send(() => ({
      url: device.endpoint,
      headers: {
        "Authorization": authorization(device.endpoint, { public: this.publicKey, signs: this.signs }, this.d.site, this.now()),
        "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", "TTL": String(TTL[note.kind]), "Urgency": note.kind === "pi_question" ? "high" : "normal",
      },
      body: encrypt(JSON.stringify(note), device),
    }));
    if (this.out.stopped) return went; // the database may be closed
    if (went === "ok") this.d.store.worked(device);
    if (went === "gone") this.d.store.gone(device);
    return went;
  }

  shutdown() {
    clearInterval(this.ticker);
    this.out.shutdown();
  }
}
