// Accounts in the database (INF-8): people, how they sign in, their sessions, and invites. All of it is synchronous, so
// what must happen once (the first admin, an invite) is one transaction.
//
// Of every secret only a hash is stored: argon2id for passwords (passwords.ts), SHA-256 for sessions and invites, which
// are 256 random bits.

import type { Database } from "bun:sqlite";
import { newId } from "../db.ts";
import { detachUsage } from "../usage/ledger.ts";

export type AccountRole = "admin" | "user";
export interface UserRow {
  id: string;
  name: string;
  /** As it was typed. Null only for the user of the versions without accounts, which goes when the first admin is made. */
  email: string | null;
  /** What it's compared by (`emailKey`); unique. */
  email_key: string | null;
  role: AccountRole;
  disabled: number;
  last_used_at: number | null;
  created_at: number;
}
export interface InviteRow {
  id: string;
  email: string | null;
  created_at: number;
  expires_at: number;
}
export interface NewAccount {
  name: string;
  email: string;
  passwordHash: string;
}

const DAY = 86_400_000;
/** A session ends when it isn't used for this long, */
export const SESSION_IDLE_MS = 30 * DAY;
/** and at the latest after this long. */
export const SESSION_MAX_MS = 180 * DAY;
/** A used session is renewed at most this often (each time is a write and a new cookie). */
const RENEW_MS = DAY;
const SEEN_MS = 60_000;
export const INVITE_MS = 7 * DAY;

/** Why something was refused. The text is shown to the person. */
export class Refused extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
  }
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const newToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const hashOf = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");

/** How emails are compared: Unicode look-alikes of the same letters and upper case don't make another account. */
export const emailKey = (email: string) => email.trim().normalize("NFKC").toLowerCase().normalize("NFKC");

