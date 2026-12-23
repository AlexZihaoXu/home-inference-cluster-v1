// API keys (INF-11): made by people for their own programs, which use them at /v1 (outside/api.ts) and nowhere else.
//
// A key is 43 random letters and digits (256 bits) after a prefix that people and secret scanners recognise. It exists only
// in the answer that made it: what is stored is its SHA-256. A slow hash is for secrets that can be guessed; nobody can go
// through 2^256 keys. It is looked up by that hash, so how long a look-up takes says nothing about any key.

import type { Database } from "bun:sqlite";
import { checkName, Refused } from "../accounts/store.ts";
import { newId } from "../db.ts";

export interface KeyRow {
  id: string;
  user_id: string;
  name: string;
  tail: string;
  /** Switched off by an admin. */
  off: number;
  created_at: number;
  last_used_at: number | null;
}

/** "sk-" is what other programs expect of a key; the rest says whose it is. */
export const KEY_PREFIX = "sk-inf-";
const FORM = new RegExp(`^${KEY_PREFIX}[0-9A-Za-z]{43}$`);
/** Keys one person can have. */
export const MAX_KEYS = 20;
export const MAX_KEY_NAME = 60;
/** "Last used" is written at most this often. */
const SEEN_MS = 60_000;

export const hashOfKey = (key: string) => new Bun.CryptoHasher("sha256").update(key).digest("hex");

/** Why a key doesn't work. "unknown" also stands for one that was deleted, or whose owner was removed. */
export type NoUse = "unknown" | "off" | "owner-disabled" | "owner-password";

const COLUMNS = "k.id, k.user_id, k.name, k.tail, k.off, k.created_at, k.last_used_at";

export class Keys {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  private once<T>(f: () => T): T {
    return this.db.transaction(f).immediate();
  }

  /** Someone's keys, the newest first. */
  of(userId: string): KeyRow[] {
    return this.db.query<KeyRow, [string]>(`SELECT ${COLUMNS} FROM api_keys k WHERE user_id = ? ORDER BY created_at DESC, rowid DESC`).all(userId);
  }

  get(userId: string, id: string): KeyRow | null {
    return this.db.query<KeyRow, [string, string]>(`SELECT ${COLUMNS} FROM api_keys k WHERE user_id = ? AND id = ?`).get(userId, id);
  }

  /** What it's called now; null when it was deleted. */
  nameOf(id: string): string | null {
    return this.db.query<{ name: string }, [string]>("SELECT name FROM api_keys WHERE id = ?").get(id)?.name ?? null;
  }

  /** Whether its owner wants answers to programs at an even pace (outside/even.ts). Asked while they run: it can change. */
  evenFor(userId: string): boolean {
    return this.db.query<{ even_api: number }, [string]>("SELECT even_api FROM users WHERE id = ?").get(userId)?.even_api === 1;
  }

  private nameFor(userId: string, raw: unknown, except = ""): string {
    const name = checkName(raw);
    if ([...name].length > MAX_KEY_NAME) throw new Refused(`Use at most ${MAX_KEY_NAME} characters.`, "name");
    // Two of the same name couldn't be told apart in the usage pages.
    if (this.of(userId).some((k) => k.id !== except && k.name.toLowerCase() === name.toLowerCase())) throw new Refused("You already have a key with this name.", "name");
    return name;
  }

  /** The key itself is only ever in this answer. */
  create(userId: string, rawName: unknown): { row: KeyRow; key: string } {
    return this.once(() => {
      const name = this.nameFor(userId, rawName);
      if (this.of(userId).length >= MAX_KEYS) throw new Refused(`You can have at most ${MAX_KEYS} keys. Delete one you no longer use first.`);
      const [id, key] = [newId(), KEY_PREFIX + newId(43)];
      this.db.query("INSERT INTO api_keys (id, user_id, name, hash, tail, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, userId, name, hashOfKey(key), key.slice(-4), this.now());
      return { row: this.get(userId, id)!, key };
    });
  }

  /** What it has used is shown under the new name from now on, too. Null: there is no such key. */
  rename(userId: string, id: string, rawName: unknown): KeyRow | null {
    return this.once(() => {
      if (!this.get(userId, id)) return null;
      const name = this.nameFor(userId, rawName, id);
      this.db.query("UPDATE api_keys SET name = ? WHERE id = ?").run(name, id);
      this.db.query("UPDATE usage_lines SET key_name = ? WHERE key_id = ?").run(name, id);
      return this.get(userId, id);
    });
  }

  /** What it has used stays, under its last name. */
  remove(userId: string, id: string): boolean {
    return this.db.query("DELETE FROM api_keys WHERE user_id = ? AND id = ?").run(userId, id).changes > 0;
  }

  switch(userId: string, id: string, off: boolean): KeyRow | null {
    this.db.query("UPDATE api_keys SET off = ? WHERE user_id = ? AND id = ?").run(off ? 1 : 0, userId, id);
    return this.get(userId, id);
  }

  /** Which key this is, if it works right now. */
  find(key: string): KeyRow | NoUse {
    return FORM.test(key) ? this.check("k.hash", hashOfKey(key)) : "unknown";
  }

  /** The same for one that was found before. */
  stillWorks(id: string): KeyRow | NoUse {
    return this.check("k.id", id);
  }

  private check(by: "k.hash" | "k.id", value: string): KeyRow | NoUse {
    const r = this.db.query<KeyRow & { disabled: number; must_change_password: number }, [string]>(
      `SELECT ${COLUMNS}, u.disabled, u.must_change_password FROM api_keys k JOIN users u ON u.id = k.user_id WHERE ${by} = ?`,
    ).get(value);
    if (!r) return "unknown";
    const { disabled, must_change_password, ...row } = r;
    return row.off ? "off" : disabled ? "owner-disabled" : must_change_password ? "owner-password" : row;
  }

  used(k: KeyRow) {
    const now = this.now();
    if (now - (k.last_used_at ?? 0) >= SEEN_MS) this.db.query("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(now, k.id);
  }
}
