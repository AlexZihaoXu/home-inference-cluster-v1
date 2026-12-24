// What is left to do after a chat was deleted (INF-21). The database notes each deletion by itself (migration.ts), as two random
// ids and a time, nothing else. A row goes once the copies in the backups folder are clean and every node has been told.
//
// The copies: soon after a deletion, and at most every CLEAN_MS, the copies are written anew without those chats, by a process of
// its own (copies.ts). Until then the list also lies beside the copies, in `deleted-chats.json`: whoever puts an older copy back
// in that time gets it without them, since the app applies that list when it starts.

import type { Database } from "bun:sqlite";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cleaned } from "./copies.ts";

const LIST = "deleted-chats.json";
/** So long between two cleanings; after one that couldn't clean a copy, for the same chats again. */
const CLEAN_MS = 20 * 60_000;
const AGAIN_MS = 6 * 3600_000;

interface Entry { keep: string; chat: string; at: number }
const KEEP = /^[0-9a-f]{32}$/;
const CHAT = /^[A-Za-z0-9_-]{1,64}$/;

export interface Backups {
  folder: string;
  clean: (folder: string, chats: readonly string[], signal: AbortSignal) => Promise<Cleaned>;
}

export class Forgotten {
  private readonly ending = new AbortController();
  private cleaning: Promise<void> | null = null;
  private cleanedAt = -Infinity;
  /** What it was last tried for in vain. */
  private stuck = "";
  private written: string | null = null;
  private missing = false;

  constructor(private readonly db: Database, private readonly backups: Backups | null, private readonly clock: () => number = () => performance.now()) {}

  /** At the start: what the list beside the copies says was deleted, and is here again because an older copy was put back. */
  apply(deleteChat: (id: string) => void) {
    if (!this.backups) return;
    let list: unknown;
    try {
      list = JSON.parse(readFileSync(join(this.backups.folder, LIST), "utf8"));
    } catch (err) {
      if ((err as { code?: string }).code !== "ENOENT") console.error("deleted chats: the list beside the backups can't be read; nothing is taken from it");
      return;
    }
    const chats = (list as { chats?: unknown } | null)?.chats;
    let back = 0;
    for (const e of Array.isArray(chats) ? (chats as Partial<Entry>[]) : []) {
      if (typeof e?.keep !== "string" || !KEEP.test(e.keep) || typeof e.chat !== "string" || !CHAT.test(e.chat) || !Number.isFinite(e.at)) continue;
      if (this.db.query("SELECT 1 FROM chats WHERE id = ?").get(e.chat)) {
        deleteChat(e.chat);
        back++;
      }
      this.db.transaction(() => {
        if (this.db.query("INSERT OR IGNORE INTO forgotten (keep_id, chat_id, at, backups) VALUES (?, ?, ?, 1)").run(e.keep!, e.chat!, e.at!).changes) {
          this.db.query("INSERT OR IGNORE INTO forgotten_nodes (keep_id, node_id) SELECT ?, id FROM nodes WHERE key_inference IS NOT NULL").run(e.keep!);
        }
      })();
    }
    if (back) console.log(`deleted chats: ${back} that came back with an older copy ${back === 1 ? "is" : "are"} deleted again`);
  }

  /** Every half a minute. */
  sweep() {
    if (!this.backups) this.db.exec("UPDATE forgotten SET backups = 0 WHERE backups = 1");
    this.tidy();
    if (!this.backups) return;
    const waiting = this.waiting();
    if (!statSync(this.backups.folder, { throwIfNoEntry: false })?.isDirectory()) {
      if (waiting.length && !this.missing) console.error("deleted chats: the backups folder isn't there; the copies are cleaned once it is");
      this.missing = waiting.length > 0;
      return;
    }
    this.missing = false;
    this.write(waiting);
    if (!waiting.length || this.cleaning || this.ending.signal.aborted) return;
    const chats = waiting.map((e) => e.chat);
    const since = this.clock() - this.cleanedAt;
    if (since < (JSON.stringify(chats) === this.stuck ? AGAIN_MS : CLEAN_MS)) return;
    this.cleanedAt = this.clock();
    this.cleaning = this.clean(this.backups, chats).finally(() => (this.cleaning = null));
  }

  private async clean({ folder, clean }: Backups, chats: string[]) {
    try {
      const { changed, left } = await clean(folder, chats, this.ending.signal);
      if (this.ending.signal.aborted) return;
      if (left.length) {
        // Which chats are in there nobody knows: they stay on the list until these copies are too old to be kept.
        this.stuck = JSON.stringify(chats);
        console.error(`deleted chats: ${left.length} of the backups couldn't be cleaned and ${left.length === 1 ? "is" : "are"} as before: ${left.map((l) => `${l.copy} (${l.why})`).join(", ")}`);
        return;
      }
      this.stuck = "";
      this.db.query("UPDATE forgotten SET backups = 0 WHERE chat_id IN (SELECT value FROM json_each(?))").run(JSON.stringify(chats));
      this.tidy();
      this.write(this.waiting());
      if (changed) console.log(`deleted chats: gone from the backups too (${changed} ${changed === 1 ? "copy" : "copies"} written anew)`);
    } catch (err) {
      if (!this.ending.signal.aborted) console.error("deleted chats: the backups can't be cleaned yet:", err instanceof Error ? err.message.slice(0, 200) : "unknown");
    }
  }

  private waiting(): Entry[] {
    return this.db.query<Entry, []>("SELECT keep_id AS keep, chat_id AS chat, at FROM forgotten WHERE backups = 1 ORDER BY at, keep_id").all();
  }

  /** Rows with nothing left to do. */
  private tidy() {
    this.db.exec("DELETE FROM forgotten WHERE backups = 0 AND NOT EXISTS (SELECT 1 FROM forgotten_nodes n WHERE n.keep_id = forgotten.keep_id)");
  }

  private write(waiting: Entry[]) {
    const text = waiting.length ? `${JSON.stringify({ v: 1, chats: waiting })}\n` : "";
    if (text === this.written) return;
    const file = join(this.backups!.folder, LIST);
    try {
      if (text) {
        writeFileSync(`${file}.new`, text, { mode: 0o600 });
        renameSync(`${file}.new`, file);
      } else rmSync(file, { force: true });
      this.written = text;
    } catch (err) {
      console.error("deleted chats: the list can't be written beside the backups:", (err as { code?: string }).code ?? "unknown");
    }
  }

  /** The list as it is now, for whoever puts a copy back next. */
  shutdown() {
    this.ending.abort();
    if (this.backups && statSync(this.backups.folder, { throwIfNoEntry: false })?.isDirectory()) this.write(this.waiting());
  }
}
