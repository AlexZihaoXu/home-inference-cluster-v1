// What is left to do after a chat was deleted (INF-21). The database notes each deletion by itself (migration.ts), as two random
// ids and a time, nothing else. Deleted artifacts (INF-22) are noted the same way, only that no node has to be told. A row goes once the copies in the backups folder are clean and every node has been told.
//
// The nodes: each is told what to forget once it can, whenever that is: it may be off, still starting, or of a version that
// can't do it yet, and it keeps no list of its own. So a row stays until the node said that it's done, or is taken out of the
// settings. Only for a node that never can there is a limit in number (MOST).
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

/** After a deletion: what was still on its way to a node is over by then, so nothing of the chat gets there after the word to
 * forget it. */
const CALM_MS = 3000;
/** One node is told so many at a time. */
const AT_ONCE = 200;
/** So many wait for one node at most, the newest: some 100 bytes each. */
const MOST = 20_000;

interface Entry { keep: string; chat: string; at: number }
const KEEP = /^[0-9a-f]{32}$/;
const CHAT = /^[A-Za-z0-9_-]{1,64}$/;

/** Its id (artifacts/migration.ts); a chat's has 16 characters. */
const isArtifact = (id: string) => /^art[A-Za-z0-9]{16}$/.test(id);

export interface Backups {
  folder: string;
  clean: (folder: string, chats: readonly string[], signal: AbortSignal) => Promise<Cleaned>;
}

/** A node, as far as it matters here (nodes/node.ts). */
export interface ToTell {
  id: string;
  name: string;
  /** Now. */
  canForget: boolean;
  forget(keep: string): Promise<void>;
}

export class Forgotten {
  private readonly telling = new Map<string, Promise<void>>();
  /** Nodes that refused, so that it's said once. */
  private readonly refused = new Set<string>();
  /** What a node couldn't forget the last time: after the others, so that it doesn't hold them up. */
  private readonly hard = new Set<string>();
  private readonly ending = new AbortController();
  private cleaning: Promise<void> | null = null;
  private cleanedAt = -Infinity;
  /** What it was last tried for in vain. */
  private stuck = "";
  private written: string | null = null;
  private missing = false;

  constructor(private readonly db: Database, private readonly backups: Backups | null, private readonly nodes: () => readonly ToTell[] = () => [], private readonly clock: () => number = () => performance.now(), private readonly most = MOST) {}

  /** At the start: what the list beside the copies says was deleted, and is here again because an older copy was put back. */
  apply(deleteChat: (id: string) => void, deleteArtifact: (id: string) => void = () => {}) {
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
      const artifact = isArtifact(e.chat);
      if (this.db.query(`SELECT 1 FROM ${artifact ? "artifacts" : "chats"} WHERE id = ?`).get(e.chat)) {
        (artifact ? deleteArtifact : deleteChat)(e.chat);
        back++;
      }
      this.db.transaction(() => {
        if (this.db.query("INSERT OR IGNORE INTO forgotten (keep_id, chat_id, at, backups) VALUES (?, ?, ?, 1)").run(e.keep!, e.chat!, e.at!).changes && !artifact) {
          this.db.query("INSERT OR IGNORE INTO forgotten_nodes (keep_id, node_id) SELECT ?, id FROM nodes WHERE key_inference IS NOT NULL").run(e.keep!);
        }
      })();
    }
    if (back) console.log(`deleted chats: ${back} that came back with an older copy ${back === 1 ? "is" : "are"} deleted again`);
  }

  /** Every half a minute. */
  sweep() {
    this.tellNodes();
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

  // ---- nodes ----

  private tellNodes() {
    for (const n of this.nodes()) {
      if (this.telling.has(n.id) || this.ending.signal.aborted) continue;
      if (!n.canForget) {
        this.db.query("DELETE FROM forgotten_nodes WHERE node_id = ?1 AND rowid <= (SELECT rowid FROM forgotten_nodes WHERE node_id = ?1 ORDER BY rowid DESC LIMIT 1 OFFSET ?2)").run(n.id, this.most);
        continue;
      }
      const ids = this.db.query<{ keep: string }, [string, number]>(
        "SELECT n.keep_id AS keep FROM forgotten_nodes n JOIN forgotten f ON f.keep_id = n.keep_id WHERE n.node_id = ? AND f.at <= ? ORDER BY n.rowid",
      ).all(n.id, Date.now() - CALM_MS).map((r) => r.keep);
      const late = (keep: string) => Number(this.hard.has(`${n.id} ${keep}`));
      if (ids.length) this.telling.set(n.id, this.tell(n, ids.sort((a, b) => late(a) - late(b)).slice(0, AT_ONCE)).finally(() => this.telling.delete(n.id)));
    }
  }

  private async tell(n: ToTell, ids: string[]) {
    let trouble: unknown = null;
    for (const keep of ids) {
      const hard = `${n.id} ${keep}`;
      try {
        await n.forget(keep);
        if (this.ending.signal.aborted) return; // the database may be closed; it's told again, which does no harm
        this.hard.delete(hard);
        this.db.query("DELETE FROM forgotten_nodes WHERE keep_id = ? AND node_id = ?").run(keep, n.id);
      } catch (err) {
        if (this.ending.signal.aborted) return;
        trouble = err;
        // One conversation that can't go yet (a file, a request that is still ending) says nothing about the next.
        if ((err as { o?: { code?: string } }).o?.code !== "not_forgotten") break;
        this.hard.add(hard);
      }
    }
    this.tidy();
    if (!trouble) this.refused.delete(n.id);
    // That it's down, or its engine, is said elsewhere. The next time.
    else if ((trouble as { problem?: string }).problem !== "unreachable" && (trouble as { o?: { code?: string } }).o?.code !== "engine_unavailable" && !this.refused.has(n.id)) {
      this.refused.add(n.id);
      console.error(`deleted chats: node ${n.name} hasn't forgotten all of them yet:`, trouble instanceof Error ? trouble.message.slice(0, 200) : "unknown");
    }
  }

  // ---- backups ----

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
