// The account part of the API (INF-8): the first admin, signing in and out, one's own account, and for admins everyone's.
// Emails, passwords and tokens never go into the log.

import type { Config } from "../config.ts";
import { admin, anyone, type Call, fail, HttpError, json, type Me, type Route, signedIn, withTemporaryPassword } from "../http.ts";
import { parseIPv4, parseIPv6 } from "../web/ip.ts";
import { type AllowedPeople, NotListed, readPeople } from "./allowed.ts";
import { readZone } from "./clock.ts";
import { checkToken, claimedEmail, type GoogleKeys, KeysUnreachable, TokenRefused } from "./google.ts";
import { Busy, checkPassword, Passwords, temporaryPassword } from "./passwords.ts";
import { type Accounts, checkEmail, checkName, emailKey, Refused, SESSION_IDLE_MS, type UserRow } from "./store.ts";
import { Throttle } from "./throttle.ts";

/** While there is no admin, whoever opens the page first can become it: only for a while after the start. */
export class Setup {
  private readonly started: number;
  private readonly timer: ReturnType<typeof setTimeout> | undefined;

  /** `clock`: ms, never set back (not the time of day, which can be). */
  constructor(private readonly accounts: Accounts, private readonly windowS: number, private readonly clock: () => number) {
    this.started = clock();
    if (accounts.hasAdmin()) return;
    if (windowS === 0) {
      console.log("setup: there is no admin account, and admin_setup_window_s is 0: it can't be created");
      return;
    }
    console.log(`setup: OPEN for ${windowS} s: there is no admin account yet, and whoever opens the page can create it`);
    this.timer = setTimeout(() => {
      if (!accounts.hasAdmin()) console.log("setup: CLOSED: no admin account was created in time; restart the service to open it again");
    }, windowS * 1000);
    this.timer.unref?.();
  }

  private leftMs = () => this.started + this.windowS * 1000 - this.clock();
  isOpen = () => this.leftMs() > 0;

  state(): { state: "open"; secondsLeft: number } | { state: "closed" | "done" } {
    if (this.accounts.hasAdmin()) return { state: "done" };
    return this.isOpen() ? { state: "open", secondsLeft: Math.ceil(this.leftMs() / 1000) } : { state: "closed" };
  }

  stop() {
    clearTimeout(this.timer);
  }
}

/** The session cookie. Over HTTPS the browser itself makes sure (`__Host-`) that no other site on the domain can set it. */
export class SessionCookie {
  private readonly name: string;
  constructor(private readonly https: boolean) {
    this.name = https ? "__Host-chat-session" : "chat-session";
  }
  read(req: Request): string | null {
    for (const part of (req.headers.get("cookie") ?? "").split(";")) {
      const i = part.indexOf("=");
      if (i > 0 && part.slice(0, i).trim() === this.name) return part.slice(i + 1).trim();
    }
    return null;
  }
  /** Null: remove it. */
  header(token: string | null): string {
    return `${this.name}=${token ?? ""}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? SESSION_IDLE_MS / 1000 : 0}${this.https ? "; Secure" : ""}`;
  }
}

/** Who is guessing passwords. An IPv6 user has a whole /64. */
export function clientAddress(req: Request, connection: string | undefined, header: string | undefined): string {
  // The proxy's own entry is the last one; those before it came with the request.
  const raw = (header && req.headers.get(header)?.split(",").at(-1)?.trim()) || connection || "";
  if (parseIPv4(raw)) return raw;
  const b = parseIPv6(raw.replace(/%.*$/, ""));
  if (!b) return "unknown";
  if (b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff) return b.slice(12).join(".");
  return `${Buffer.from(b.slice(0, 8)).toString("hex")}/64`;
}

const me = (u: UserRow) => ({ id: u.id, name: u.name, email: u.email, role: u.role, mustChangePassword: u.must_change_password === 1, evenApi: u.even_api === 1, timeZone: u.time_zone });
const person = (u: UserRow) => ({ id: u.id, name: u.name, email: u.email, role: u.role, mustChangePassword: u.must_change_password === 1, disabled: u.disabled === 1, createdAt: u.created_at, lastUsedAt: u.last_used_at });

