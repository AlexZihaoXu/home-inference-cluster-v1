// Artifacts (INF-22): texts that a person keeps, whichever chat or pi session made them. Each change is a whole new version that
// says when it was made, from where, and what is different. Every question names the person, so nobody's is ever found for someone
// else.

import type { Database } from "bun:sqlite";
import { newId } from "../db.ts";
import { delta } from "../files/delta.ts";
import { byteLength, countLines, formatSize } from "../files/lines.ts";
import { checkTextName, uploadName } from "../files/paths.ts";
import { cleanTitle } from "../files/tools.ts";

export const ARTIFACT_LIMITS = {
  /** One version. */
  text: 2 * 1024 * 1024,
  /** Of one person. */
  count: 500,
  /** Of one artifact; then the oldest go. */
  versions: 200,
  /** Everything of one person, old versions included. */
  stored: 256 * 1024 * 1024,
};
export type ArtifactLimits = typeof ARTIFACT_LIMITS;
const NOTE = 200;

export interface ArtifactRow {
  id: string;
  user_id: string;
  title: string;
  name: string;
  chat_id: string | null;
  version: number;
  created_at: number;
  updated_at: number;
}

/** A pi session, as the package tells it. `device`: our id (remote/rows.ts). */
export interface SessionSource { device: string; computer: string; session: string; name: string; folder: string }
/** Where a version comes from. */
export type Source =
  | { kind: "chat"; chat: string; message: string }
  | { kind: "hand"; chat: string | null }
  | { kind: "session"; key: string; session: SessionSource }
  | { kind: "key"; key: string };

/** The same as it's shown. A chat or a key that was deleted is null. */
export interface SourceView {
  kind: "chat" | "session" | "hand" | "key";
  chat?: { id: string; title: string | null } | null;
  message?: string;
  /** hand: this version again. */
  restored?: number;
  /** `id`: its row on the Code page, if there is one. */
  session?: { id?: string; computer: string; name: string; folder: string };
  /** Its name. */
  key?: string | null;
}

/** `name`: the file's name then, whose ending says what this version is. */
export interface VersionView { n: number; name: string; at: number; note: string | null; size: number; lines: number; added?: number; removed?: number; source: SourceView }
export interface ArtifactView { id: string; title: string; name: string; version: number; createdAt: number; updatedAt: number; latest: VersionView }

interface VersionRow {
  n: number; name: string; size: number; lines: number; added: number | null; removed: number | null; note: string | null; source: SourceView["kind"];
  chat_id: string | null; chat_title: string | null; message_id: string | null; restored: number | null; key_name: string | null;
  device_name: string | null; session_name: string | null; folder: string | null; remote_id: string | null; created_at: number;
}

/** What can't be done, in words for whoever asked, a model too. */
export class ArtifactError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 413 = 409) {
    super(message);
  }
}
/** The update was made from an older version. */
export class NewerVersion extends ArtifactError {
  constructor(readonly artifact: ArtifactView, readonly base: number) {
    super(`"${artifact.title}" has a newer version by now: ${artifact.version}, and this was made from ${base}.`);
  }
}

export interface Change { content: string; title?: unknown; name?: unknown; note?: unknown; source: Source; /** The state of a chat's file with this text. */ file?: string }

const VERSION = `
  SELECT v.n, v.name, v.size, v.lines, v.added, v.removed, v.note, v.source, v.chat_id, c.title AS chat_title, v.message_id, v.restored, k.name AS key_name,
    v.device_name, v.session_name, v.folder, r.id AS remote_id, v.created_at, v.artifact_id
  FROM artifact_versions v JOIN artifacts a ON a.id = v.artifact_id LEFT JOIN chats c ON c.id = v.chat_id LEFT JOIN api_keys k ON k.id = v.key_id
    LEFT JOIN remote_sessions r ON r.user_id = a.user_id AND r.device_id = v.device_id AND r.session_id = v.session_id`;

