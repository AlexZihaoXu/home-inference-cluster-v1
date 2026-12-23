// Who may come in where people sign in with Google (INF-12): the list that admins keep, and the first admin, whose address
// is in the server's config, so that nobody else can be first on a public address.
//
// Being taken off the list is being disabled (Accounts.setDisabled): sessions end, API keys and shared links stop, chats and
// files stay. Being put back on it is being enabled. There is no second mechanism.

import type { Database } from "bun:sqlite";
import { newId } from "../db.ts";
import type { GooglePerson } from "./google.ts";
import { type Accounts, checkEmail, checkName, Refused, type UserRow } from "./store.ts";

/** Entries the list can have, and lines that are read at once. */
export const MAX_LISTED = 1000;

interface AllowedRow {
  id: string;
  email: string;
  note: string;
  /** The admin's account, which can be gone by now. Null: put there on the server. */
  added_by: string | null;
  created_at: number;
}

/**
 * An address the way the list compares it: without spaces around it, in lower case, and nothing more. Google may treat
 * a.b@gmail.com and ab@gmail.com as one; here they are two, so that nothing lets in an address nobody wrote down. Other
 * letters than ASCII are refused: some look like, or turn into, those of another address.
 */
export function listedEmail(raw: unknown): string {
  // Before anything else touches it: already the usual Unicode clean-up makes a "k" of the Kelvin sign.
  if (typeof raw === "string" && /[^\x21-\x7e]/.test(raw.trim())) throw new Refused("Use a plain email address, without spaces or special letters.", "email");
  return checkEmail(raw).toLowerCase();
}

export interface Listed { email: string; note: string }

/** People as lines of "email | note". Empty lines and those that start with # don't count. One wrong line refuses them all,
 * by its number: the text doesn't say the address, because it can end up in a log. */
export function readPeople(text: string): Listed[] {
  const people: Listed[] = [];
  for (const [i, raw] of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const bar = line.indexOf("|");
    const note = bar < 0 ? "" : line.slice(bar + 1).trim();
    try {
      people.push({ email: listedEmail(bar < 0 ? line : line.slice(0, bar)), note: note && checkName(note) });
    } catch (err) {
      if (err instanceof Refused) throw new Refused(`Line ${i + 1}: ${err.message}`, "people");
      throw err;
    }
    if (people.length > MAX_LISTED) throw new Refused(`Line ${i + 1}: at most ${MAX_LISTED} people.`, "people");
  }
  if (!people.length) throw new Refused("Enter at least one email address.", "people");
  return people;
}

/** A valid Google account whose address isn't on the list. */
export class NotListed extends Error {}

export class AllowedPeople {
  /** `firstAdmin`: as listedEmail() writes it. */
  constructor(private readonly db: Database, private readonly accounts: Accounts, private readonly firstAdmin: string, private readonly now: () => number = Date.now) {}

  private once<T>(f: () => T): T {
    return this.db.transaction(f).immediate();
  }

  isFirst = (u: UserRow) => u.email_key === this.firstAdmin;

  has(email: string | null): boolean {
    return email !== null && (email === this.firstAdmin || this.db.query("SELECT 1 FROM allowed_people WHERE email = ?").get(email) !== null);
  }

  get(id: string): AllowedRow | null {
    return this.db.query<AllowedRow, [string]>("SELECT * FROM allowed_people WHERE id = ?").get(id);
  }

  /** In the order they were added. `by`: the name of the admin who did it, if that account is still there. */
  all(): Array<AllowedRow & { by: string | null }> {
    return this.db.query<AllowedRow & { by: string | null }, []>("SELECT p.*, u.name AS by FROM allowed_people p LEFT JOIN users u ON u.id = p.added_by ORDER BY p.created_at, p.rowid").all();
  }

