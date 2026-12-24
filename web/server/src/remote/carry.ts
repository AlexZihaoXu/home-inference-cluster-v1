// Images and other files on their way to pi. They are only ever in memory, from when a page sends them until pi has them or didn't
// come for them (docs/remote-sessions.md): nothing here writes them, or their names, anywhere.

import { newId } from "../db.ts";
import { uploadName } from "../files/paths.ts";
import { sniffImage } from "../images.ts";
import { FILES } from "./limits.ts";

/** One of a form, as Bun gives it. */
export type Attached = Blob & { name?: string };
interface Held { user: string; bytes: Uint8Array<ArrayBuffer> }
export interface Offer { id: string; name: string; type: string; size: number }

/** What the browser says it is, unless it says that it's an image and it isn't. */
function typeOf(said: string, bytes: Uint8Array): string {
  const type = said.split(";")[0]!.trim().toLowerCase();
  return sniffImage(bytes)?.mime ?? (/^[a-z]+\/[a-z0-9.+-]{1,80}$/.test(type) && type !== "image/png" && type !== "image/jpeg" ? type : "application/octet-stream");
}

export class Carry {
  private readonly held = new Map<string, Held>();
  private readonly people = new Map<string, number>();
  private all = 0;

  /** Room for a message of so many bytes, before any of it is read. Null: too much is on its way already. The result gives it back. */
  room(user: string, bytes: number): (() => void) | null {
    const theirs = this.people.get(user) ?? 0;
    if (theirs + bytes > FILES.person || this.all + bytes > FILES.all) return null;
    this.people.set(user, theirs + bytes);
    this.all += bytes;
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.all -= bytes;
      const left = this.people.get(user)! - bytes;
      if (left > 0) this.people.set(user, left);
      else this.people.delete(user);
    };
  }

  /** For pi to fetch, until `drop`. */
  async hold(user: string, files: readonly Attached[]): Promise<Offer[]> {
    const all: Offer[] = [];
    try {
      for (const f of files) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const id = newId(24);
        this.held.set(id, { user, bytes });
        all.push({ id, name: uploadName(f.name || "file"), type: typeOf(f.type, bytes), size: bytes.length });
      }
      return all;
    } catch (err) {
      this.drop(all);
      throw err;
    }
  }
  drop(files: readonly Offer[]) {
    for (const f of files) this.held.delete(f.id);
  }

  /** Only for whoever sent it. */
  get(user: string, id: string): Uint8Array<ArrayBuffer> | null {
    const f = this.held.get(id);
    return f?.user === user ? f.bytes : null;
  }

  /** Bytes that room is kept for, and files that are held (for tests). */
  get now() {
    return { bytes: this.all, files: this.held.size };
  }
}
