// SQLite storage (bun:sqlite): users, chats, the message tree, attachments, runs and run events.

import { Database } from "bun:sqlite";
import { migrateAccounts, migrateAllowed, migrateClock, migrateEvenApi, migrateTemporaryPasswords } from "./accounts/migration.ts";
import { migrateArtifacts } from "./artifacts/migration.ts";
import { migrateAnswers } from "./ask/migration.ts";
import { migrateChatFinds } from "./chat-search/migration.ts";
import { migrateForgotten } from "./forget/migration.ts";
import { migratePrograms } from "./forget/programs.ts";
import { migrateElectricity, migratePlaces } from "./electricity/migration.ts";
import { migrateTokenEnergy } from "./electricity/tokens.ts";
import { migrateUploads } from "./uploads/migration.ts";
import { migrateDownloads } from "./downloads/migration.ts";
import type { FileRow } from "./files/state.ts";
import type { NewChange } from "./files/tools.ts";
import { migrateKeys } from "./keys/migration.ts";
import { migrateNodes } from "./nodes/migration.ts";
import { migrateChatNotifications, migrateNodeNotifications, migrateNotifications } from "./notifications/migration.ts";
import { migrateRemote } from "./remote/migration.ts";
import { migrateArtifactShares, migrateShares } from "./shares/migration.ts";
import { migrateDisk, migrateRequests, migrateUsage } from "./usage/ledger.ts";

/** Named parameters for bun:sqlite (strict mode: "$id" binds to key "id"). */
const named = (o: object) => o as Record<string, string | number | null>;

export type Role = "user" | "assistant";
export type MessageStatus = "done" | "streaming" | "stopped" | "interrupted" | "error";

export interface ChatRow {
  id: string;
  user_id: string;
  title: string | null;
  incognito: number;
  expires_at: number | null;
  current_leaf_id: string | null;
  pinned_at: number | null;
  created_at: number;
  updated_at: number;
  /** The node that wrote here last. */
  node_id: string | null;
  /** What nodes know it by (forget/): random, and used for nothing else. */
  keep_id: string;
  /** Since when the model may search its owner's other chats from here without asking (chat-search/); null: it asks. */
  search_allowed_at: number | null;
  /** What the page may answer by itself when the model asks for the location: "near" or "exact" (ask/); null: the person is asked. */
  location_allowed: "near" | "exact" | null;
}
export interface MessageRow {
  id: string;
  chat_id: string;
  parent_id: string | null;
  selected_child_id: string | null;
  role: Role;
  content: string;
  thinking: string;
  thinking_ms: number | null;
  status: MessageStatus;
  error: string | null;
  effort: string | null;
  usage: string | null;
  /** Answer stats (JSON, see stats.ts); null for user messages and older answers. */
  stats: string | null;
  /** Tool steps (JSON, see steps.ts); null for replies without tool calls. */
  steps: string | null;
  /** What the user had set in earlier answers' widgets when sending (JSON, see widgets.ts); else null. */
  widget_values: string | null;
  /** On a reply: what the model was told about the time in front of the message it answers (JSON, accounts/clock.ts); null: nothing new. */
  clock: string | null;
  /** On the person's message: which question of the reply before it answers (JSON, ask/answers.ts); else null. */
  answer: string | null;
  created_at: number;
  updated_at: number;
}
export interface AttachmentRow {
  id: string;
  user_id: string;
  chat_id: string | null;
  message_id: string | null;
  mime: string;
  size: number;
  file: string;
  created_at: number;
  /** Place among its message's images (0 first). */
  position: number;
  /** Its path in the chat's files, "uploads/report.pdf"; until it's sent, only its name. Null: an image from before INF-19. */
  name: string | null;
  /** What it is (JSON, UploadInfo in files/state.ts). */
  info: string | null;
  /** Made from another one, such as its text in UTF-8 (`part` says what), and goes with it. */
  parent_id: string | null;
  part: string | null;
}
type NewAttachment = Omit<AttachmentRow, "name" | "info" | "parent_id" | "part"> & Partial<AttachmentRow>;

