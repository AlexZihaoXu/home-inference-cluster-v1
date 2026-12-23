// What is kept beside the package: this computer's number, and the switch for sending only what's new.

import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, homedir, hostname, totalmem } from "node:os";
import { dirname } from "node:path";

interface Kept { device: string; machine: string; threads?: boolean }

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
    const more = k.threads === false ? { threads: false } : {};
    const device = typeof k.device === "string" ? k.device : "";
    // Files that were copied to another computer: that one gets a number of its own.
    return device && k.machine === this.mark(device) ? { device, machine: k.machine, ...more } : { device: "", machine: "", ...more };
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
    if (!k.device) {
      k.device = randomUUID();
      k.machine = this.mark(k.device);
      this.write(k);
    }
    return k.device;
  }
}