function sourceOf(r: VersionRow): SourceView {
  const chat = r.chat_id ? { id: r.chat_id, title: r.chat_title } : null;
  switch (r.source) {
    case "chat": return { kind: "chat", chat, ...(r.message_id ? { message: r.message_id } : {}) };
    case "hand": return r.restored !== null ? { kind: "hand", restored: r.restored } : { kind: "hand", chat };
    case "session": return { kind: "session", session: { ...(r.remote_id ? { id: r.remote_id } : {}), computer: r.device_name ?? "", name: r.session_name ?? "", folder: r.folder ?? "" } };
    case "key": return { kind: "key", key: r.key_name };
  }
}
const versionOf = (r: VersionRow): VersionView => ({
  n: r.n, name: r.name, at: r.created_at, note: r.note, size: r.size, lines: r.lines, ...(r.added !== null && r.removed !== null ? { added: r.added, removed: r.removed } : {}), source: sourceOf(r),
});

const note = (raw: unknown): string | null => {
  const s = typeof raw === "string" ? raw.slice(0, 4 * NOTE).toWellFormed().replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim() : "";
  return s ? (s.length > NOTE ? `${s.slice(0, NOTE - 1).toWellFormed().replace(/\uFFFD$/, "").trimEnd()}…` : s) : null;
};

/** A file's name without its folders. Only what holds text can be an artifact. */
export function artifactName(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new ArtifactError("It needs a file name with an ending, such as plan.md.", 400);
  const name = uploadName(raw.trim());
  try {
    checkTextName(name);
  } catch (err) {
    throw new ArtifactError((err as Error).message, 400);
  }
  return name;
}
const endingOf = (name: string) => /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? "";

export class Artifacts {
  /** `changed`: called after each change, with what is gone or different. */
  constructor(private readonly db: Database, private readonly now: () => number = Date.now, private readonly changed: (userId: string, ids: readonly string[]) => void = () => {}, private readonly limits: ArtifactLimits = ARTIFACT_LIMITS) {}

  // ---- looking ----

  row(userId: string, id: string): ArtifactRow | null {
    return this.db.query<ArtifactRow, [string, string]>("SELECT * FROM artifacts WHERE user_id = ? AND id = ?").get(userId, id);
  }

  private need(userId: string, id: string): ArtifactRow {
    const row = this.row(userId, id);
    if (!row) throw new ArtifactError("This artifact isn't here any more.", 404);
    return row;
  }

  get(userId: string, id: string): ArtifactView | null {
    return this.views(userId, id)[0] ?? null;
  }

