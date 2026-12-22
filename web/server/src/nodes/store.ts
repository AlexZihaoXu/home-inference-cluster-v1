// The nodes in the database (INF-10), with their encrypted keys, and the list of what admins did to them.

import type { Database } from "bun:sqlite";
import { newId } from "../db.ts";
import { HttpError } from "../http.ts";
import { placeOf } from "./address.ts";
import { KEY_KINDS, type KeyBox, type KeyKind, type Keys } from "./secrets.ts";

interface Row {
  id: string; name: string; address: string; place: string; paused: number; web: number; removing: number;
  key_inference: string | null; key_admin: string | null; key_web: string | null; created_at: number;
}
export interface StoredNode {
  id: string;
  name: string;
  address: string;
  paused: boolean;
  web: boolean;
  removing: boolean;
  createdAt: number;
  /** Readable only here in the server: they never go into an answer or a log. */
  keys: Keys;
  /** Stored, but this server's key doesn't open them: they have to be entered again. */
  lost: KeyKind[];
}
export interface NodeChange {
  name?: string;
  address?: string;
  paused?: boolean;
  web?: boolean;
  removing?: boolean;
  /** Null: taken away. What isn't named stays. */
  keys?: Partial<Record<KeyKind, string | null>>;
}
export interface Change { id: number; at: number; who: string | null; nodeId: string; node: string; what: string }

const KEEP_CHANGES = 1000;
/** A row in `settings`, once a node was there: the config file's nodes don't count any more. */
const BEGUN = "nodesBegun";

export class NodeStore {
  constructor(private readonly db: Database, private readonly box: KeyBox, private readonly now: () => number = Date.now) {}

  private read(r: Row): StoredNode {
    const keys: Keys = {};
    const lost: KeyKind[] = [];
    for (const kind of KEY_KINDS) {
      const sealed = r[`key_${kind}`];
      if (sealed === null) continue;
      const key = this.box.unseal(r.id, kind, sealed);
      if (key === null) lost.push(kind);
      else keys[kind] = key;
    }
    return { id: r.id, name: r.name, address: r.address, paused: r.paused === 1, web: r.web === 1, removing: r.removing === 1, createdAt: r.created_at, keys, lost };
  }

  all(): StoredNode[] {
    return this.db.query<Row, []>("SELECT * FROM nodes ORDER BY created_at, rowid").all().map((r) => this.read(r));
  }

  get(id: string): StoredNode | null {
    const r = this.db.query<Row, [string]>("SELECT * FROM nodes WHERE id = ?").get(id);
    return r && this.read(r);
  }

  /** Whether there ever was a node. */
  get begun(): boolean {
    return this.db.query("SELECT 1 FROM settings WHERE id = ?").get(BEGUN) !== null;
  }

  private free(address: string, except = "") {
    const other = this.db.query<{ name: string; address: string; removing: number }, [string, string]>("SELECT name, address, removing FROM nodes WHERE place = ? AND id <> ?").get(placeOf(address), except);
    if (other) throw new HttpError(400, other.removing ? "The node at this address is still being removed." : `This node is already here${other.name ? `, as ${other.name}` : ""}.`, "address");
  }

  add(n: { name: string; address: string; web: boolean; keys: Keys }): StoredNode {
    return this.db.transaction(() => {
      this.free(n.address);
      const id = newId();
      this.db.query("INSERT INTO nodes (id, name, address, place, web, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, n.name, n.address, placeOf(n.address), n.web ? 1 : 0, this.now());
      this.db.query("INSERT OR IGNORE INTO settings (id, value) VALUES (?, '1')").run(BEGUN);
      this.setKeys(id, n.keys);
      return this.get(id)!;
    }).immediate();
  }

  change(id: string, c: NodeChange): StoredNode {
    return this.db.transaction(() => {
      if (c.address !== undefined) {
        this.free(c.address, id);
        this.db.query("UPDATE nodes SET address = ?, place = ? WHERE id = ?").run(c.address, placeOf(c.address), id);
      }
      if (c.name !== undefined) this.db.query("UPDATE nodes SET name = ? WHERE id = ?").run(c.name, id);
      for (const k of ["paused", "web", "removing"] as const) if (c[k] !== undefined) this.db.query(`UPDATE nodes SET ${k} = ? WHERE id = ?`).run(c[k] ? 1 : 0, id);
      if (c.keys) this.setKeys(id, c.keys);
      const node = this.get(id);
      if (!node) throw new HttpError(404, "This node isn't here any more.");
      return node;
    }).immediate();
  }

  private setKeys(id: string, keys: NonNullable<NodeChange["keys"]>) {
    for (const kind of KEY_KINDS) {
      const key = keys[kind];
      if (key !== undefined) this.db.query(`UPDATE nodes SET key_${kind} = ? WHERE id = ?`).run(key === null ? null : this.box.seal(id, kind, key), id);
    }
  }

  remove(id: string) {
    this.db.query("DELETE FROM nodes WHERE id = ?").run(id);
  }

  // ---- what admins did ----

  /** `what`: a short sentence without a subject ("Paused"). Never with a key in it. `who` null: the server itself. */
  note(who: string | null, node: { id: string; name: string }, what: string) {
    this.db.query("INSERT INTO node_changes (at, user_id, node_id, node_name, what) VALUES (?, (SELECT id FROM users WHERE id = ?), ?, ?, ?)").run(this.now(), who, node.id, node.name, what.slice(0, 1000));
    this.db.query("DELETE FROM node_changes WHERE id <= (SELECT MAX(id) FROM node_changes) - ?").run(KEEP_CHANGES);
  }

  /** What a node was last called when something was noted about it; also one that is gone. */
  lastName(id: string): string | null {
    return this.db.query<{ name: string }, [string]>("SELECT node_name AS name FROM node_changes WHERE node_id = ? ORDER BY id DESC LIMIT 1").get(id)?.name || null;
  }

  /** Newest first. */
  changes(node: string | null, limit: number): Change[] {
    return this.db.query<Change, [string | null, number]>(`
      SELECT c.id, c.at, u.name AS who, c.node_id AS nodeId, c.node_name AS node, c.what
      FROM node_changes c LEFT JOIN users u ON u.id = c.user_id WHERE ?1 IS NULL OR c.node_id = ?1 ORDER BY c.id DESC LIMIT ?2`).all(node, limit);
  }
}
