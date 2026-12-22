// Shared by the tests that need someone signed in.

import type { App } from "../src/app.ts";
import type { AccountRole, UserRow } from "../src/accounts/store.ts";
import { newId, type Store } from "../src/db.ts";

/** An account without a password, straight into the database. */
export function addUser(store: Store, name = "Someone", role: AccountRole = "user"): UserRow {
  const id = newId();
  const email = `${id.toLowerCase()}@example.com`;
  store.db.query("INSERT INTO users (id, name, email, email_key, role, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, name, email, email, role, Date.now());
  return store.db.query<UserRow, [string]>("SELECT * FROM users WHERE id = ?").get(id)!;
}

/** `fetch` as a new person, signed in. */
export function fetchAs(app: App, name = "Someone", role: AccountRole = "user"): typeof fetch {
  const cookie = `chat-session=${app.accounts.startSession(addUser(app.store, name, role).id)}`;
  return ((input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("cookie", cookie);
    return globalThis.fetch(input, { ...init, headers });
  }) as unknown as typeof fetch;
}
