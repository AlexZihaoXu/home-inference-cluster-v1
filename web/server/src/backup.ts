// `index.js backup <folder>`: a consistent copy of the database and the images and files people sent, next to the running app and in a
// process of its own (docs/web-backups.md). In the folder:
//
//   db-2026-12-23T091700Z.sqlite.gz    the database, without incognito chats
//   db-2026-12-23T091700Z.images       the names of the images and files that belong to it
//   attachments/…                      the images and files, each once, for all of these copies
//
// Left out: the pictures in answers (photos/), which are fetched again when someone looks, and the key that opens the nodes'
// keys (server_key_file), which must not lie next to the database. Files only get their name when they are whole.

import { Database } from "bun:sqlite";
import { chmodSync, closeSync, copyFileSync, createReadStream, createWriteStream, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

/** One copy of each of the last days and weeks that have any (UTC; weeks begin on Monday). */
const DAYS = 7;
const WEEKS = 4;

const COPY = /^db-(\d{4})-(\d\d)-(\d\d)T(\d\d)(\d\d)(\d\d)Z\.sqlite\.gz$/;
const IMAGE = /^[A-Za-z0-9]{8,64}\.(png|jpg|bin)$/;
/** What this makes on the way: `.part-` and which run. */
const PART = /^\.part-[a-z0-9]+(-journal|-wal|-shm)?$/;

const listOf = (copy: string) => copy.replace(/\.sqlite\.gz$/, ".images");
const timeOf = (copy: string) => {
  const [, y, mo, d, h, mi, s] = COPY.exec(copy)!.map(Number) as [number, number, number, number, number, number, number];
  return Date.UTC(y, mo - 1, d, h, mi, s);
};

/** The copies to keep, out of these names: the newest of each day and week. */
export function toKeep(copies: readonly string[]): Set<string> {
  const keep = new Set<string>();
  const day = 86_400_000;
  // (1970-01-05 was a Monday.)
  for (const [n, span, offset] of [[DAYS, day, 0], [WEEKS, 7 * day, 4 * day]] as const) {
    const seen = new Set<number>();
    for (const c of [...copies].sort((a, b) => timeOf(b) - timeOf(a))) {
      const of = Math.floor((timeOf(c) - offset) / span);
      if (seen.has(of) || seen.size === n) continue;
      seen.add(of);
      keep.add(c);
    }
  }
  return keep;
}

/** Really on the disk before it gets its name. */
function settle(part: string, name: string) {
  const f = openSync(part, "r");
  fsyncSync(f);
  closeSync(f);
  renameSync(part, name);
}

class Failed extends Error {}

async function run(dataDir: string, folder: string, now: Date): Promise<string> {
  const source = join(dataDir, "web.sqlite");
  if (!existsSync(source)) throw new Failed(`there is no database in ${dataDir}`);
  // Not made here: a disk that isn't mounted should be noticed.
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Failed(`there is no folder ${folder}`);
  if (`${realpathSync(folder)}${sep}`.startsWith(`${realpathSync(dataDir)}${sep}`)) throw new Failed("the folder must be outside the data folder");
  const images = join(folder, "attachments");
  mkdirSync(images, { recursive: true, mode: 0o700 });
  // Left by a run that was cut off. (One that still goes on touches its files all the time.)
  for (const dir of [folder, images]) for (const f of readdirSync(dir)) if (PART.test(f) && now.getTime() - statSync(join(dir, f)).mtimeMs > 6 * 3600_000) unlinkSync(join(dir, f));

  const id = `.part-${crypto.randomUUID().replaceAll("-", "")}`;
  const part = join(folder, id);
  const packed = join(folder, `${id}z`);
  const name = `db-${now.toISOString().slice(0, 19).replaceAll(":", "")}Z.sqlite.gz`;
  let wanted: Array<{ file: string; size: number }>;
  try {
    const live = new Database(source, { readonly: true });
    try {
      live.exec("PRAGMA busy_timeout = 10000");
      live.query("VACUUM INTO ?").run(part);
    } finally {
      live.close();
    }
    const copy = new Database(part, { readwrite: true });
    try {
      copy.exec("PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = ON");
      // Everything of these chats goes with them. Uploads that weren't sent yet can belong to one too.
      copy.exec("DELETE FROM chats WHERE incognito = 1; DELETE FROM attachments WHERE message_id IS NULL");
      copy.exec("VACUUM"); // nothing of it stays in free pages
      const said = copy.query<{ integrity_check: string }, []>("PRAGMA integrity_check").all().map((r) => r.integrity_check);
      if (said.length !== 1 || said[0] !== "ok") throw new Failed(`the copy is damaged: ${said[0] ?? "no answer"}`);
      wanted = copy.query<{ file: string; size: number }, []>("SELECT file, size FROM attachments ORDER BY file").all();
    } finally {
      copy.close();
    }
    await pipeline(createReadStream(part), createGzip(), createWriteStream(packed, { mode: 0o600 }));
    settle(packed, join(folder, name));
  } finally {
    for (const f of [part, `${part}-journal`, packed]) rmSync(f, { force: true });
  }

  // They never change, and each has a name of its own: one that's there is the same.
  let copied = 0;
  let missing = 0;
  for (const { file, size } of wanted) {
    if (!IMAGE.test(file)) throw new Failed("an image has a name that isn't one of ours");
    const to = join(images, file);
    if (statSync(to, { throwIfNoEntry: false })?.size === size) continue;
    const half = join(images, id);
    try {
      copyFileSync(join(dataDir, "attachments", file), half);
      chmodSync(half, 0o600); // the copy has the mode of the original
      if (statSync(half).size !== size) throw new Failed("an image couldn't be copied whole");
      settle(half, to);
      copied++;
    } catch (err) {
      if ((err as { code?: string }).code !== "ENOENT") throw err;
      missing++; // deleted since, with its chat
    } finally {
      rmSync(half, { force: true });
    }
  }
  writeFileSync(packed, wanted.map((w) => `${w.file}\n`).join(""), { mode: 0o600 });
  settle(packed, join(folder, listOf(name)));

  // Only now that there is a good one: the old copies, and the images that none of the others has.
  const copies = readdirSync(folder).filter((f) => COPY.test(f));
  const keep = toKeep(copies);
  for (const f of copies) {
    if (keep.has(f)) continue;
    unlinkSync(join(folder, f));
    rmSync(join(folder, listOf(f)), { force: true });
  }
  const lists = [...keep].map((f) => join(folder, listOf(f)));
  if (lists.every((l) => existsSync(l))) {
    const needed = new Set(lists.flatMap((l) => readFileSync(l, "utf8").split("\n")));
    for (const f of readdirSync(images)) if (IMAGE.test(f) && !needed.has(f)) unlinkSync(join(images, f));
  }
  const mib = (statSync(join(folder, name)).size / 1024 / 1024).toFixed(1);
  return `${name} (${mib} MiB), ${copied} new of ${wanted.length} images${missing ? `, ${missing} not there any more` : ""}; ${keep.size} copies kept`;
}

/** Returns the exit code. */
export async function backup(dataDir: string, args: string[], now = new Date()): Promise<number> {
  if (args.length !== 1) {
    console.error("backup: give the folder to put it in");
    return 2;
  }
  const mask = process.umask(0o077); // only for whoever runs this
  try {
    console.log(`backup: done: ${await run(dataDir, args[0]!, now)}`);
    return 0;
  } catch (err) {
    console.error(`backup: FAILED: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    return 1;
  } finally {
    process.umask(mask);
  }
}
