// The server's settings that admins change in the app (INF-9). They're stored in the database and apply at once; until one
// is changed, the value from the config file is used. A new setting is one more entry here (and its row in the UI).

import type { Database } from "bun:sqlite";
import type { Config } from "./config.ts";
import { HttpError } from "./http.ts";

interface NumberSetting {
  min: number;
  max: number;
  /** The value until an admin sets one. */
  first: (c: Config) => number;
}

const SETTINGS = {
  /** Tokens a reply writes before others get a turn at the node (node-queue.ts). */
  sliceTokens: { min: 64, max: 65_536, first: (c) => c.sliceTokens },
  /** People whose replies take turns at a node at the same time; the others wait in line (node-queue.ts). */
  activePeople: { min: 1, max: 100, first: () => 4 },
  /** 1: files can be shared with anyone who has the link. 0: such links open only for their owners (shares/). */
  publicLinks: { min: 0, max: 1, first: () => 1 },
} satisfies Record<string, NumberSetting>;

export type SettingId = keyof typeof SETTINGS;
const IDS = Object.keys(SETTINGS) as SettingId[];

interface TextSetting { max: number; first: (c: Config) => string }
const TEXTS = {
  /** What the app is called when it's installed, and where people sign in. (The programs that use the API go on with the config file's.) */
  appName: { max: 40, first: (c) => c.productName },
} satisfies Record<string, TextSetting>;
export type TextId = keyof typeof TEXTS;
/** On one line, without characters that can't be seen. */
const oneLine = (v: string) => v.replace(/[\p{Cc}\p{Cf}\p{Z}]+/gu, " ").trim();

export class Settings {
  private readonly own = new Map<string, number>();
  private readonly texts = new Map<string, string>();

  constructor(private readonly db: Database, private readonly config: Config) {
    for (const r of db.query<{ id: string; value: string }, []>("SELECT id, value FROM settings").all()) Object.hasOwn(TEXTS, r.id) ? this.texts.set(r.id, r.value) : this.own.set(r.id, Number(r.value));
  }

  get(id: SettingId): number {
    return this.own.get(id) ?? SETTINGS[id].first(this.config);
  }

  text(id: TextId): string {
    return this.texts.get(id) ?? TEXTS[id].first(this.config);
  }

  /** All of them, with what they may be. */
  view() {
    return {
      ...Object.fromEntries(IDS.map((id) => [id, { value: this.get(id), first: SETTINGS[id].first(this.config), min: SETTINGS[id].min, max: SETTINGS[id].max }])),
      ...Object.fromEntries((Object.keys(TEXTS) as TextId[]).map((id) => [id, { value: this.text(id), first: TEXTS[id].first(this.config), max: TEXTS[id].max }])),
    };
  }

  /** Changes the ones named: all of them or, when one is wrong, none. Null: back to the config file's. */
  change(changes: Record<string, unknown>) {
    const ids = Object.keys(changes);
    if (ids.length === 0) throw new HttpError(400, "nothing to change");
    for (const id of ids) {
      if (Object.hasOwn(TEXTS, id)) {
        const { max } = TEXTS[id as TextId], v = changes[id], text = typeof v === "string" ? oneLine(v) : "";
        if (v !== null && (!text || [...text].length > max)) throw new HttpError(400, `Use 1 to ${max} characters.`, id);
        if (v !== null) changes[id] = text;
        continue;
      }
      const s = Object.hasOwn(SETTINGS, id) ? SETTINGS[id as SettingId] : null;
      if (!s) throw new HttpError(400, "unknown setting");
      const v = changes[id];
      if (v !== null && (typeof v !== "number" || !Number.isInteger(v) || v < s.min || v > s.max)) {
        throw new HttpError(400, `Use a whole number from ${s.min.toLocaleString("en-US")} to ${s.max.toLocaleString("en-US")}.`, id);
      }
    }
    this.db.transaction(() => {
      for (const id of ids) {
        if (changes[id] === null) this.db.query("DELETE FROM settings WHERE id = ?").run(id);
        else this.db.query("INSERT INTO settings (id, value) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET value = ?2").run(id, String(changes[id]));
      }
    })();
    for (const id of ids) {
      const all: Map<string, unknown> = Object.hasOwn(TEXTS, id) ? this.texts : this.own;
      changes[id] === null ? all.delete(id) : all.set(id, changes[id]);
    }
  }
}
