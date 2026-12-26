import type { Database } from "bun:sqlite";

/** Migration 30: which question a message answers (answers.ts), and in which chats the page may answer the one for the location by
 * itself: "near" or "exact". A copy of a chat starts without that. */
export function migrateAnswers(db: Database) {
  const has = (table: string, column: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (!has("messages", "answer")) db.exec("ALTER TABLE messages ADD COLUMN answer TEXT");
  if (!has("chats", "location_allowed")) db.exec("ALTER TABLE chats ADD COLUMN location_allowed TEXT");
}
