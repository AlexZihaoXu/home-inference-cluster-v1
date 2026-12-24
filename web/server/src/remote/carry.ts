// Images and other files on their way to pi, and pictures on their way from there to a page. They are only ever in memory, until
// the other side has them or didn't come for them (docs/remote-sessions.md): nothing here writes them, or their names, anywhere.

import { newId } from "../db.ts";
import { uploadName } from "../files/paths.ts";
import { sniffImage } from "../images.ts";
import { FILES, MAX_PICTURE } from "./limits.ts";

/** One of a form, as Bun gives it. */
export type Attached = Blob & { name?: string };
interface Held { user: string; bytes: Uint8Array<ArrayBuffer> }
interface Place { user: string; bytes: Uint8Array<ArrayBuffer> | null; /** Gives its room back; null: nobody has brought anything. */ leave: (() => void) | null; over: boolean }
export interface Offer { id: string; name: string; type: string; size: number }

/** What the browser says it is, unless it says that it's an image and it isn't. */
function typeOf(said: string, bytes: Uint8Array): string {
  const type = said.split(";")[0]!.trim().toLowerCase();
  return sniffImage(bytes)?.mime ?? (/^[a-z]+\/[a-z0-9.+-]{1,80}$/.test(type) && type !== "image/png" && type !== "image/jpeg" ? type : "application/octet-stream");
}

/** What a picture is by its first bytes, of those that every browser shows. */
export function pictureType(b: Uint8Array): string | null {
  const at = (from: number, s: string) => s === String.fromCharCode(...b.subarray(from, from + s.length));
  return sniffImage(b)?.mime ?? (at(0, "GIF8") ? "image/gif" : at(0, "RIFF") && at(8, "WEBP") ? "image/webp" : at(4, "ftypavif") ? "image/avif" : null);
}

export class Carry {
  private readonly held = new Map<string, Held>();
  private readonly places = new Map<string, Place>();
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

  /** A place for a picture that pi is asked for. `bytes`: once it's there. */
  expect(user: string): { id: string; bytes: () => Uint8Array<ArrayBuffer> | null; drop: () => void } {
    const id = newId(24);
    const place: Place = { user, bytes: null, leave: null, over: false };
    this.places.set(id, place);
    return {
      id, bytes: () => place.bytes,
      drop: () => {
        this.places.delete(id);
        place.over = true;
        place.bytes = null;
        place.leave?.();
      },
    };
  }
  /** pi brings it. The status to answer with. */
  async take(user: string, id: string, req: Request): Promise<200 | 404 | 411 | 413 | 429> {
    const place = this.places.get(id);
    if (place?.user !== user || place.leave) return 404;
    const size = Number(req.headers.get("content-length") ?? "0");
    if (!size) return 411;
    if (size > MAX_PICTURE) return 413;
    const leave = this.room(user, size);
    if (!leave) return 429;
    place.leave = leave;
    const bytes = await req.bytes().catch(() => null);
    if (place.over) leave(); // the page has gone, or it took too long
    else place.bytes = bytes as Uint8Array<ArrayBuffer> | null;
    return bytes && !place.over ? 200 : 404;
  }

  /** Bytes that room is kept for, and files that are held (for tests). */
  get now() {
    return { bytes: this.all, files: this.held.size + this.places.size };
  }
}