  /** All of them or, when it would get too long, none. Who is there already stays as they are. Someone who was taken off
   * gets their account back, as a member. `by`: null from the server. */
  add(people: readonly Listed[], by: string | null): { added: number; already: number } {
    return this.once(() => {
      let added = 0;
      for (const { email, note } of people) {
        if (!this.db.query("INSERT OR IGNORE INTO allowed_people (id, email, note, added_by, created_at) VALUES (?, ?, ?, ?, ?)").run(newId(), email, note, by, this.now()).changes) continue;
        added++;
        // An admin who was taken off comes back as a member: being on the list is one thing, being an admin another.
        this.db.query("UPDATE users SET disabled = 0, role = 'user' WHERE email_key = ? AND disabled = 1").run(email);
      }
      if (this.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM allowed_people").get()!.n > MAX_LISTED) throw new Refused(`At most ${MAX_LISTED} people can be on the list.`, "people");
      return { added, already: people.length - added };
    });
  }

  /** Off the list, and shut out in the same step. Returns their account, if they have one: replies being written for it are
   * still to be stopped. */
  remove(id: string): UserRow | null {
    return this.once(() => {
      const row = this.get(id);
      if (!row) throw new Refused("This address isn't on the list any more.");
      if (row.email === this.firstAdmin) throw new Refused("This is the first admin, who is named in the server's config.");
      this.db.query("DELETE FROM allowed_people WHERE id = ?").run(id);
      const user = this.accounts.byEmail(row.email);
      if (user) this.accounts.setDisabled(user.id, true);
      return user;
    });
  }

  /** Whose account this is, made now if it's their first time. In one step with looking at the list, so nobody who is taken
   * off it at this moment gets in, and two first sign-ins at once make one account. */
  enter(p: GooglePerson): UserRow {
    return this.once(() => {
      let email: string;
      try {
        email = listedEmail(p.email);
      } catch {
        throw new NotListed();
      }
      if (!this.has(email)) throw new NotListed();
      const user = this.accountOf(email, p);
      if (email === this.firstAdmin) {
        // Whatever happened to the account under another config: the one named there gets in, as an admin.
        this.db.query("UPDATE users SET role = 'admin', disabled = 0 WHERE id = ?").run(user.id);
      } else if (user.disabled) throw new Refused("This account is disabled. Ask the admin.");
      // From a time with passwords. The one they were given was never theirs, so it goes.
      if (user.must_change_password) this.accounts.dropPassword(user.id);
      return this.accounts.user(user.id)!;
    });
  }

  /**
   * The account belongs to a Google account, not to an address. An address can get a new owner: a company gives it to the
   * next person of that name, or a domain is sold. The list still has it, and Google rightly says that the new owner has it,
   * but the chats behind it are someone else's. So a second Google account with the same address stays out, until an admin
   * has deleted the old account.
   *
   * It's Google's id that counts, not the token's `sub`, which is the id in Firebase. That one is the same for both owners
   * where Firebase joins accounts by address, and a new one for the same person if they are ever deleted from the Firebase
   * project, which other apps use too.
   */
  private accountOf(email: string, p: GooglePerson): UserRow {
    const [mine, there] = [this.accounts.byMethod("google", p.google), this.accounts.byEmail(email)];
    if (mine && !there) {
      // The same Google account under a new address, which an admin has put on the list as well.
      this.db.query("UPDATE users SET email = ?1, email_key = ?1 WHERE id = ?2").run(email, mine.id);
      return mine;
    }
    if (mine && there && mine.id === there.id) return mine;
    if (mine || (there && this.accounts.hasMethod(there.id, "google"))) throw new Refused("This address belongs to the account of another Google account here. Ask the admin.");
    // One an admin made for this address, when people had passwords: it's theirs.
    const user = there ?? this.accounts.insert({ name: this.nameFor(email, p.name), email }, "user");
    this.accounts.addMethod(user.id, "google", p.google);
    return user;
  }

  private nameFor(email: string, name: string): string {
    const note = this.db.query<{ note: string }, [string]>("SELECT note FROM allowed_people WHERE email = ?").get(email)?.note;
    for (const n of [name, note]) {
      try {
        return checkName([...(n ?? "")].slice(0, 80).join(""));
      } catch {
        // the next one
      }
    }
    return email.split("@")[0]!;
  }

  /** At the start: with an older database, or another first admin in the config, there can be accounts that nobody has put on
   * the list. They are shut out like those taken off it, and sessions from before Google end. Returns how many. */
  shutOutOthers(): number {
    return this.once(() => {
      const others = this.accounts.people().filter((u) => !u.disabled && !this.has(u.email_key));
      for (const u of others) this.accounts.setDisabled(u.id, true, true);
      this.db.query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE must_change_password = 1) OR user_id NOT IN (SELECT user_id FROM sign_in_methods WHERE kind = 'google')").run();
      return others.length;
    });
  }
}
