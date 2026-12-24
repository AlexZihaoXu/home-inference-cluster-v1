// `index.js clean-backups <folder>`: takes deleted chats and artifacts out of the copies of the database (backup.ts), in a process
// of its own, started by the app (forgotten.ts). Their ids come as JSON on standard input, what became of it goes as JSON to standard
// output.
//
// Only what is named goes: never "all that the app doesn't have", so that a broken or empty database can't empty the
// copies. A copy is written anew beside the old one, checked, and then takes its place in one step, with its name and date. So a
// stop at any point leaves each copy as it was or as it should be, and doing it all again is always right.

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { copiesIn, IMAGE, listOf, locked, removeUnneeded, settle } from "../backup.ts";

export interface Cleaned {
  /** Copies that were written anew. */
  changed: number;
  /** Copies that couldn't be cleaned, and are as they were: the chats may still be in there. */
  left: Array<{ copy: string; why: string }>;
}

const why = (err: unknown) => ((err as { code?: string }).code ?? (err instanceof Error ? err.message : String(err))).split("\n")[0]!.slice(0, 100);

async function hashOf(...streams: Array<NodeJS.ReadableStream | NodeJS.ReadWriteStream>): Promise<string> {
  const h = createHash("sha256");
  await pipeline([...streams, new Writable({ write: (b, _e, done) => (h.update(b), done()) })] as never);
  return h.digest("hex");
}

/** Takes chats and artifacts out of an unpacked copy. Returns how many there were, and the files that it still needs. */
function takeOut(file: string, gone: readonly string[]): { found: number; files: string[] } {
  const db = new Database(file, { readwrite: true, strict: true });
  try {
    db.exec("PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON");
    const ids = JSON.stringify(gone);
    // An older copy has no artifacts.
    const tables = ["chats", "artifacts"].filter((t) => db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t));
    const found = tables.reduce((n, t) => n + db.query<{ n: number }, [string]>(`SELECT count(*) AS n FROM ${t} WHERE id IN (SELECT value FROM json_each(?))`).get(ids)!.n, 0);
    if (found) {
      db.transaction(() => {
        for (const t of tables) db.query(`DELETE FROM ${t} WHERE id IN (SELECT value FROM json_each(?))`).run(ids); // and all that hangs on them
        forgetNotes(db);
      })();
      db.exec("VACUUM");
      const said = db.query<{ integrity_check: string }, []>("PRAGMA integrity_check").all().map((r) => r.integrity_check);
      if (said.length !== 1 || said[0] !== "ok") throw new Error("it is damaged");
    }
    return { found, files: db.query<{ file: string }, []>("SELECT file FROM attachments ORDER BY file").all().map((r) => r.file) };
  } finally {
    db.close();
  }
}

/** A copy doesn't hold what is left to do about deleted chats: the app keeps that itself, and beside the copies. */
export function forgetNotes(db: Database) {
  if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'forgotten'").get()) db.exec("DELETE FROM forgotten_nodes; DELETE FROM forgotten");
}

/** `wait`: how long another process may still work in the folder. */
export async function cleanCopies(folder: string, chats: readonly string[], wait = 0, step: (at: string) => void = () => {}): Promise<Cleaned> {
  return locked(folder, wait, async () => {
    const id = `.part-${crypto.randomUUID().replaceAll("-", "")}`;
    const [part, packed] = [join(folder, id), join(folder, `${id}z`)];
    const done: Cleaned = { changed: 0, left: [] };
    for (const copy of copiesIn(folder)) {
      const [name, list] = [join(folder, copy), join(folder, listOf(copy))];
      try {
        const from = statSync(name);
        await pipeline(createReadStream(name), createGunzip(), createWriteStream(part, { mode: 0o600 }));
        const { found, files } = takeOut(part, chats);
        if (files.some((f) => !IMAGE.test(f))) throw new Error("a file in it has a name that isn't one of ours");
        if (found) {
          step("written");
          await pipeline(createReadStream(part), createGzip(), createWriteStream(packed, { mode: 0o600 }));
          if ((await hashOf(createReadStream(part))) !== (await hashOf(createReadStream(packed), createGunzip()))) throw new Error("it couldn't be packed whole");
          utimesSync(packed, from.atime, from.mtime);
          step("packed");
          settle(packed, name);
          done.changed++;
          step("named");
        }
        // Also when nothing was found: the last time may have ended right before this.
        const names = files.map((f) => `${f}\n`).join("");
        if (!existsSync(list) || readFileSync(list, "utf8") !== names) {
          writeFileSync(packed, names, { mode: 0o600 });
          settle(packed, list);
        }
      } catch (err) {
        done.left.push({ copy, why: why(err) });
      } finally {
        for (const f of [part, `${part}-journal`, packed]) rmSync(f, { force: true });
      }
    }
    step("copies");
    removeUnneeded(folder, copiesIn(folder));
    return done;
  });
}

/** The command. Returns the exit code. */
export async function cleanBackups(args: string[]): Promise<number> {
  process.umask(0o077);
  try {
    writeFileSync("/proc/self/oom_score_adj", "1000"); // when memory runs out, this has to go, not the app
  } catch {
    // not on Linux
  }
  try {
    if (args.length !== 1) throw new Error("give the folder with the copies");
    const chats: unknown = JSON.parse(await Bun.stdin.text());
    if (!Array.isArray(chats) || !chats.every((c) => typeof c === "string")) throw new Error("a list of ids is needed");
    console.log(JSON.stringify(await cleanCopies(args[0]!, chats)));
    return 0;
  } catch (err) {
    console.error(`clean-backups: FAILED: ${why(err)}`);
    return 1;
  }
}

/** Starts the command. */
export async function runCleaning(folder: string, chats: readonly string[], signal: AbortSignal, script = Bun.main): Promise<Cleaned> {
  const p = Bun.spawn([process.execPath, "--smol", script, "clean-backups", folder], { stdin: new Blob([JSON.stringify(chats)]), stdout: "pipe", stderr: "pipe", env: {} });
  const stop = () => p.kill("SIGKILL"); // it can stop at any point
  signal.addEventListener("abort", stop, { once: true });
  try {
    const [said, trouble] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    if ((await p.exited) !== 0) throw new Error(trouble.trim().split("\n").at(-1)?.slice(0, 200) || "clean-backups: it was ended");
    return JSON.parse(said) as Cleaned;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