  /** The last changed first. `query`: words in the title, the name or the newest text. */
  list(userId: string, query = ""): ArtifactView[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10);
    if (!words.length) return this.views(userId);
    const hit = "(instr(lower(a.title || ' ' || a.name), ?) > 0 OR instr(lower(v.content), ?) > 0)";
    const found = new Set(this.db.query<{ id: string }, string[]>(
      `SELECT a.id FROM artifacts a JOIN artifact_versions v ON v.artifact_id = a.id AND v.n = a.version WHERE a.user_id = ? AND ${words.map(() => hit).join(" AND ")}`,
    ).all(userId, ...words.flatMap((w) => [w, w])).map((r) => r.id));
    return this.views(userId).filter((a) => found.has(a.id));
  }

  private views(userId: string, id: string | null = null): ArtifactView[] {
    const rows = this.db.query<ArtifactRow, [string, string | null]>("SELECT * FROM artifacts WHERE user_id = ?1 AND (?2 IS NULL OR id = ?2) ORDER BY updated_at DESC, rowid DESC").all(userId, id);
    const latest = new Map(this.db.query<VersionRow & { artifact_id: string }, [string, string | null]>(`${VERSION} WHERE a.user_id = ?1 AND v.n = a.version AND (?2 IS NULL OR a.id = ?2)`).all(userId, id).map((r) => [r.artifact_id, versionOf(r)]));
    return rows.map((r) => ({ id: r.id, title: r.title, name: r.name, version: r.version, createdAt: r.created_at, updatedAt: r.updated_at, latest: latest.get(r.id)! }));
  }

  /** The newest first. */
  versions(userId: string, id: string): VersionView[] {
    return this.db.query<VersionRow, [string, string]>(`${VERSION} WHERE a.user_id = ? AND a.id = ? ORDER BY v.n DESC`).all(userId, id).map(versionOf);
  }

  /** `n`: the newest when it's left out. */
  text(userId: string, id: string, n?: number): { n: number; name: string; content: string } {
    const row = this.need(userId, id);
    const v = this.db.query<{ n: number; name: string; content: string }, [string, number]>("SELECT n, name, content FROM artifact_versions WHERE artifact_id = ? AND n = ?").get(id, n ?? row.version);
    if (!v) throw new ArtifactError(`Version ${n} of "${row.title}" isn't here. The newest is ${row.version}.`, 404);
    return v;
  }

  // ---- changing ----

  create(userId: string, c: Change): ArtifactView {
    const name = artifactName(c.name);
    const title = cleanTitle(c.title) ?? name;
    return this.change(userId, () => {
      const { n } = this.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM artifacts WHERE user_id = ?").get(userId)!;
      if (n >= this.limits.count) throw new ArtifactError(`There are ${this.limits.count} artifacts already, the most there can be. The user can delete some in HIC.`);
      const [id, now] = [`art${newId()}`, this.now()];
      this.db.query("INSERT INTO artifacts (id, user_id, title, name, chat_id, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)")
        .run(id, userId, title, name, "chat" in c.source ? c.source.chat : null, now, now);
      this.add(this.need(userId, id), c, null);
      return id;
    });
  }

  /** The next version. `base`: the one it was made from. `same`: nothing was different, so there's no new one. */
  update(userId: string, id: string, base: number, c: Change): { artifact: ArtifactView; same: boolean } {
    let same = false;
    const artifact = this.change(userId, () => {
      const row = this.need(userId, id);
      const latest = this.text(userId, id);
      if (base !== row.version) {
        if (!Number.isInteger(base) || base < 1 || base > row.version) throw new ArtifactError(`"${row.title}" has no version ${base}. The newest is ${row.version}.`, 400);
        throw new NewerVersion(this.get(userId, id)!, base);
      }
      const title = cleanTitle(c.title) ?? row.title;
      // Its name stays, unless it's something else now.
      const given = c.name === undefined || c.name === null ? null : artifactName(c.name);
      const name = given && (c.source.kind === "key" || c.source.kind === "session" || endingOf(given) !== endingOf(row.name)) ? given : row.name;
      if (title !== row.title || name !== row.name) this.db.query("UPDATE artifacts SET title = ?, name = ?, updated_at = ? WHERE id = ?").run(title, name, this.now(), id);
      same = latest.content === c.content.toWellFormed();
      if (!same) this.add({ ...row, name }, c, latest.content);
      else {
        this.db.query("UPDATE artifact_versions SET name = ? WHERE artifact_id = ? AND n = ?").run(name, id, row.version);
        if (c.file) this.link(c.file, id, row.version);
      }
      return id;
    });
    return { artifact, same };
  }

  rename(userId: string, id: string, to: { title?: unknown; name?: unknown }): ArtifactView {
    return this.change(userId, () => {
      const row = this.need(userId, id);
      const title = to.title === undefined ? row.title : cleanTitle(to.title);
      if (!title) throw new ArtifactError("It needs a name.", 400);
      const name = to.name === undefined ? row.name : artifactName(to.name);
      this.db.query("UPDATE artifacts SET title = ?, name = ? WHERE id = ?").run(title, name, id);
      this.db.query("UPDATE artifact_versions SET name = ? WHERE artifact_id = ? AND n = ?").run(name, id, row.version);
      return id;
    });
  }

  /** An older version again, as a new one. */
  restore(userId: string, id: string, n: number): ArtifactView {
    return this.change(userId, () => {
      const row = this.need(userId, id);
      if (n === row.version) throw new ArtifactError("That is the current version.");
      const { name, content } = this.text(userId, id, n);
      this.db.query("UPDATE artifacts SET name = ? WHERE id = ?").run(name, id);
      this.add({ ...row, name }, { content, source: { kind: "hand", chat: null } }, this.text(userId, id).content, n);
      return id;
    });
  }

  /** With all versions. The backups come after (forget/). */
  remove(userId: string, ids: readonly string[]) {
    const gone = ids.filter((id) => this.db.query("DELETE FROM artifacts WHERE user_id = ? AND id = ?").run(userId, id).changes > 0);
    if (!gone.length) return;
    this.db.query("PRAGMA wal_checkpoint(TRUNCATE)").all(); // as for chats (Store.forget)
    this.changed(userId, gone);
  }

  private change(userId: string, run: () => string): ArtifactView {
    const id = this.db.transaction(run).immediate();
    this.changed(userId, [id]);
    return this.get(userId, id)!;
  }

  private add(row: ArtifactRow, c: Change, before: string | null, restored: number | null = null) {
    if (typeof c.content !== "string" || c.content.includes("\0")) throw new ArtifactError("An artifact can only hold text.", 400);
    const content = c.content.toWellFormed();
    const size = byteLength(content);
    if (size > this.limits.text) throw new ArtifactError(`This is ${formatSize(size)}. An artifact can have ${formatSize(this.limits.text)}.`, 413);
    const { n: stored } = this.db.query<{ n: number }, [string]>("SELECT coalesce(sum(v.size), 0) AS n FROM artifact_versions v JOIN artifacts a ON a.id = v.artifact_id WHERE a.user_id = ?").get(row.user_id)!;
    if (stored + size > this.limits.stored) throw new ArtifactError(`The storage for artifacts is full (${formatSize(this.limits.stored)}, old versions included). The user can delete some in HIC.`, 413);
    const [n, now, s] = [row.version + 1, this.now(), c.source];
    const d = before === null ? null : delta(before, content);
    const pi = s.kind === "session" ? s.session : null;
    const chat = "chat" in s ? s.chat : null;
    this.db.query(`INSERT INTO artifact_versions (artifact_id, n, name, content, size, lines, added, removed, note, source, chat_id, message_id, restored, key_id, device_id, device_name, session_id, session_name, folder, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(row.id, n, row.name, content, size, countLines(content), d?.added ?? null, d?.removed ?? null, note(c.note), s.kind, chat, s.kind === "chat" ? s.message : null, restored,
        "key" in s ? s.key : null, pi?.device ?? null, pi?.computer ?? null, pi?.session ?? null, pi?.name ?? null, pi?.folder ?? null, now);
    this.db.query("UPDATE artifacts SET version = ?, updated_at = ? WHERE id = ?").run(n, now, row.id);
    // (But for the one that a link stays on.)
    this.db.query("DELETE FROM artifact_versions WHERE artifact_id = ?1 AND n <= ?2 AND n NOT IN (SELECT version FROM shares WHERE artifact_id = ?1 AND version IS NOT NULL)").run(row.id, n - this.limits.versions);
    if (c.file) this.link(c.file, row.id, n);
  }

  // ---- chats ----

  /** This state of a chat's file has the text of that version. */
  link(file: string, id: string, n: number) {
    this.db.query("INSERT OR REPLACE INTO artifact_files (file_id, artifact_id, n) VALUES (?, ?, ?)").run(file, id, n);
  }

  /** The artifact that a file was last published to or came from, and which version it had then. `states`: the file's, the newest first. */
  linkOf(states: readonly string[]): { artifact: string; n: number; file: string } | null {
    if (!states.length) return null;
    return this.db.query<{ artifact: string; n: number; file: string }, [string]>(
      "SELECT f.artifact_id AS artifact, f.n, f.file_id AS file FROM json_each(?) s JOIN artifact_files f ON f.file_id = s.value ORDER BY s.key LIMIT 1",
    ).get(JSON.stringify(states));
  }

  ownerOf(id: string): string | null {
    return this.db.query<{ user_id: string }, [string]>("SELECT user_id FROM artifacts WHERE id = ?").get(id)?.user_id ?? null;
  }

  /** Those that began in a chat. */
  begunIn(userId: string, chatId: string): string[] {
    return this.db.query<{ id: string }, [string, string]>("SELECT id FROM artifacts WHERE user_id = ? AND chat_id = ?").all(userId, chatId).map((r) => r.id);
  }
  /** One that began there from a file of this name. */
  namedIn(userId: string, chatId: string, name: string): ArtifactView | null {
    const id = this.db.query<{ id: string }, [string, string, string]>("SELECT id FROM artifacts WHERE user_id = ? AND chat_id = ? AND name = ? ORDER BY updated_at DESC LIMIT 1").get(userId, chatId, name)?.id;
    return id ? this.get(userId, id) : null;
  }
  /** Those with a version from there. */
  touchedIn(chatId: string): Array<{ id: string; user: string }> {
    return this.db.query<{ id: string; user: string }, [string]>("SELECT DISTINCT a.id, a.user_id AS user FROM artifact_versions v JOIN artifacts a ON a.id = v.artifact_id WHERE v.chat_id = ?").all(chatId);
  }
}
