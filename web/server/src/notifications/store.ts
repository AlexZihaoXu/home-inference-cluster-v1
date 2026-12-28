// Who gets notifications where, and which: all that is kept about them. Every question names the person, so nobody ever sees or
// changes a device of someone else.

import type { Database } from "bun:sqlite";
import { newId } from "../db.ts";
import type { KeyBox } from "../nodes/secrets.ts";
import { newPushKey, type PushKey, type Subscription } from "./web-push.ts";

/** A chat's answer is ready; pi asks, pi stopped with an error, and what pi's agent says itself; a node is offline, or back. */
export const KINDS = ["chat_done", "pi_question", "pi_error", "pi_message", "node_down"] as const;
export type Kind = (typeof KINDS)[number];
/** Only admins have these: nobody else is told that they exist. */
const ADMINS: readonly Kind[] = ["node_down"];
export const kindsFor = (admin: boolean): Kind[] => KINDS.filter((k) => admin || !ADMINS.includes(k));
/** What a person wants. `names`: a notification may say what a chat or session is called. */
export interface Wanted { kinds: Record<Kind, boolean>; names: boolean }

export interface PushDevice extends Subscription {
  id: string;
  user_id: string;
  /** How it's signed in. */
  login: string;
  name: string;
  added: number;
  /** When its service last took one. */
  last_ok: number | null;
}

/** Devices one person can have. */
export const MAX_DEVICES = 20;

/** Those whose login still holds: one that ran out is only swept away now and then. */
const LIVE = "SELECT d.* FROM push_devices d JOIN sessions s ON s.token_hash = d.login JOIN users u ON u.id = d.user_id WHERE s.expires_at > ?1 AND u.disabled = 0 AND d.user_id = ?2";

export class NotificationStore {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  wanted(userId: string): Wanted {
    const r = this.db.query<Record<Kind | "names", number>, [string]>(`SELECT ${KINDS.join(", ")}, names FROM notification_settings WHERE user_id = ?`).get(userId);
    return { kinds: Object.fromEntries(KINDS.map((k) => [k, r?.[k] !== 0])) as Record<Kind, boolean>, names: r?.names !== 0 };
  }

  want(userId: string, { kinds, names }: Wanted) {
    this.db.query(`INSERT OR REPLACE INTO notification_settings (user_id, ${KINDS.join(", ")}, names) VALUES (?${", ?".repeat(KINDS.length + 1)})`).run(userId, ...KINDS.map((k) => Number(kinds[k])), Number(names));
  }

  /** The admins, who are told about the nodes. */
  admins(): string[] {
    return this.db.query<{ id: string }, []>("SELECT id FROM users WHERE role = 'admin' AND disabled = 0").all().map((u) => u.id);
  }

  /** The oldest first. */
  devices(userId: string): PushDevice[] {
    return this.db.query<PushDevice, [number, string]>(`${LIVE} ORDER BY d.added, d.rowid`).all(this.now(), userId);
  }

  device(userId: string, id: string): PushDevice | null {
    return this.db.query<PushDevice, [number, string, string]>(`${LIVE} AND d.id = ?3`).get(this.now(), userId, id);
  }

  /** This login's browser. It takes the place of what the login had, and of whoever had this browser before. False: there are too many. */
  add(userId: string, login: string, to: Subscription, name: string): boolean {
    return this.db.transaction(() => {
      // The same one again stays the same one, for the page.
      const same = this.db.query<PushDevice, [string, string]>("SELECT * FROM push_devices WHERE endpoint = ? AND user_id = ?").get(to.endpoint, userId);
      this.db.query("DELETE FROM push_devices WHERE endpoint = ? OR login = ?").run(to.endpoint, login);
      const count = this.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM push_devices WHERE user_id = ?").get(userId)!.n;
      if (count >= MAX_DEVICES) return false;
      this.insert({ id: same?.id ?? newId(), user_id: userId, login, endpoint: to.endpoint, p256dh: to.p256dh, auth: to.auth, name, added: same?.added ?? this.now(), last_ok: same?.last_ok ?? null });
      return true;
    }).immediate();
  }

  /** For a login that is about to be replaced on the same browser: gives its device to the new one. */
  carryOver(login: string): (next: string) => void {
    const d = this.db.query<PushDevice, [string]>("SELECT * FROM push_devices WHERE login = ?").get(login);
    return (next) => void (d && this.insert({ ...d, login: next }));
  }

  private insert(d: PushDevice) {
    this.db.query("INSERT INTO push_devices (id, user_id, login, endpoint, p256dh, auth, name, added, last_ok) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(d.id, d.user_id, d.login, d.endpoint, d.p256dh, d.auth, d.name, d.added, d.last_ok);
  }

  remove(userId: string, id: string) {
    this.db.query("DELETE FROM push_devices WHERE user_id = ? AND id = ?").run(userId, id);
  }

  /** What a device's service said. `endpoint`: the device may have another one by now. */
  worked({ id, endpoint }: PushDevice) {
    this.db.query("UPDATE push_devices SET last_ok = ? WHERE id = ? AND endpoint = ?").run(this.now(), id, endpoint);
  }
  gone({ id, endpoint }: PushDevice) {
    this.db.query("DELETE FROM push_devices WHERE id = ? AND endpoint = ?").run(id, endpoint);
  }

  /** This server's key, made the first time. If it can't be opened, there's a new one; the devices only take messages from the old one, so they go. */
  key(box: KeyBox): PushKey {
    const r = this.db.query<PushKey, []>("SELECT public, private FROM push_key").get();
    const opened = r && box.unseal("", "push", r.private);
    if (opened) return { public: r.public, private: opened };
    const key = newPushKey();
    this.db.transaction(() => {
      this.db.exec("DELETE FROM push_devices");
      this.db.query("INSERT OR REPLACE INTO push_key (id, public, private) VALUES (1, ?, ?)").run(key.public, box.seal("", "push", key.private));
    })();
    return key;
  }
}
