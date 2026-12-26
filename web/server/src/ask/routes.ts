import type { Database } from "bun:sqlite";
import { json, ownChat, type Route } from "../http.ts";

/** From now on the location is asked for again in this chat. (It's allowed with an answer: `send` in app.ts.) */
export const askRoutes = (db: Database): Route[] => [
  ownChat("DELETE", "/api/chats/:chat/location", (_c, chat) => {
    db.query("UPDATE chats SET location_allowed = NULL WHERE id = ?").run(chat.id);
    return json({ ok: true });
  }),
];
