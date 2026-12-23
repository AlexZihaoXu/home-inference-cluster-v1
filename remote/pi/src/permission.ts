// Whether HIC may say something to pi on this computer. An API key alone is never enough: pi makes a code, its owner types it on
// the page, and it's checked here. The permission is for one computer, one server and one person, in a file beside the package, and
// ends when it isn't used for a month.

import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, homedir, hostname, totalmem } from "node:os";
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

interface Allowed { server: string; person: string; name: string; since: string; used?: string }
interface Kept { device: string; machine: string; allowed: Allowed[]; threads?: boolean }

export const UNUSED_DAYS = 30;
const DAY = 24 * 60 * 60_000;

/** What tells this computer from another one that has a copy of its files. It stays here, as a hash. On a Mac the host name changes with
 * the network, so there it's the hardware and when the home folder was made. */
function machine(): string {
  const safe = (f: () => unknown) => { try { return String(f()); } catch { return ""; } };
  const home = safe(() => statSync(homedir()).ino), made = safe(() => Math.floor(statSync(homedir()).birthtimeMs / 1000));
  switch (process.platform) {
    case "darwin": return ["mac", home, made, safe(() => cpus()[0]?.model), totalmem()].join("\n");
    case "win32": return ["windows", hostname().toLowerCase(), home, made].join("\n");
    default: return [process.platform, hostname().toLowerCase(), home, safe(() => readFileSync("/etc/machine-id", "utf8").trim())].join("\n");
  }
}

export class Permission {
  readonly file: string;
  private readonly here: string;
  private readonly now: () => number;
  constructor(file: string, here = machine(), now = Date.now) { this.file = file; this.here = here; this.now = now; }
  private mark(device: string): string { return createHash("sha256").update(`hic\n${device}\n${this.here}`).digest("hex"); }

  /** Read each time: another pi on this computer may have given or taken it. */
  private read(): Kept {
    let o: unknown;
    try { o = JSON.parse(readFileSync(this.file, "utf8")); } catch { /* none yet, or broken: nothing is allowed */ }
    const k = (o !== null && typeof o === "object" ? o : {}) as Partial<Kept>;
    const more = k.threads === false ? { threads: false } : {};
    const device = typeof k.device === "string" ? k.device : "";
    // Files that were copied to another computer (or moved with everything else) allow nothing there, and it gets a number of its own.
    if (!device || k.machine !== this.mark(device)) return { device: "", machine: "", allowed: [], ...more };
    const fresh = (a: Allowed) => { const t = Date.parse(a.used ?? a.since); return t <= this.now() + DAY && this.now() - t < UNUSED_DAYS * DAY; };
    return { device, machine: k.machine, allowed: (Array.isArray(k.allowed) ? k.allowed : []).filter((a) => a && typeof a.server === "string" && typeof a.person === "string" && a.person !== "" && fresh(a)), ...more };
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

  /** Whether only what's new is sent (threads.ts). `"threads": false` in the file turns it off, to look for a fault. */
  threads(): boolean { return this.read().threads !== false; }

  /** This computer's number: by chance, so that it says nothing about it. */
  device(): string {
    const k = this.read();
    if (!k.device) this.write(this.named(k));
    return k.device;
  }
  private named(k: Kept): Kept { if (!k.device) { k.device = randomUUID(); k.machine = this.mark(k.device); } return k; }
  /** It was used: another month. Written once a day. */
  use(server: string, person: string): void {
    const k = this.read(), a = k.allowed.find((x) => x.server === server && x.person === person);
    if (!a || this.now() - Date.parse(a.used ?? a.since) < DAY) return;
    a.used = new Date(this.now()).toISOString();
    this.write(k);
  }
  given(server: string, person: string): Allowed | undefined { return person === "" ? undefined : this.read().allowed.find((a) => a.server === server && a.person === person); }
  any(server: string): Allowed | undefined { return this.read().allowed.find((a) => a.server === server); }
  give(server: string, person: string, name: string): void {
    const k = this.named(this.read());
    this.write({ ...k, allowed: [...k.allowed.filter((a) => a.server !== server || a.person !== person), { server, person, name, since: new Date(this.now()).toISOString() }] });
  }
  take(server: string): void { const k = this.read(); this.write({ ...k, allowed: k.allowed.filter((a) => a.server !== server) }); }
}
