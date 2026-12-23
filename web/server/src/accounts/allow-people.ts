// `index.js allow-people`: puts people on the list of who may come in, from standard input, one per line: "email | note". For
// the first start, when nobody has signed in yet; it works while the service runs and while it's stopped
// (scripts/web.sh allow-people). It says only how many: addresses don't belong in a terminal's or a container's log.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.ts";
import { Store } from "../db.ts";
import { AllowedPeople, readPeople } from "./allowed.ts";
import { Accounts, Refused } from "./store.ts";

/** Returns the exit code. */
export async function allowPeople(config: Pick<Config, "dataDir" | "google">, args: string[], input: () => Promise<string> = () => Bun.stdin.text()): Promise<number> {
  const say = (text: string) => (console.error(`allow-people: ${text}`), 1);
  if (args.length) return say("the list is read from standard input; there are no arguments");
  if (!config.google) return say('there is only a list where people sign in with Google ("sign_in": "google" in the config)');
  try {
    const people = readPeople(await input());
    mkdirSync(config.dataDir, { recursive: true });
    const store = new Store(join(config.dataDir, "web.sqlite"));
    try {
      const { added, already } = new AllowedPeople(store.db, new Accounts(store.db), config.google.firstAdminEmail).add(people, null);
      console.log(`allow-people: ${added} added, ${already} on the list already`);
      return 0;
    } finally {
      store.close();
    }
  } catch (err) {
    if (err instanceof Refused) return say(`${err.message} Nothing was added.`);
    throw err;
  }
}
