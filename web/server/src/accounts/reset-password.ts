// `index.js reset-password [email]`: a new password for someone who lost it, read from standard input (an argument would
// show in the process list and the shell's history). Without an email: the admin, if there is only one. Run it in the
// container while the service runs (scripts/web.sh reset-password); the person's sessions end within seconds.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../db.ts";
import { checkPassword, Passwords } from "./passwords.ts";
import { Accounts, Refused } from "./store.ts";

/** Returns the exit code. */
export async function resetPassword(dataDir: string, args: string[], input: () => Promise<string> = () => Bun.stdin.text()): Promise<number> {
  const say = (text: string) => (console.error(`reset-password: ${text}`), 1);
  const path = join(dataDir, "web.sqlite");
  if (args.length > 1) return say("give one email address at most; the password is read from standard input");
  if (!existsSync(path)) return say("there is no database yet; start the service first");
  const store = new Store(path);
  try {
    const accounts = new Accounts(store.db);
    const admins = accounts.people().filter((u) => u.role === "admin");
    const user = args[0] ? accounts.byEmail(args[0]) : admins.length === 1 ? admins[0] : null;
    if (!user) return say(args[0] ? "there is no account with this email" : admins.length ? "there are several admins: give the email of one" : "there is no admin account yet");
    const password = checkPassword((await input()).replace(/\r?\n$/, ""));
    accounts.setPassword(user.id, await new Passwords().hash(password));
    console.log("reset-password: done; sign in with the new password. All sessions of this account have ended.");
    if (user.disabled) console.log("reset-password: note that this account is disabled");
    return 0;
  } catch (err) {
    if (err instanceof Refused) return say(err.message);
    throw err;
  } finally {
    store.close();
  }
}
