// Passwords: the rules, and argon2id (built into Bun) with a limit on how much of it runs at once.

import { normalized } from "../files/unicode.ts";
import { Refused } from "./store.ts";

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 200;

/** The same characters typed on another device can be coded differently: one form for all. */
const normal = (password: string) => normalized(password, "NFKC");

/** A new password: only its length matters. */
export function checkPassword(raw: unknown, field = "password"): string {
  if (typeof raw !== "string" || raw === "") throw new Refused("Enter a password.", field);
  const n = [...normal(raw)].length;
  if (n < PASSWORD_MIN) throw new Refused(`Use at least ${PASSWORD_MIN} characters.`, field);
  if (n > PASSWORD_MAX) throw new Refused(`Use at most ${PASSWORD_MAX} characters.`, field);
  return raw;
}

// Without letters that look like others (0 and o, 1 and l), because it may be read out or typed off a screen.
const TEMPORARY = "abcdefghijkmnpqrstuvwxyz23456789";
/** Four groups of four letters and digits: 80 random bits. */
export function temporaryPassword(): string {
  const all = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => TEMPORARY[b % TEMPORARY.length]).join("");
  return all.match(/.{4}/g)!.join("-");
}

/** Too many people sign in at this moment. */
export class Busy extends Error {}

const COST = { algorithm: "argon2id", memoryCost: 65536, timeCost: 2 } as const; // 64 MiB each
const AT_ONCE = 2;
const MAX_WAITING = 16;

export class Passwords {
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  /** Checked when there is no account, so that this takes as long as a wrong password. */
  private readonly nobody = this.hash(Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64"));

  hash(password: string): Promise<string> {
    return this.limited(() => Bun.password.hash(normal(password), COST));
  }

  /** `hash` null: always false, in about the same time. */
  async matches(password: string, hash: string | null): Promise<boolean> {
    const against = hash ?? (await this.nobody);
    // Longer than any password can be: nothing to work out, whoever it's for.
    if (password.length > PASSWORD_MAX * 4) return false;
    const ok = await this.limited(() => Bun.password.verify(normal(password), against));
    return ok && hash !== null;
  }

  private async limited<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= AT_ONCE) {
      if (this.waiting.length >= MAX_WAITING) throw new Busy();
      await new Promise<void>((go) => this.waiting.push(go)); // the one before hands over its place
    } else this.running++;
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
