// API keys in the app: everyone's own, and for admins everyone's, to switch one off. They all need a session: with an API
// key nobody can make, change or even see keys. The key itself goes out once, in the answer that made it.

import { Refused, type Accounts } from "../accounts/store.ts";
import { admin, HttpError, json, type Route, signedIn } from "../http.ts";
import type { Offer } from "../outside/setup.ts";
import { type KeyRow, type Keys, MAX_KEYS } from "./store.ts";

const view = (k: KeyRow) => ({ id: k.id, name: k.name, tail: k.tail, off: k.off === 1, createdAt: k.created_at, lastUsedAt: k.last_used_at });

export interface KeyDeps {
  keys: Keys;
  accounts: Accounts;
  /** A key was deleted or switched off: what still runs with it ends. */
  changed(): void;
  /** The models a key opens. */
  models(): Omit<Offer, "others">[];
}

export function keyRoutes({ keys, accounts, changed, models }: KeyDeps): Route[] {
  const found = <T>(k: T | null | false): T => {
    if (!k) throw new HttpError(404, "This key doesn't exist any more.");
    return k;
  };
  const list = (userId: string) => ({ keys: keys.of(userId).map(view), max: MAX_KEYS });
  const guarded = (r: Route): Route => ({
    ...r,
    run(...a) {
      try {
        return r.run(...a);
      } catch (err) {
        if (err instanceof Refused) throw new HttpError(err.field ? 400 : 409, err.message, err.field);
        throw err;
      }
    },
  });
  const owner = (id: string) => {
    if (!accounts.user(id)) throw new HttpError(404, "This account doesn't exist any more.");
    return id;
  };

  return [
    signedIn("GET", "/api/keys", (_c, me) => json({ ...list(me.user.id), models: models() })),
    signedIn("POST", "/api/keys", (c, me) => {
      const { row, key } = keys.create(me.user.id, c.body.name);
      return json({ key: view(row), secret: key }, 201);
    }),
    signedIn("PATCH", "/api/keys/:id", (c, me) => json({ key: view(found(keys.rename(me.user.id, c.params.id!, c.body.name))) })),
    signedIn("DELETE", "/api/keys/:id", (c, me) => {
      found(keys.remove(me.user.id, c.params.id!));
      changed();
      return json({ ok: true });
    }),

    admin("GET", "/api/admin/people/:id/keys", (c) => json(list(owner(c.params.id!)))),
    admin("PATCH", "/api/admin/people/:id/keys/:key", (c) => {
      if (typeof c.body.off !== "boolean") throw new HttpError(400, "nothing to change");
      const k = found(keys.switch(owner(c.params.id!), c.params.key!, c.body.off));
      changed();
      return json({ key: view(k) });
    }),
  ].map(guarded);
}
