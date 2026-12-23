// Whether HIC may say something to pi on this computer. An API key alone is never enough: pi makes a code, its owner types it on
// the page, and it's checked here. The permission is for one computer, one server and one person, in a file beside the package.

import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** None that looks like another one here: no 0 O, 1 I L and 5 S at all, and of 2 Z and 8 B only the digit. */
const LETTERS = "2346789ACDEFGHJKMNPQRTUVWXY";
export const CODE_MS = 10 * 60_000, CODE_TRIES = 5;

export interface Code { code: string; until: number; left: number }
export const newCode = (now = Date.now()): Code => ({ code: Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join(""), until: now + CODE_MS, left: CODE_TRIES });
/** As people read it: K7 42 QM. */
export const shown = (code: string): string => code.replace(/(..)(?=.)/g, "$1 ");

const digest = (s: string) => createHash("sha256").update(s).digest();
/** Tries what somebody typed; changes `code`. After it was right or used up, there is none any more. */
export function tryCode(code: Code | undefined, typed: string, now = Date.now()): { ok: boolean; left: number; gone: boolean } {
  if (!code || now >= code.until || code.left <= 0) return { ok: false, left: 0, gone: true };
  const ok = timingSafeEqual(digest(typed.slice(0, 64).replace(/[^A-Za-z0-9]/g, "").toUpperCase()), digest(code.code));
  code.left = ok ? 0 : code.left - 1;
  return { ok, left: code.left, gone: code.left <= 0 };
}

interface Allowed { server: string; person: string; name: string; since: string }
interface Kept { device: string; allowed: Allowed[] }

export class Permission {
  readonly file: string;
  constructor(file: string) { this.file = file; }

  /** Read each time: another pi on this computer may have given or taken it. */
  private read(): Kept {
    let o: unknown;
    try { o = JSON.parse(readFileSync(this.file, "utf8")); } catch { /* none yet, or broken: nothing is allowed */ }
    const k = (o !== null && typeof o === "object" ? o : {}) as Partial<Kept>;
    return {
      device: typeof k.device === "string" ? k.device : "",
      allowed: (Array.isArray(k.allowed) ? k.allowed : []).filter((a) => a && typeof a.server === "string" && typeof a.person === "string" && a.person !== ""),
    };
  }
  private write(k: Kept): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const beside = `${this.file}.${process.pid}`;
    try {
      writeFileSync(beside, `${JSON.stringify(k, null, 2)}\n`, { mode: 0o600 });
      try { chmodSync(beside, 0o600); } catch { /* Windows */ }
      renameSync(beside, this.file);
    } catch (e) { rmSync(beside, { force: true }); throw e; }
  }

  /** This computer's number: by chance, so that it says nothing about it. */
  device(): string {
    const k = this.read();
    if (!k.device) this.write({ ...k, device: (k.device = randomUUID()) });
    return k.device;
  }
  given(server: string, person: string): Allowed | undefined { return person === "" ? undefined : this.read().allowed.find((a) => a.server === server && a.person === person); }
  any(server: string): Allowed | undefined { return this.read().allowed.find((a) => a.server === server); }
  give(server: string, person: string, name: string): void {
    const k = this.read();
    this.write({ ...k, allowed: [...k.allowed.filter((a) => a.server !== server || a.person !== person), { server, person, name, since: new Date().toISOString() }] });
  }
  take(server: string): void { const k = this.read(); this.write({ ...k, allowed: k.allowed.filter((a) => a.server !== server) }); }
}