export interface AccountDeps {
  config: Config;
  /** What the app is called (settings.ts). */
  appName: () => string;
  accounts: Accounts;
  cookie: SessionCookie;
  /** Null where people sign in with Google: there the config names the first admin. */
  setup: Setup | null;
  /** Null where people sign in with a password. */
  google: { allowed: AllowedPeople; keys: GoogleKeys; /** The time of day. */ now: () => number } | null;
  /** ms, never set back. */
  clock: () => number;
  /** What this browser keeps when its session is replaced: its notifications. Called before, and what it returns with the new session. */
  carryOver(session: string): (next: string) => void;
  /** Sessions have ended: close their streams. */
  sessionsEnded(): void;
  /** Stops the replies being written for someone. */
  stopReplies(userId: string): void;
  /** Deletes an account with all its data. */
  removeAccount(userId: string): void;
  /** Image files of deleted accounts are still on the disk. */
  removeLeftFiles(): void;
}

export function accountRoutes(d: AccountDeps): Route[] {
  const { accounts, cookie, setup, google, config } = d;
  const passwords = new Passwords();
  const throttle = new Throttle(d.clock);

  /** Signs in on this browser. A session it already has ends. */
  function enter(c: Call, user: UserRow, status = 200, begun: (session: string) => void = () => {}): Response {
    const old = accounts.session(cookie.read(c.req));
    if (old) accounts.endSession(old.session);
    const token = accounts.startSession(user.id);
    begun(accounts.session(token)!.session);
    d.sessionsEnded();
    return json({ user: me(user) }, status, { "Set-Cookie": cookie.header(token) });
  }

  const addressOf = (c: Call) => clientAddress(c.req, c.server.requestIP(c.req)?.address, config.clientAddressHeader);

  /** Counts a try, or says how long to wait first. */
  function begin(account: string, address: string, tooMany: string) {
    const t = throttle.begin(account, address);
    if ("passed" in t) return t;
    const s = Math.ceil(t.waitMs / 1000);
    const wait = s < 90 ? `${s} second${s === 1 ? "" : "s"}` : `${Math.ceil(s / 60)} minutes`;
    throw new HttpError(429, `${tooMany} Try again in ${wait}.`, undefined, { "Retry-After": String(s) });
  }

  /** Is this the account's password? Counts as a try for its email from this address. */
  async function tryPassword(c: Call, email: string, password: string, hash: string | null): Promise<boolean> {
    const t = begin(emailKey(email).slice(0, 254), addressOf(c), "Too many wrong tries.");
    try {
      const ok = await passwords.matches(password, hash);
      if (ok) t.passed();
      return ok;
    } catch (err) {
      t.undo();
      throw err;
    }
  }

  const text = (v: unknown) => (typeof v === "string" ? v : "");

  /** Turns the reasons of the account code into answers. */
  const guarded = (r: Route): Route => ({
    ...r,
    async run(c, who, chat) {
      try {
        return await r.run(c, who, chat);
      } catch (err) {
        if (err instanceof Refused) throw new HttpError(err.field ? 400 : 409, err.message, err.field);
        if (err instanceof Busy) throw new HttpError(503, "Many people are signing in right now. Try again in a moment.");
        throw err;
      }
    },
  });

  /** Someone else's account, for an admin to change. */
  function other(c: Call, who: Me): UserRow {
    const u = accounts.user(c.params.id!);
    if (!u) throw new HttpError(404, "This account doesn't exist any more.");
    if (u.id === who.user.id) throw new HttpError(409, "Another admin has to do this for your own account.");
    return u;
  }

  /** After waiting for something: the session can have ended, and the role can have changed. */
  function stillAdmin(who: Me) {
    who.check();
    if (accounts.user(who.user.id)?.role !== "admin") throw new HttpError(403, "Only for admins.");
  }

  /** Where people sign in with Google these don't exist, whatever the page shows. */
  const withPasswords = (r: Route): Route => (google ? { ...r, run: () => fail(403, "People sign in with Google here.") } : r);

  /** The first admin is safe from the others: nobody could undo it from inside. */
  function notFirst(u: UserRow) {
    if (google?.allowed.isFirst(u)) throw new Refused("This is the first admin, who is named in the server's config.");
  }

  /** Signing in with Google, and the list of who may. */
  function googleRoutes({ allowed, keys, now }: NonNullable<AccountDeps["google"]>): Route[] {
    const list = () => {
      const people = new Map(accounts.people().map((u) => [u.email_key, u]));
      const listed = allowed.all().map((a) => ({ id: a.id as string | null, email: a.email, note: a.note, addedAt: a.created_at as number | null, addedBy: a.by, fromServer: a.added_by === null }));
      const first = config.google!.firstAdminEmail;
      if (!listed.some((a) => a.email === first)) listed.unshift({ id: null, email: first, note: "", addedAt: null, addedBy: null, fromServer: true });
      const all = listed.map((a) => {
        const u = people.get(a.email);
        people.delete(a.email);
        return { ...a, first: a.email === first, person: u ? person(u) : null };
      });
      /** `former`: with an account, but not on the list (any more). */
      return json({ people: all, former: [...people.values()].map(person) });
    };

    return [
      anyone("POST", "/api/sign-in/google", async (c) => {
        // By address alone: there is nothing to guess here, so a stranger's tries must not slow down whose email they name.
        const address = addressOf(c);
        const t = begin(JSON.stringify(["google", address, claimedEmail(c.body.token)]), address, "Too many tries.");
        try {
          const user = allowed.enter(await checkToken(c.body.token, config.google!.firebase.projectId, keys, now));
          t.passed();
          return enter(c, user);
        } catch (err) {
          if (err instanceof KeysUnreachable) {
            t.undo();
            throw new HttpError(503, "Google can't be reached to check who you are. Try again in a moment.");
          }
          // `field`: it's about the address, which the page says.
          if (err instanceof NotListed) throw new HttpError(403, "You're not on the list.", "email");
          if (err instanceof Refused) throw new HttpError(403, err.message);
          if (!(err instanceof TokenRefused)) throw err;
          console.warn(`google sign-in: a token was refused (${err.message})`);
          throw new HttpError(403, "That didn't work. Try again.");
        }
      }),

      admin("GET", "/api/admin/allowed", list),
      admin("POST", "/api/admin/allowed", (c, who) => {
        const { added } = allowed.add(readPeople(text(c.body.people)), who.user.id);
        if (added === 0) throw new Refused("Already on the list.", "people");
        return list();
      }),
      admin("DELETE", "/api/admin/allowed/:id", (c, who) => {
        if (allowed.get(c.params.id!)?.email === who.user.email_key) throw new HttpError(409, "Another admin has to do this for your own account.");
        const user = allowed.remove(c.params.id!);
        if (user) d.stopReplies(user.id);
        d.sessionsEnded();
        return list();
      }),
    ];
  }

  return [
    anyone("GET", "/api/session", (c) => {
      const s = accounts.session(cookie.read(c.req));
      return json({ product: d.appName(), user: s && me(s.user), setup: setup?.state() ?? { state: "done" }, ...(config.google && { google: config.google.firebase }) });
    }),

    withPasswords(anyone("POST", "/api/setup", async (c) => {
      if (!setup) throw new HttpError(404, "not found");
      const now = setup.state().state;
      if (now === "done") throw new Refused("The admin account exists already. Sign in instead.");
      if (now === "closed") throw new Refused("Setup is closed. Restart the service to open it again.");
      const [name, email] = [checkName(c.body.name), checkEmail(c.body.email)];
      const passwordHash = await passwords.hash(checkPassword(c.body.password));
      const user = accounts.createFirstAdmin({ name, email, passwordHash }, setup.isOpen);
      setup.stop();
      console.log("setup: DONE: the admin account was created; data from before accounts was deleted");
      d.removeLeftFiles();
      return enter(c, user, 201);
    })),

    withPasswords(anyone("POST", "/api/sign-in", async (c) => {
      const [email, password] = [text(c.body.email), text(c.body.password)];
      if (!email.trim()) throw new Refused("Enter your email address.", "email");
      if (!password) throw new Refused("Enter your password.", "password");
      const user = accounts.byEmail(email);
      const hash = user && accounts.passwordHash(user.id);
      const ok = await tryPassword(c, email, password, hash);
      // Looked up again: the password or the account may have changed meanwhile.
      const now = ok && user ? accounts.user(user.id) : null;
      if (!now || accounts.passwordHash(now.id) !== hash) throw new HttpError(403, "Wrong email or password.", "password");
      if (now.disabled) throw new HttpError(403, "This account is disabled. Ask the admin.");
      return enter(c, now);
    })),

    ...(google ? googleRoutes(google) : []),

    anyone("POST", "/api/sign-out", (c) => {
      const s = accounts.session(cookie.read(c.req));
      if (s) accounts.endSession(s.session);
      d.sessionsEnded();
      return json({ ok: true }, 200, { "Set-Cookie": cookie.header(null) });
    }),

    // ---- one's own account ----

    // The first sign-in with a temporary password: only this works until it's done. They have just typed the old one.
    withPasswords(withTemporaryPassword(signedIn("POST", "/api/account/first-password", async (c, who) => {
      if (!who.user.must_change_password) throw new Refused("You have your own password already. Change it in the settings.");
      const next = checkPassword(c.body.password);
      const hash = accounts.passwordHash(who.user.id);
      if (await passwords.matches(next, hash)) throw new Refused("This is the temporary password. Choose one of your own.", "password");
      const nextHash = await passwords.hash(next);
      who.check();
      if (accounts.passwordHash(who.user.id) !== hash) throw new HttpError(409, "The password was changed elsewhere just now.");
      accounts.setPassword(who.user.id, nextHash);
      return enter(c, accounts.user(who.user.id)!);
    }))),

    signedIn("PATCH", "/api/account", (c, who) => {
      const { name, evenApi, timeZone } = c.body;
      const zone = timeZone === undefined ? undefined : readZone(timeZone);
      if (typeof evenApi === "boolean") accounts.setEvenApi(who.user.id, evenApi);
      if (zone !== undefined) accounts.setTimeZone(who.user.id, zone);
      if (name !== undefined || (typeof evenApi !== "boolean" && zone === undefined)) accounts.rename(who.user.id, checkName(name));
      return json({ user: me(accounts.user(who.user.id)!) });
    }),

    withPasswords(signedIn("POST", "/api/account/password", async (c, who) => {
      const current = text(c.body.current);
      if (!current) throw new Refused("Enter your current password.", "current");
      const next = checkPassword(c.body.password);
      const hash = accounts.passwordHash(who.user.id);
      if (!(await tryPassword(c, who.user.email ?? "", current, hash))) throw new HttpError(403, "This isn't your current password.", "current");
      const nextHash = await passwords.hash(next);
      who.check();
      if (accounts.passwordHash(who.user.id) !== hash) throw new HttpError(409, "The password was changed elsewhere just now.");
      const carry = d.carryOver(who.session);
      accounts.setPassword(who.user.id, nextHash); // ends all sessions, this one gets a new token
      return enter(c, accounts.user(who.user.id)!, 200, carry);
    })),

    signedIn("POST", "/api/account/sign-out-everywhere", (_c, who) => {
      accounts.endSessions(who.user.id);
      d.sessionsEnded();
      return json({ ok: true }, 200, { "Set-Cookie": cookie.header(null) });
    }),

    // ---- for admins ----

    admin("GET", "/api/admin/people", () => json({ people: accounts.people().map(person) })),

    // The password goes out once, in the answer. (Rules for it aren't needed: it's made here.)
    withPasswords(admin("POST", "/api/admin/people", async (c, who) => {
      const [name, email, password] = [checkName(c.body.name), checkEmail(c.body.email), temporaryPassword()];
      if (accounts.byEmail(email)) throw new Refused("There is already an account with this email.", "email");
      const passwordHash = await passwords.hash(password);
      stillAdmin(who);
      return json({ person: person(accounts.create({ name, email, passwordHash })), password }, 201);
    })),

    withPasswords(admin("POST", "/api/admin/people/:id/password", async (c, who) => {
      const [u, password] = [other(c, who), temporaryPassword()];
      const hash = await passwords.hash(password);
      stillAdmin(who);
      other(c, who); // it may be gone by now
      accounts.setPassword(u.id, hash, true);
      d.sessionsEnded();
      return json({ person: person(accounts.user(u.id)!), password });
    })),

    admin("PATCH", "/api/admin/people/:id", (c, who) => {
      const u = other(c, who);
      notFirst(u);
      const { disabled, role } = c.body;
      if (disabled === false && google && !google.allowed.has(u.email_key)) throw new Refused("Put this address on the list instead.");
      if (typeof disabled === "boolean") {
        accounts.setDisabled(u.id, disabled);
        if (disabled) d.stopReplies(u.id);
      } else if (role === "admin" || role === "user") accounts.setRole(u.id, role);
      else throw new HttpError(400, "nothing to change");
      d.sessionsEnded();
      return json({ person: person(accounts.user(u.id)!) });
    }),

    admin("DELETE", "/api/admin/people/:id", (c, who) => {
      const u = other(c, who);
      notFirst(u);
      d.removeAccount(u.id);
      return json({ ok: true });
    }),
  ].map(guarded);
}
