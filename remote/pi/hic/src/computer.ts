// What is kept beside the package: this computer's number, which sessions are shared, which projects' kinds of helpers
// the user agreed to, and the switches for sending only what's new, for commands in the background, for helpers and for workflows.

import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, homedir, hostname, totalmem } from "node:os";
import { dirname } from "node:path";

/** So many helpers work at once, unless the user chose another number (`/hic helpers 6`): with more, all of them are slower (INF-18). At most `MOST_AT_ONCE`, as a key of HIC may
 * have 10 requests at the same time, and pi needs one itself. */
export const AT_ONCE = 3, MOST_AT_ONCE = 8;

/** `person`: whose HIC it was, by the server's number of them; "" when it was never reached. */
export interface Shared { id: string; server: string; person: string }
interface Kept { device: string; machine: string; shared?: Shared[]; threads?: boolean; background?: boolean | { after: number }; helpers?: boolean | { at_once: number }; workflows?: boolean; /** The pi with which scripts were tried (workflow.ts). */ tried?: string; /** Projects whose kinds of helpers the user agreed to (agents.ts), and a hash of their files. */ agents?: Agreed[] }
interface Agreed { folder: string; hash: string }

/** So many sessions are remembered, the last ones. */
const MOST = 200;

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

export class Computer {
  readonly file: string;
  private readonly here: string;
  constructor(file: string, here = machine()) { this.file = file; this.here = here; }
  private mark(device: string): string { return createHash("sha256").update(`hic\n${device}\n${this.here}`).digest("hex"); }

  private read(): Kept {
    let o: unknown;
    try { o = JSON.parse(readFileSync(this.file, "utf8")); } catch { /* none yet, or broken */ }
    const k = (o !== null && typeof o === "object" ? o : {}) as Partial<Kept>;
    const b = k.background, h = k.helpers, more = { ...(k.threads === false ? { threads: false } : {}), ...(h === false || (h && typeof h === "object" && Number.isInteger(h.at_once)) ? { helpers: h } : {}), ...(k.workflows === false ? { workflows: false } : {}), ...(typeof k.tried === "string" ? { tried: k.tried } : {}), ...(b === false || (b && typeof b === "object" && typeof b.after === "number") ? { background: b } : {}) };
    const device = typeof k.device === "string" ? k.device : "";
    // Files that were copied to another computer: that one gets a number of its own.
    if (!device || k.machine !== this.mark(device)) return { device: "", machine: "", ...more };
    const shared = (Array.isArray(k.shared) ? k.shared : []).filter((s) => [s?.id, s?.server, s?.person].every((x) => typeof x === "string"));
    const agents = (Array.isArray(k.agents) ? k.agents : []).filter((a) => typeof a?.folder === "string" && typeof a.hash === "string");
    return { device, machine: k.machine, ...(shared.length > 0 ? { shared } : {}), ...(agents.length > 0 ? { agents } : {}), ...more };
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
  /** After how many ms a command goes to the background (background.ts). `"background": false` in the file leaves pi's bash as it is,
   * `{"after": 300}` gives commands five minutes. */
  background(): number | undefined {
    const b = this.read().background;
    return b === false ? undefined : Math.max(1, typeof b === "object" ? b.after : 150) * 1000;
  }

  /** Whether pi can have helpers (agent.ts). `"helpers": false` in the file turns them off. */
  helpers(): boolean { return this.read().helpers !== false; }
  /** How many of them work at once. `"helpers": { "at_once": 6 }` in the file, or `/hic helpers 6`. */
  atOnce(): number { const h = this.read().helpers; return typeof h === "object" ? Math.min(MOST_AT_ONCE, Math.max(1, h.at_once)) : AT_ONCE; }
  setAtOnce(n: number): void { this.device(); this.write({ ...this.read(), helpers: { at_once: n } }); }
  /** Whether there are workflows (workflow.ts), which need helpers. `"workflows": false` in the file turns only them off. */
  workflows(): boolean { return this.read().workflows !== false; }
  /** Whether scripts work with this version of pi: it's only tried once. */
  tried(version: string): boolean { return this.read().tried === version; }
  keepTried(version: string): void { this.device(); this.write({ ...this.read(), tried: version }); }
  agreed(folder: string, hash: string): boolean { return this.read().agents?.some((a) => a.folder === folder && a.hash === hash) === true; }
  agree(folder: string, hash: string): void {
    this.device();
    const k = this.read();
    this.write({ ...k, agents: [...(k.agents ?? []).filter((a) => a.folder !== folder), { folder, hash }].slice(-MOST) });
  }

  /** This computer's number: by chance, so that it says nothing about it. */
  device(): string {
    const k = this.read();
    if (!k.device) {
      k.device = randomUUID();
      k.machine = this.mark(k.device);
      this.write(k);
    }
    return k.device;
  }

  /** A session that is shared stays so when it's opened again, until somebody stops it. */
  shared(id: string, server: string): Shared | undefined { return this.read().shared?.find((s) => s.id === id && s.server === server); }
  keep(s: Shared): void {
    const was = this.shared(s.id, s.server);
    if (was?.person === s.person) return;
    this.device();
    const k = this.read();
    this.write({ ...k, shared: [...(k.shared ?? []).filter((x) => x.id !== s.id), s].slice(-MOST) });
  }
  forget(id: string): void {
    const k = this.read(), shared = k.shared?.filter((s) => s.id !== id);
    if (shared && shared.length !== k.shared!.length) this.write({ ...k, shared });
  }
}
