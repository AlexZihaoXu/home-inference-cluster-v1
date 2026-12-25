// The nodes' keys at rest. They are encrypted (AES-256-GCM, a random nonce each time) with this server's own key, which
// lies in a file of its own: a copy of the database alone gives none of them away. Which node and which kind of key it is
// goes into the encryption too, so a value moved to another row doesn't open. The key that signs notifications ("push", of no node)
// is kept in the same way (notifications/store.ts).

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export const KEY_KINDS = ["inference", "admin", "web"] as const;
export type KeyKind = (typeof KEY_KINDS)[number];
type Sealed = KeyKind | "push";
/** A node's keys, readable. */
export type Keys = Partial<Record<KeyKind, string>>;

const VERSION = "v1.";
const NONCE = 12;
const TAG = 16;

export class KeyBox {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error("the server key must have 32 bytes");
  }

  /** The key in the file, which is made (mode 600) when there is none. `made`: it's new. */
  static open(path: string): { box: KeyBox; made: boolean } {
    try {
      mkdirSync(dirname(path), { recursive: true });
      const f = openSync(path, "wx", 0o600); // fails when it's there: never written over
      const key = randomBytes(32);
      try {
        writeSync(f, `${key.toString("base64url")}\n`);
        fsyncSync(f);
      } finally {
        closeSync(f);
      }
      return { box: new KeyBox(key), made: true };
    } catch (err) {
      if ((err as { code?: string }).code !== "EEXIST") throw new Error(`can't make the server key file ${path}: ${(err as { code?: string }).code ?? "error"}`);
    }
    if (statSync(path).mode & 0o077) {
      console.warn(`server key: ${path} could be read by others; set to mode 600`);
      chmodSync(path, 0o600);
    }
    const text = readFileSync(path, "utf8").trim();
    // Never replaced by a new one: with that, all stored keys would be lost for good.
    if (!/^[A-Za-z0-9_-]{43}$/.test(text)) throw new Error(`${path} doesn't hold a server key; put the right file back (without it, move it away and enter the nodes' keys again)`);
    return { box: new KeyBox(Buffer.from(text, "base64url")), made: false };
  }

  private bound = (node: string, kind: Sealed) => Buffer.from(`inference-v1 node key\0${node}\0${kind}`);

  seal(node: string, kind: Sealed, secret: string): string {
    const nonce = randomBytes(NONCE);
    const c = createCipheriv("aes-256-gcm", this.key, nonce, { authTagLength: TAG });
    c.setAAD(this.bound(node, kind));
    return VERSION + Buffer.concat([nonce, c.update(secret, "utf8"), c.final(), c.getAuthTag()]).toString("base64url");
  }

  /** Null: not sealed with this key, for this node, as this kind; or changed since. */
  unseal(node: string, kind: Sealed, sealed: string): string | null {
    if (!sealed.startsWith(VERSION)) return null;
    const raw = Buffer.from(sealed.slice(VERSION.length), "base64url");
    if (raw.length < NONCE + TAG) return null;
    try {
      const d = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, NONCE), { authTagLength: TAG });
      d.setAAD(this.bound(node, kind));
      d.setAuthTag(raw.subarray(raw.length - TAG));
      return Buffer.concat([d.update(raw.subarray(NONCE, raw.length - TAG)), d.final()]).toString("utf8");
    } catch {
      return null;
    }
  }
}