/** What one <photos> tag of an answer shows. */
export interface PhotoSetRow {
  id: string;
  chat_id: string;
  message_id: string;
  query: string;
  /** JSON: StoredPhoto[] (photos/photos.ts), in the order shown; empty when nothing was found. */
  items: string;
  created_at: number;
}

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const newKeepId = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
/** Random URL-safe id (base62, ~95 bits for 16 chars). */
export function newId(len = 16): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len * 2));
  let out = "";
  for (const b of bytes) {
    if (b >= 248) continue; // keep the distribution uniform (248 = 62 * 4)
    out += ALPHABET[b % 62];
    if (out.length === len) return out;
  }
  return out + newId(len - out.length);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT,
  incognito INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  current_leaf_id TEXT,
  pinned_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chats_user_updated ON chats(user_id, incognito, updated_at DESC);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
  selected_child_id TEXT,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL DEFAULT '',
  thinking TEXT NOT NULL DEFAULT '',
  thinking_ms INTEGER,
  status TEXT NOT NULL DEFAULT 'done',
  error TEXT,
  effort TEXT,
  usage TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, created_at);
CREATE INDEX IF NOT EXISTS messages_parent ON messages(parent_id);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  file TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_message ON attachments(message_id);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  effort TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  last_seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS runs_chat ON runs(chat_id);
-- Run events, saved in batches about once a second. Consecutive deltas of one kind are merged
-- into one row covering seq..seq_to.
CREATE TABLE IF NOT EXISTS run_events (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  seq_to INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);
`;

/**
 * Schema changes after the first version, in order. PRAGMA user_version counts the ones applied.
 * Each runs once, in a transaction, and must leave existing rows working.
 */
export const MIGRATIONS: Array<(db: Database) => void> = [
  // 1: answer stats (output tokens, speeds, time to first token, …). Older answers keep NULL.
  (db) => {
    const cols = db.query<{ name: string }, []>("PRAGMA table_info(messages)").all().map((c) => c.name);
    if (!cols.includes("stats")) db.exec("ALTER TABLE messages ADD COLUMN stats TEXT");
  },
  // 2: tool steps (web search, opened pages) of replies that used tools. Older replies keep NULL.
  (db) => {
    const cols = db.query<{ name: string }, []>("PRAGMA table_info(messages)").all().map((c) => c.name);
    if (!cols.includes("steps")) db.exec("ALTER TABLE messages ADD COLUMN steps TEXT");
  },
  // 3: the order of a message's images as the user added them. Older ones keep 0: sorted by upload time, as before.
  (db) => {
    const cols = db.query<{ name: string }, []>("PRAGMA table_info(attachments)").all().map((c) => c.name);
    if (!cols.includes("position")) db.exec("ALTER TABLE attachments ADD COLUMN position INTEGER NOT NULL DEFAULT 0");
  },
  // 4: the widget values sent along with a user's message. Older messages keep NULL.
  (db) => {
    const cols = db.query<{ name: string }, []>("PRAGMA table_info(messages)").all().map((c) => c.name);
    if (!cols.includes("widget_values")) db.exec("ALTER TABLE messages ADD COLUMN widget_values TEXT");
  },
  // 5: the files the model makes in a chat (files/state.ts): one row for every change, tied to the reply it belongs to.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        path TEXT NOT NULL,
        op TEXT NOT NULL CHECK (op IN ('write', 'edit', 'ask', 'delete', 'keep', 'restore')),
        content TEXT,
        size INTEGER NOT NULL DEFAULT 0,
        lines INTEGER NOT NULL DEFAULT 0,
        versions INTEGER,
        ref TEXT,
        created_at INTEGER NOT NULL,
        UNIQUE (chat_id, seq)
      );
      CREATE INDEX IF NOT EXISTS files_message ON files(message_id);
    `);
  },
  // 6: accounts (accounts/store.ts).
  migrateAccounts,
  // 7: the pictures chosen for an answer (photos/photos.ts): one row for each <photos> tag, also when none was found.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS photo_sets (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        query TEXT NOT NULL,
        items TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (message_id, query)
      );
      CREATE INDEX IF NOT EXISTS photo_sets_chat ON photo_sets(chat_id);
    `);
  },
  // 8: who used how many tokens (usage/ledger.ts).
  migrateUsage,
  // 9: accounts made by admins, no invites.
  migrateTemporaryPasswords,
  // 10: the models' names and prices (models.ts), and settings changed in the app (settings.ts).
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        name TEXT,
        -- US dollars for a million tokens: all three or none.
        price_input REAL,
        price_cached REAL,
        price_output REAL,
        info TEXT NOT NULL -- what the node last said about it (JSON)
      );
      CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  },
  // 11: a file's name for people ("Snake Game"), on the change that gave it.
  (db) => {
    const cols = db.query<{ name: string }, []>("PRAGMA table_info(files)").all().map((c) => c.name);
    if (!cols.includes("title")) db.exec("ALTER TABLE files ADD COLUMN title TEXT");
  },
  // 12: which cached tokens came from the node's disk (usage/ledger.ts).
  migrateDisk,
  // 13: compute nodes (nodes/store.ts).
  migrateNodes,
  // 14: how each request went, for the admin's list (usage/ledger.ts).
  migrateRequests,
  // 15: shared files (shares/store.ts).
  migrateShares,
  // 16: API keys (keys/store.ts).
  migrateKeys,
  // 17: who may sign in with Google (accounts/allowed.ts).
  migrateAllowed,
  // 18: pi sessions on people's computers (remote/rows.ts).
  migrateRemote,
  // 19: answers to API keys at an even pace.
  migrateEvenApi,
  // 20: files of all kinds from the user, and moving files.
  migrateUploads,
  // 21: what is left to do about deleted chats.
  migrateForgotten,
  // 22: what was found in someone's other chats, and where they allowed it.
  migrateChatFinds,
  // 23: artifacts (artifacts/store.ts).
  migrateArtifacts,
  // 24: artifacts can be shared by a link, too.
  migrateArtifactShares,
  // 25: notifications (notifications/store.ts).
  migrateNotifications,
  // 26: how much electricity was used (electricity/energy.ts).
  migrateElectricity,
  // 27: people's time zones, and the time for the model (accounts/clock.ts).
  migrateClock,
  // 28: what a token needs, by model (electricity/tokens.ts).
  migrateTokenEnergy,
  // 29: links with an end: of shares, and to download a file (downloads/store.ts).
  migrateDownloads,
  // 30: answers to questions of the model (ask/answers.ts).
  migrateAnswers,
  // 31: electricity prices by place, and each node's own machine (electricity/plan.ts).
  migratePlaces,
  // 32: what nodes know the conversations of API keys by (forget/programs.ts).
  migratePrograms,
  // 33: notifications about answers in chats (notifications/migration.ts).
  migrateChatNotifications,
  // 34: notifications for admins about nodes (notifications/migration.ts).
  migrateNodeNotifications,
];

/** Brings a database (also an empty one) up to date. `to`: only up to this version, for tests of the later steps. */
export function migrate(db: Database, to = MIGRATIONS.length): number {
  db.exec(SCHEMA);
  const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  // A table that others point at is made anew in one of the steps. While they are checked, dropping it would empty those.
  const checked = db.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get()?.foreign_keys === 1;
  if (checked && current < to) db.exec("PRAGMA foreign_keys = OFF");
  for (let v = current; v < to; v++) {
    db.transaction(() => {
      MIGRATIONS[v]!(db);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    })();
  }
  if (checked) db.exec("PRAGMA foreign_keys = ON");
  return to;
}

export class Store {
  readonly db: Database;

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");
    migrate(this.db);
  }

  close() {
    this.db.close();
  }

  // ---- chats ----

  createChat(userId: string, incognito: boolean, ttlS: number): ChatRow {
    const now = Date.now();
    const row: ChatRow = {
      id: newId(), user_id: userId, title: null, incognito: incognito ? 1 : 0,
      expires_at: incognito ? now + ttlS * 1000 : null, current_leaf_id: null, pinned_at: null,
      created_at: now, updated_at: now, node_id: null, keep_id: newKeepId(), search_allowed_at: null, location_allowed: null,
    };
    this.db.query(`INSERT INTO chats (id, user_id, title, incognito, expires_at, current_leaf_id, pinned_at, created_at, updated_at, node_id, keep_id, search_allowed_at, location_allowed)
      VALUES ($id, $user_id, $title, $incognito, $expires_at, $current_leaf_id, $pinned_at, $created_at, $updated_at, $node_id, $keep_id, $search_allowed_at, $location_allowed)`).run(named(row));
    return row;
  }

  getChat(id: string, userId: string): ChatRow | null {
    return this.db.query<ChatRow, [string, string]>("SELECT * FROM chats WHERE id = ? AND user_id = ?").get(id, userId);
  }

  /** Whoever it belongs to: only for the server's own work, never to answer a request. */
  chatOfAnyone(id: string): ChatRow | null {
    return this.db.query<ChatRow, [string]>("SELECT * FROM chats WHERE id = ?").get(id);
  }

  /** Non-incognito chats that have at least one message: pinned first (newest pin first), then recent. */
  listChats(userId: string, limit = 500): ChatRow[] {
    return this.db.query<ChatRow, [string, number]>(`
      SELECT c.* FROM chats c
      WHERE c.user_id = ? AND c.incognito = 0 AND EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id)
      ORDER BY c.pinned_at IS NULL, c.pinned_at DESC, c.updated_at DESC
      LIMIT ?`).all(userId, limit);
  }

  searchChats(userId: string, q: string, limit = 30): Array<ChatRow & { snippet: string | null }> {
    // (instr, not LIKE: for a word like "aaaa…b" in a text like "aaaa…" that one takes the product of their lengths.)
    return this.db.query<ChatRow & { snippet: string | null }, [string, string, number]>(`
      SELECT c.*, (
        SELECT m.content FROM messages m WHERE m.chat_id = c.id AND instr(lower(m.content), lower(?2))
        ORDER BY m.created_at DESC LIMIT 1
      ) AS snippet
      FROM chats c
      WHERE c.user_id = ?1 AND c.incognito = 0 AND (
        instr(lower(c.title), lower(?2)) OR EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id AND instr(lower(m.content), lower(?2)))
      )
      ORDER BY c.updated_at DESC LIMIT ?3`).all(userId, q, limit);
  }

  touchChat(id: string, ttlS: number) {
    const now = Date.now();
    this.db.query(`UPDATE chats SET updated_at = ?1,
      expires_at = CASE WHEN incognito = 1 THEN ?2 ELSE NULL END WHERE id = ?3`).run(now, now + ttlS * 1000, id);
  }

  /** Keeps an incognito chat alive without moving it in the recents order. */
  extendIncognito(id: string, ttlS: number) {
    this.db.query("UPDATE chats SET expires_at = ? WHERE id = ? AND incognito = 1").run(Date.now() + ttlS * 1000, id);
  }

  setTitle(id: string, title: string) {
    this.db.query("UPDATE chats SET title = ? WHERE id = ?").run(title, id);
  }

  /** Which node wrote in it last (null: forget that). Nothing when the chat or the node is gone. */
  setChatNode(id: string, nodeId: string | null) {
    this.db.query("UPDATE chats SET node_id = (SELECT id FROM nodes WHERE id = ?) WHERE id = ?").run(nodeId, id);
  }

  setLocationAllowed(id: string, allowed: "near" | "exact" | null) {
    this.db.query("UPDATE chats SET location_allowed = ? WHERE id = ?").run(allowed, id);
  }

  setPinned(id: string, pinned: boolean) {
    this.db.query("UPDATE chats SET pinned_at = ? WHERE id = ?").run(pinned ? Date.now() : null, id);
  }

  setCurrentLeaf(chatId: string, leafId: string | null) {
    this.db.query("UPDATE chats SET current_leaf_id = ? WHERE id = ?").run(leafId, chatId);
  }

  /** What was deleted is written over (secure_delete), and not kept in the write-ahead log either. */
  forget() {
    this.db.query("PRAGMA wal_checkpoint(TRUNCATE)").all();
  }

  /** Deletes a chat and returns the attachment files to remove from disk. The backups and the nodes come after (forget/). */
  deleteChat(id: string): string[] {
    const files = this.db.query<{ file: string }, [string]>("SELECT file FROM attachments WHERE chat_id = ?").all(id).map((r) => r.file);
    this.db.query("DELETE FROM chats WHERE id = ?").run(id);
    this.forget();
    return files;
  }

  expiredIncognito(now: number): string[] {
    return this.db.query<{ id: string }, [number]>("SELECT id FROM chats WHERE incognito = 1 AND expires_at < ?").all(now).map((r) => r.id);
  }

  /** Chats that never got a message (created, then the send failed or the tab closed). */
  emptyChatsOlderThan(ts: number): string[] {
    return this.db.query<{ id: string }, [number]>(
      "SELECT id FROM chats c WHERE c.created_at < ? AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id)",
    ).all(ts).map((r) => r.id);
  }

  // ---- messages ----

  messagesOf(chatId: string): MessageRow[] {
    return this.db.query<MessageRow, [string]>("SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at, id").all(chatId);
  }

  /** The stored steps of the user's replies whose text contains "://<host>" (site icons: hosts the user has met). */
  stepsMentioning(userId: string, host: string, limit = 20): string[] {
    const like = `%://${host.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.db
      .query<{ steps: string }, [string, string, number]>(
        "SELECT m.steps FROM messages m JOIN chats c ON c.id = m.chat_id WHERE c.user_id = ? AND m.steps LIKE ? ESCAPE '\\' LIMIT ?",
      )
      .all(userId, like, limit)
      .map((r) => r.steps);
  }

  getMessage(id: string): MessageRow | null {
    return this.db.query<MessageRow, [string]>("SELECT * FROM messages WHERE id = ?").get(id);
  }

  insertMessage(m: Omit<MessageRow, "id" | "created_at" | "updated_at" | "selected_child_id" | "stats" | "steps" | "widget_values" | "clock" | "answer"> & { id?: string; created_at?: number; stats?: string | null; steps?: string | null; widget_values?: string | null; clock?: string | null; answer?: string | null }): MessageRow {
    // created_at must be strictly increasing within a chat so versions and paths sort stably.
    const last = this.db.query<{ t: number | null }, [string]>("SELECT MAX(created_at) AS t FROM messages WHERE chat_id = ?").get(m.chat_id)?.t ?? 0;
    const now = Math.max(m.created_at ?? Date.now(), last + 1);
    const row: MessageRow = { ...m, id: m.id ?? newId(), selected_child_id: null, stats: m.stats ?? null, steps: m.steps ?? null, widget_values: m.widget_values ?? null, clock: m.clock ?? null, answer: m.answer ?? null, created_at: now, updated_at: now };
    this.db.query(`INSERT INTO messages (id, chat_id, parent_id, selected_child_id, role, content, thinking, thinking_ms, status, error, effort, usage, stats, steps, widget_values, clock, answer, created_at, updated_at)
      VALUES ($id, $chat_id, $parent_id, $selected_child_id, $role, $content, $thinking, $thinking_ms, $status, $error, $effort, $usage, $stats, $steps, $widget_values, $clock, $answer, $created_at, $updated_at)`).run(named(row));
    return row;
  }

  updatePartial(id: string, content: string, thinking: string, thinkingMs: number | null, steps: unknown = null) {
    this.db.query("UPDATE messages SET content = ?, thinking = ?, thinking_ms = ?, steps = ?, updated_at = ? WHERE id = ?")
      .run(content, thinking, thinkingMs, steps == null ? null : JSON.stringify(steps), Date.now(), id);
  }

  finishMessage(id: string, f: { content: string; thinking: string; thinkingMs: number | null; status: MessageStatus; error: string | null; usage: unknown; stats?: unknown; steps?: unknown }) {
    this.db.query("UPDATE messages SET content = ?, thinking = ?, thinking_ms = ?, status = ?, error = ?, usage = ?, stats = ?, steps = ?, updated_at = ? WHERE id = ?")
      .run(f.content, f.thinking, f.thinkingMs, f.status, f.error, f.usage == null ? null : JSON.stringify(f.usage),
        f.stats == null ? null : JSON.stringify(f.stats), f.steps == null ? null : JSON.stringify(f.steps), Date.now(), id);
  }

  setSelectedChildren(pairs: Array<{ parent: string; child: string }>) {
    const q = this.db.query("UPDATE messages SET selected_child_id = ? WHERE id = ?");
    this.db.transaction(() => {
      for (const p of pairs) q.run(p.child, p.parent);
    })();
  }

  /** Server start: any reply that was still streaming lost its run. */
  markInterrupted(): number {
    const n = this.db.query("UPDATE messages SET status = 'interrupted' WHERE status = 'streaming'").run().changes;
    this.db.query("UPDATE runs SET status = 'interrupted', ended_at = ? WHERE status = 'running'").run(Date.now());
    return n;
  }

  // ---- attachments ----

  insertAttachment(a: NewAttachment) {
    this.db.query(`INSERT INTO attachments (id, user_id, chat_id, message_id, mime, size, file, created_at, position, name, info, parent_id, part)
      VALUES ($id, $user_id, $chat_id, $message_id, $mime, $size, $file, $created_at, $position, $name, $info, $parent_id, $part)`)
      .run(named({ ...a, name: a.name ?? null, info: a.info ?? null, parent_id: a.parent_id ?? null, part: a.part ?? null }));
  }

  getAttachment(id: string, userId: string): AttachmentRow | null {
    return this.db.query<AttachmentRow, [string, string]>("SELECT * FROM attachments WHERE id = ? AND user_id = ?").get(id, userId);
  }

  /** What people sent, without what was made from it. */
  attachmentsOf(chatId: string): AttachmentRow[] {
    return this.db.query<AttachmentRow, [string]>("SELECT * FROM attachments WHERE chat_id = ? AND parent_id IS NULL ORDER BY position, created_at, id").all(chatId);
  }

  attachmentsOfMessage(messageId: string): AttachmentRow[] {
    return this.db.query<AttachmentRow, [string]>("SELECT * FROM attachments WHERE message_id = ? AND parent_id IS NULL ORDER BY position, created_at, id").all(messageId);
  }

  /** What was made from one. */
  partsOf(attachmentId: string): AttachmentRow[] {
    return this.db.query<AttachmentRow, [string]>("SELECT * FROM attachments WHERE parent_id = ? ORDER BY created_at, id").all(attachmentId);
  }

  partOf(attachmentId: string, part: string): AttachmentRow | null {
    return this.db.query<AttachmentRow, [string, string]>("SELECT * FROM attachments WHERE parent_id = ? AND part = ?").get(attachmentId, part);
  }

  /** All that someone has sent, and what isn't sent yet. */
  attachmentUse(userId: string): { bytes: number; waiting: number } {
    return this.db.query<{ bytes: number; waiting: number }, [string]>(
      "SELECT COALESCE(SUM(size), 0) AS bytes, COALESCE(SUM(message_id IS NULL AND parent_id IS NULL), 0) AS waiting FROM attachments WHERE user_id = ?",
    ).get(userId)!;
  }

  /** `names`: their paths in the chat's files, in the same order. */
  attachToMessage(ids: string[], userId: string, chatId: string, messageId: string, names: Array<string | null> = []): AttachmentRow[] {
    const q = this.db.query("UPDATE attachments SET chat_id = ?, message_id = ?, position = ?, name = COALESCE(?, name) WHERE id = ? AND user_id = ? AND message_id IS NULL");
    const parts = this.db.query("UPDATE attachments SET chat_id = ?, message_id = ? WHERE parent_id = ? AND user_id = ? AND message_id IS NULL");
    this.db.transaction(() => {
      ids.forEach((id, i) => {
        q.run(chatId, messageId, i, names[i] ?? null, id, userId);
        parts.run(chatId, messageId, id, userId);
      });
    })();
    return this.attachmentsOfMessage(messageId);
  }

  /** Uploads never sent with a message. Returns their files after deleting the rows. */
  deleteOrphanAttachments(olderThan: number): string[] {
    const rows = this.db.query<{ id: string; file: string }, [number]>(
      "SELECT id, file FROM attachments WHERE message_id IS NULL AND created_at < ?",
    ).all(olderThan);
    const q = this.db.query("DELETE FROM attachments WHERE id = ?");
    this.db.transaction(() => {
      for (const r of rows) q.run(r.id);
    })();
    return rows.map((r) => r.file);
  }

  /** Those that may be read now: the newest first. */
  unreadAttachments(): Array<{ id: string; user_id: string }> {
    return this.db.query<{ id: string; user_id: string }, []>(
      `SELECT id, user_id FROM attachments WHERE parent_id IS NULL AND name IS NOT NULL
        AND (info LIKE '%"again":true%' OR info LIKE '%can''t be read yet, only kept.%') ORDER BY created_at DESC LIMIT 200`,
    ).all();
  }

  setAttachmentInfo(id: string, info: string) {
    this.db.query("UPDATE attachments SET info = ? WHERE id = ?").run(info, id);
  }

  /** One that isn't sent yet, with what was made from it. Returns the files to remove. */
  deleteWaiting(id: string, userId: string): string[] {
    const a = this.getAttachment(id, userId);
    if (!a || a.message_id || a.parent_id) return [];
    const files = [a, ...this.partsOf(id)].map((r) => r.file);
    this.db.query("DELETE FROM attachments WHERE id = ?1 OR parent_id = ?1").run(id);
    return files;
  }

  setSteps(messageId: string, steps: string) {
    this.db.query("UPDATE messages SET steps = ? WHERE id = ?").run(steps, messageId);
  }

  // ---- files the model made (rows of text; nothing is on disk) ----

  /** All changes in a chat, over all its branches, without the texts. */
  fileRows(chatId: string): FileRow[] {
    return this.db.query<FileRow, [string]>("SELECT id, message_id, seq, path, op, size, lines, versions, title, ref, to_path, blob_id, by_user, created_at FROM files WHERE chat_id = ? ORDER BY seq").all(chatId);
  }

  addFileRow(chatId: string, messageId: string, c: NewChange & { size: number; lines: number; created_at?: number }): FileRow {
    const seq = (this.db.query<{ n: number | null }, [string]>("SELECT MAX(seq) AS n FROM files WHERE chat_id = ?").get(chatId)?.n ?? 0) + 1;
    const row: FileRow = {
      id: newId(), message_id: messageId, seq, path: c.path, op: c.op, size: c.size, lines: c.lines,
      versions: c.versions == null ? null : c.versions ? 1 : 0, title: c.title ?? null, ref: c.ref ?? null,
      to_path: c.to_path ?? null, blob_id: c.blob_id ?? null, by_user: c.by_user ? 1 : 0, created_at: c.created_at ?? Date.now(),
    };
    this.db.query(`INSERT INTO files (id, chat_id, message_id, seq, path, op, content, size, lines, versions, title, ref, to_path, blob_id, by_user, created_at)
      VALUES ($id, $chat_id, $message_id, $seq, $path, $op, $content, $size, $lines, $versions, $title, $ref, $to_path, $blob_id, $by_user, $created_at)`).run(named({ ...row, chat_id: chatId, content: c.content }));
    return row;
  }

  fileText(chatId: string, id: string): { path: string; content: string } | null {
    return this.db.query<{ path: string; content: string }, [string, string]>("SELECT path, content FROM files WHERE chat_id = ? AND id = ? AND content IS NOT NULL").get(chatId, id);
  }

  fileBytes(chatId: string): number {
    return this.db.query<{ n: number | null }, [string]>("SELECT SUM(size) AS n FROM files WHERE chat_id = ? AND content IS NOT NULL").get(chatId)?.n ?? 0;
  }

  /** Copies the changes along a path to a branched chat; `messages`: old message id → new one, `uploads`: the same for attachments. */
  copyFileRows(fromChat: string, toChat: string, messages: ReadonlyMap<string, string>, uploads: ReadonlyMap<string, string>) {
    const ids = new Map<string, string>();
    for (const r of this.fileRows(fromChat)) {
      const message = messages.get(r.message_id);
      if (!message) continue;
      const content = this.fileText(fromChat, r.id)?.content ?? null;
      const copy = this.addFileRow(toChat, message, {
        ...r, content, versions: r.versions === null ? null : r.versions === 1, by_user: r.by_user === 1,
        ref: r.ref && (ids.get(r.ref) ?? uploads.get(r.ref) ?? null), blob_id: r.blob_id && (uploads.get(r.blob_id) ?? null),
      });
      ids.set(r.id, copy.id);
      this.db.query("INSERT INTO artifact_files (file_id, artifact_id, n) SELECT ?, artifact_id, n FROM artifact_files WHERE file_id = ?").run(copy.id, r.id);
    }
  }

  // ---- the pictures in answers (their files: photos/photos.ts) ----

  photoSets(chatId: string): PhotoSetRow[] {
    return this.db.query<PhotoSetRow, [string]>("SELECT * FROM photo_sets WHERE chat_id = ? ORDER BY created_at, id").all(chatId);
  }

  photoSet(id: string, userId: string): PhotoSetRow | null {
    return this.db.query<PhotoSetRow, [string, string]>("SELECT p.* FROM photo_sets p JOIN chats c ON c.id = p.chat_id WHERE p.id = ? AND c.user_id = ?").get(id, userId);
  }

  photoSetIds(): Set<string> {
    return new Set(this.db.query<{ id: string }, []>("SELECT id FROM photo_sets").all().map((r) => r.id));
  }

  /** Fails when the message is gone. */
  addPhotoSet(p: Pick<PhotoSetRow, "chat_id" | "message_id" | "query" | "items">): PhotoSetRow {
    const row: PhotoSetRow = { id: newId(), ...p, created_at: Date.now() };
    this.db.query("INSERT INTO photo_sets (id, chat_id, message_id, query, items, created_at) VALUES ($id, $chat_id, $message_id, $query, $items, $created_at)").run(named(row));
    return row;
  }

  // ---- runs ----

  insertRun(r: { id: string; chat_id: string; message_id: string; effort: string | null }) {
    this.db.query("INSERT INTO runs (id, chat_id, message_id, status, effort, started_at) VALUES (?, ?, ?, 'running', ?, ?)")
      .run(r.id, r.chat_id, r.message_id, r.effort, Date.now());
  }

  finishRun(id: string, status: string, lastSeq: number) {
    this.db.query("UPDATE runs SET status = ?, ended_at = ?, last_seq = ? WHERE id = ?").run(status, Date.now(), lastSeq, id);
  }

  saveRunEvents(runId: string, rows: Array<{ seq: number; seq_to: number; type: string; data: string }>, lastSeq: number) {
    const q = this.db.query("INSERT OR REPLACE INTO run_events (run_id, seq, seq_to, type, data) VALUES (?, ?, ?, ?, ?)");
    const u = this.db.query("UPDATE runs SET last_seq = ? WHERE id = ?");
    this.db.transaction(() => {
      for (const r of rows) q.run(runId, r.seq, r.seq_to, r.type, r.data);
      u.run(lastSeq, runId);
    })();
  }

  runEvents(runId: string): Array<{ seq: number; seq_to: number; type: string; data: string }> {
    return this.db.query<{ seq: number; seq_to: number; type: string; data: string }, [string]>(
      "SELECT seq, seq_to, type, data FROM run_events WHERE run_id = ? ORDER BY seq",
    ).all(runId);
  }
}