export function checkEmail(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim().normalize("NFC") : "";
  if (!email) throw new Refused("Enter an email address.", "email");
  const key = emailKey(email);
  if (email.length > 254 || key.length > 254 || /[\p{C}\p{Z}"<>(),;:\\[\]]/u.test(key) || !/^[^@]{1,64}@[^@.]+(\.[^@.]+)+$/.test(key)) {
    throw new Refused("This doesn't look like an email address.", "email");
  }
  return email;
}

export function checkName(raw: unknown): string {
  // Without control and direction characters, which could make a name look like another one.
  const name = typeof raw === "string" ? raw.normalize("NFC").replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim() : "";
  if (!name) throw new Refused("Enter a name.", "name");
  if ([...name].length > 80) throw new Refused("Use at most 80 characters.", "name");
  return name;
}

export class Accounts {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  /** In one transaction that starts out writing: also another process (the reset command) has to wait. */
  private once<T>(f: () => T): T {
    return this.db.transaction(f).immediate();
  }

  // ---- people ----

  user(id: string): UserRow | null {
    return this.db.query<UserRow, [string]>("SELECT * FROM users WHERE id = ?").get(id);
  }

  byEmail(email: string): UserRow | null {
    return this.db.query<UserRow, [string]>("SELECT * FROM users WHERE email_key = ?").get(emailKey(email));
  }

  people(): UserRow[] {
    return this.db.query<UserRow, []>("SELECT * FROM users WHERE email_key IS NOT NULL ORDER BY created_at, rowid").all();
  }

  /** Disabled ones count: what can't be used any more doesn't open the setup again. */
  hasAdmin(): boolean {
    return this.db.query("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get() !== null;
  }

  /** The hash of someone's password, or null: no such account, or one without a password. */
  passwordHash(userId: string): string | null {
    return this.db.query<{ secret: string }, [string]>("SELECT secret FROM sign_in_methods WHERE user_id = ? AND kind = 'password'").get(userId)?.secret ?? null;
  }

  private insert(a: NewAccount, role: AccountRole): UserRow {
    const key = emailKey(a.email);
    if (this.byEmail(a.email)) throw new Refused("There is already an account with this email.", "email");
    const [id, now] = [newId(), this.now()];
    this.db.query("INSERT INTO users (id, name, email, email_key, role, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, a.name, a.email, key, role, now);
    this.setHash(id, a.passwordHash);
    return this.user(id)!;
  }

  private setHash(userId: string, hash: string) {
    this.db.query(`INSERT INTO sign_in_methods (user_id, kind, secret, created_at) VALUES (?1, 'password', ?2, ?3)
      ON CONFLICT (user_id, kind) DO UPDATE SET secret = ?2`).run(userId, hash, this.now());
  }

  /**
   * The first account. `open` is asked inside the transaction. The user of the versions without accounts goes in the
   * same step, with all it has.
   */
  createFirstAdmin(a: NewAccount, open: () => boolean): UserRow {
    return this.once(() => {
      if (this.hasAdmin()) throw new Refused("The admin account exists already. Sign in instead.");
      if (!open()) throw new Refused("Setup is closed. Restart the service to open it again.");
      for (const u of this.db.query<{ id: string }, []>("SELECT id FROM users WHERE email_key IS NULL").all()) this.deleteRows(u.id);
      return this.insert(a, "admin");
    });
  }

  rename(id: string, name: string) {
    this.db.query("UPDATE users SET name = ? WHERE id = ?").run(name, id);
  }

  /** A new password. All the person's sessions end. */
  setPassword(id: string, hash: string) {
    this.once(() => {
      this.setHash(id, hash);
      this.endSessions(id);
    });
  }

  /** There must always be an admin who can sign in. */
  private keepAnAdmin(id: string) {
    const other = this.db.query("SELECT 1 FROM users WHERE role = 'admin' AND disabled = 0 AND id <> ? LIMIT 1").get(id);
    if (!other) throw new Refused("This is the only admin. Make someone else an admin first.");
  }

  setDisabled(id: string, disabled: boolean) {
    this.once(() => {
      if (disabled) {
        this.keepAnAdmin(id);
        this.endSessions(id);
        this.db.query("DELETE FROM invites WHERE created_by = ?").run(id);
      }
      this.db.query("UPDATE users SET disabled = ? WHERE id = ?").run(disabled ? 1 : 0, id);
    });
  }

  setRole(id: string, role: AccountRole) {
    this.once(() => {
      if (role !== "admin") {
        this.keepAnAdmin(id);
        this.db.query("DELETE FROM invites WHERE created_by = ?").run(id);
      }
      this.db.query("UPDATE users SET role = ? WHERE id = ?").run(role, id);
    });
  }

  /** The account and everything it has. Its images are left in `filesToRemove`. */
  remove(id: string) {
    this.once(() => {
      this.keepAnAdmin(id);
      this.deleteRows(id);
    });
  }

  private deleteRows(id: string) {
    this.db.query("INSERT OR IGNORE INTO files_to_remove (file) SELECT file FROM attachments WHERE user_id = ?").run(id);
    detachUsage(this.db, id);
    this.db.query("DELETE FROM users WHERE id = ?").run(id); // the rest hangs on it (ON DELETE CASCADE)
  }

  chatIds(userId: string): string[] {
    return this.db.query<{ id: string }, [string]>("SELECT id FROM chats WHERE user_id = ?").all(userId).map((r) => r.id);
  }

  filesToRemove(): string[] {
    return this.db.query<{ file: string }, []>("SELECT file FROM files_to_remove").all().map((r) => r.file);
  }

  fileRemoved(file: string) {
    this.db.query("DELETE FROM files_to_remove WHERE file = ?").run(file);
  }

  // ---- sessions ----

  /** Signs someone in; returns the token for the cookie. */
  startSession(userId: string): string {
    const [token, now] = [newToken(), this.now()];
    this.db.query("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(hashOf(token), userId, now, now + SESSION_IDLE_MS);
    this.db.query("UPDATE users SET last_used_at = ? WHERE id = ?").run(now, userId);
    return token;
  }

  /** Who a token belongs to. `session` names it from here on. */
  session(token: string | null): { user: UserRow; session: string } | null {
    if (!token || !TOKEN.test(token)) return null;
    const session = hashOf(token);
    const user = this.sessionUser(session);
    return user && { user, session };
  }

  sessionUser(session: string): UserRow | null {
    return this.db.query<UserRow, [string, number]>(
      "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0",
    ).get(session, this.now());
  }

  /** The session was used. True: it now lasts longer, so its cookie has to as well. */
  touch(user: UserRow, session: string): boolean {
    const now = this.now();
    if (now - (user.last_used_at ?? 0) >= SEEN_MS) this.db.query("UPDATE users SET last_used_at = ? WHERE id = ?").run(now, user.id);
    return this.db.query("UPDATE sessions SET expires_at = min(?1, created_at + ?2) WHERE token_hash = ?3 AND min(?1, created_at + ?2) >= expires_at + ?4")
      .run(now + SESSION_IDLE_MS, SESSION_MAX_MS, session, RENEW_MS).changes > 0;
  }

  endSession(session: string) {
    this.db.query("DELETE FROM sessions WHERE token_hash = ?").run(session);
  }

  endSessions(userId: string) {
    this.db.query("DELETE FROM sessions WHERE user_id = ?").run(userId);
  }

  // ---- invites ----

  createInvite(by: string, email: string | null): { invite: InviteRow; token: string } {
    if (email && this.byEmail(email)) throw new Refused("There is already an account with this email.", "email");
    const [token, now] = [newToken(), this.now()];
    const invite: InviteRow = { id: newId(), email, created_at: now, expires_at: now + INVITE_MS };
    this.db.query("INSERT INTO invites (id, token_hash, email, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(invite.id, hashOf(token), email, by, now, invite.expires_at);
    return { invite, token };
  }

  invites(): InviteRow[] {
    return this.db.query<InviteRow, [number]>("SELECT id, email, created_at, expires_at FROM invites WHERE expires_at > ? ORDER BY created_at DESC, rowid DESC").all(this.now());
  }

  withdrawInvite(id: string): boolean {
    return this.db.query("DELETE FROM invites WHERE id = ?").run(id).changes > 0;
  }

  /** The invite a token is for, while it can be used. */
  invite(token: unknown): InviteRow | null {
    if (typeof token !== "string" || !TOKEN.test(token)) return null;
    return this.db.query<InviteRow, [string, number]>("SELECT id, email, created_at, expires_at FROM invites WHERE token_hash = ? AND expires_at > ?").get(hashOf(token), this.now());
  }

  /** Uses up the invite and makes its account: both or neither. */
  acceptInvite(token: unknown, a: NewAccount): UserRow {
    return this.once(() => {
      const invite = this.invite(token);
      if (!invite) throw new Refused(INVITE_GONE);
      if (invite.email && emailKey(invite.email) !== emailKey(a.email)) throw new Refused("This invite is for another email address.", "email");
      const user = this.insert(a, "user");
      this.withdrawInvite(invite.id);
      return user;
    });
  }

  sweep() {
    this.db.query("DELETE FROM sessions WHERE expires_at <= ?").run(this.now());
    this.db.query("DELETE FROM invites WHERE expires_at <= ?").run(this.now());
  }
}

export const INVITE_GONE = "This invite link has been used, withdrawn or has expired. Ask for a new one.";
