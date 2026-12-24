// How much of the images people send is taken, sent on and held in memory. A message's images belong to each later request
// too. A node usually still has them (nodes/threads.ts); when it doesn't, they go there again, as base64 in one JSON body, and
// exist several times over while it's put together.

import type { AttachmentRow } from "./db.ts";
import { HttpError } from "./http.ts";

const MIB = 1024 * 1024;

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.slice(from, to));
const IMAGE_TYPES: Array<{ mime: string; ext: string; test: (b: Uint8Array) => boolean }> = [
  { mime: "image/png", ext: "png", test: (b) => b[0] === 0x89 && ascii(b, 1, 4) === "PNG" },
  { mime: "image/jpeg", ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  // PNG and JPEG only: the node and engine refuse WebP and others. The browser converts them first.
];

/** The image type from the file's first bytes (the browser's claim isn't trusted). */
export function sniffImage(bytes: Uint8Array): { mime: string; ext: string } | null {
  if (bytes.length < 12) return null;
  const t = IMAGE_TYPES.find((t) => t.test(bytes));
  return t ? { mime: t.mime, ext: t.ext } : null;
}
/** One message's images. As base64 that is 27 MiB of the 32 that a node takes (docs/node-api.md, max_body_mib). */
export const MESSAGE_IMAGES = 20 * MIB;
/** All images of a chat that are sent to the model: the newest ones that fit. */
export const CHAT_IMAGES = 20 * MIB;
/** Images on their way to the nodes at the same time; the others wait. The server has 1 GiB. */
const ALL_IMAGES = 24 * MIB;

/** What a request can hold of them, with those that tools showed in this reply. */
export const REQUEST_IMAGES = 23 * MIB;

type Image = Pick<AttachmentRow, "id" | "size">;
const total = (images: readonly Image[]) => images.reduce((n, a) => n + a.size, 0);

export function checkImages(images: readonly Image[]) {
  const size = total(images);
  if (size > MESSAGE_IMAGES) {
    throw new HttpError(413, `These images are too large together: ${Math.ceil(size / MIB)} MB, and one message can have ${MESSAGE_IMAGES / MIB} MB. Remove some, or send them in several messages.`);
  }
}

/** The images that go to the model, out of all on the way to it, oldest first. From the first that doesn't fit back, none. */
export function newestThatFit<T extends Image>(images: readonly T[]): { sent: Set<string>; size: number } {
  const sent = new Set<string>();
  let size = 0;
  for (let i = images.length - 1; i >= 0 && size + images[i]!.size <= CHAT_IMAGES; i--) {
    sent.add(images[i]!.id);
    size += images[i]!.size;
  }
  return { sent, size };
}

/** What the model reads in place of images that were left out. */
export function leftOutNote(left: number, of: number): string {
  if (!left) return "";
  const which = left < of ? `The first ${left} of the ${of} images of this message ${left === 1 ? "was" : "were"}` : of === 1 ? "The image of this message was" : `The ${of} images of this message were`;
  return `\n\n[${which} left out: this chat's images are too large to send all of them. You can't see ${left === 1 ? "it" : "them"} now. If it matters, say so and ask for ${left === 1 ? "it" : "them"} again.]`;
}

/** Room for images that are being sent. Whoever finds none waits for their turn. */
export class ImageRoom {
  private used = 0;
  private readonly queue: Array<{ size: number; go: () => void }> = [];

  /** Resolves with what gives the room back. Rejects when `signal` aborts first. */
  async take(size: number, signal: AbortSignal, waiting: (on: boolean) => void): Promise<() => void> {
    if (size === 0) return () => {};
    signal.throwIfAborted();
    if (this.queue.length > 0 || this.used + size > ALL_IMAGES) {
      waiting(true);
      await new Promise<void>((resolve, reject) => {
        const entry = { size, go: () => (signal.removeEventListener("abort", left), resolve()) };
        const left = () => {
          this.queue.splice(this.queue.indexOf(entry), 1);
          reject(signal.reason);
          this.next(); // those behind it may fit
        };
        signal.addEventListener("abort", left, { once: true });
        this.queue.push(entry);
      });
      waiting(false);
    } else this.used += size;
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.used -= size;
      this.next();
    };
  }

  private next() {
    while (this.queue.length > 0 && this.used + this.queue[0]!.size <= ALL_IMAGES) {
      const e = this.queue.shift()!;
      this.used += e.size;
      e.go();
    }
  }
}
