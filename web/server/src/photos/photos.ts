// Pictures in answers (INF-5). The model writes <photos query="…" count="2"/> (tag.ts); while the text goes on, this
// server searches (search.ts), fetches the first pictures that work, and stores them with the message. The text never
// waits for it: the page asks for a tag's pictures and gets them when they're there.
//
// - Only this server fetches, the same safe way as open_page (web/safe-fetch.ts). A picture is what its bytes say
//   (image.ts), and the page gets it by our own id, never by an address.
// - The choice is stored (photo_sets): a reload, another device and a branch show the same pictures, and nothing is
//   searched twice. "Nothing found" is stored too. Titles and pages are the search's, never the model's.
// - The files are a cache: up to a size, and until nobody has looked at them for a while. After that a picture is
//   fetched again from its stored address. A file without a row is removed, so what is deleted takes its files along.

import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PhotoSetRow, Store } from "../db.ts";
import { Tree } from "../tree.ts";
import { type ImageInfo, readImage, unfit } from "./image.ts";
import { type FoundImage, type ImageSearch, rankImages } from "./search.ts";
import { type PhotoTag, photoTags } from "./tag.ts";

/** One picture of a set, as stored. */
interface StoredPhoto extends FoundImage {
  width: number;
  height: number;
}

/** One picture as the page gets it. */
export interface UiPhoto {
  src: string;
  title: string;
  page: string;
  width: number;
  height: number;
}

export type PictureFetch = (url: string, opt: { signal: AbortSignal; timeoutMs: number; maxBytes: number }) => Promise<{ body: Uint8Array; truncated: boolean }>;

export interface PhotosOptions {
  store: Store;
  dir: string;
  /** null: no new pictures (web tools off); stored ones still show. */
  search: ImageSearch | null;
  fetch: PictureFetch;
  /** Bytes on disk, and how long a file stays that nobody looks at. */
  maxDiskBytes?: number;
  keepMs?: number;
  /** For all of one tag's pictures, and for one of them. */
  totalMs?: number;
  oneMs?: number;
}

/** What the node's fetcher sends at most (max_body_mib). */
const MAX_BYTES = 4 * 1024 * 1024;
const DAY = 86_400_000;
const MAX_TRIES = 10;
/** Pictures fetched at the same time, over everyone: fewer than the node's web proxy takes (web.max_concurrent, 4), which
 * searches and opened pages use too. */
const PARALLEL = 3;

const parseItems = (row: PhotoSetRow) => JSON.parse(row.items) as StoredPhoto[];
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class Photos {
  private readonly pending = new Map<string, Promise<PhotoSetRow | null>>();
  /** The last tag of each message being worked on: a message's tags take turns, so that they don't pick the same. */
  private readonly last = new Map<string, Promise<unknown>>();
  private readonly again = new Map<string, Promise<boolean>>();
  private readonly gone = new Map<string, number>();
  private readonly stop = new AbortController();
  private running = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly o: PhotosOptions) {
    mkdirSync(o.dir, { recursive: true });
    this.removeOrphans();
    this.trim();
  }

  /** The answer so far: starts on the tags in it. */
  follow(chatId: string, messageId: string, text: string) {
    if (!/<(photo|image)/i.test(text)) return;
    for (const tag of photoTags(text)) void this.ensure(chatId, messageId, tag);
  }

  /** The pictures of one tag of a message, once they're there; none when the message has no such tag. */
  async get(chatId: string, messageId: string, text: string, query: string): Promise<UiPhoto[]> {
    const tag = photoTags(text).find((t) => t.query === query);
    const row = tag ? await this.ensure(chatId, messageId, tag) : null;
    return row ? this.ui(row) : [];
  }

  /** The stored pictures of a chat's messages. */
  ofChat(chatId: string): Map<string, Array<{ query: string; items: UiPhoto[] }>> {
    const out = new Map<string, Array<{ query: string; items: UiPhoto[] }>>();
    for (const row of this.o.store.photoSets(chatId)) out.set(row.message_id, [...(out.get(row.message_id) ?? []), { query: row.query, items: this.ui(row) }]);
    return out;
  }

  private ui(row: PhotoSetRow): UiPhoto[] {
    return parseItems(row).map((p, n) => ({ src: `/api/photos/${row.id}/${n}`, title: p.title, page: p.page, width: p.width, height: p.height }));
  }

  private ensure(chatId: string, messageId: string, tag: PhotoTag): Promise<PhotoSetRow | null> {
    const key = `${messageId} ${tag.query}`;
    const running = this.pending.get(key);
    if (running) return running;
    const stored = this.o.store.photoSets(chatId).find((s) => s.message_id === messageId && s.query === tag.query);
    if (stored || !this.o.search) return Promise.resolve(stored ?? null);
    const job = (this.last.get(messageId) ?? Promise.resolve())
      .then(() => this.choose(chatId, messageId, tag))
      .catch((err) => {
        console.warn("photos:", (err as Error)?.message ?? err);
        return null;
      })
      .finally(() => {
        this.pending.delete(key);
        if (this.last.get(messageId) === job) this.last.delete(messageId);
      });
    this.pending.set(key, job);
    this.last.set(messageId, job);
    return job;
  }

  private async choose(chatId: string, messageId: string, tag: PhotoTag): Promise<PhotoSetRow | null> {
    const { store } = this.o;
    const tree = new Tree(store.messagesOf(chatId));
    const onPath = new Set(tree.pathTo(messageId).map((m) => m.id));
    const versions = new Set(tree.siblingsOf(messageId).map((m) => m.id));
    const sets = store.photoSets(chatId);
    // Another version of this answer asked for the same: the same pictures.
    const twin = sets.find((s) => same(s.query, tag.query) && versions.has(s.message_id) && s.message_id !== messageId && parseItems(s).length > 0);
    if (twin) return this.copyRow(twin, chatId, messageId, tag.query);
    // Asked again further on ("more of them"): others.
    const shown = new Set(sets.filter((s) => onPath.has(s.message_id)).flatMap((s) => parseItems(s).map((p) => p.url)));
    const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(this.o.totalMs ?? 12_000)]);
    let picked: Array<StoredPhoto & { body: Uint8Array }> = [];
    try {
      for (const group of rankImages(tag.query, await this.o.search!.search(tag.query, signal), shown)) {
        picked = await this.pick(group.slice(0, MAX_TRIES), tag.count, signal);
        if (picked.length) break;
      }
    } catch (err) {
      console.log(`photos: no pictures (${String((err as Error)?.message ?? err).slice(0, 160)})`);
    }
    if (this.stop.signal.aborted || store.getMessage(messageId)?.chat_id !== chatId) return null;
    const items: StoredPhoto[] = picked.map(({ body: _, ...p }) => p);
    const row = store.addPhotoSet({ chat_id: chatId, message_id: messageId, query: tag.query, items: JSON.stringify(items) });
    picked.forEach((p, n) => this.write(row.id, n, p.body));
    if (picked.length) this.trim();
    return row;
  }

  /** The first `count` pictures that work, in the order given. A few are tried at once, so a slow site holds up nothing. */
  private async pick(list: FoundImage[], count: number, signal: AbortSignal) {
    const got: Array<(StoredPhoto & { body: Uint8Array }) | undefined> = [];
    const hashes = new Set<string>();
    const enough = new AbortController();
    const s = AbortSignal.any([signal, enough.signal]);
    let next = 0;
    const worker = async () => {
      while (next < list.length && !s.aborted) {
        const i = next++;
        const p = await this.load(list[i]!.url, s);
        const hash = p && String(Bun.hash(p.body));
        if (!p || s.aborted || hashes.has(hash!)) continue;
        hashes.add(hash!);
        got[i] = { ...list[i]!, width: p.info.width, height: p.info.height, body: p.body };
        if (hashes.size >= count) enough.abort();
      }
    };
    await Promise.all(Array.from({ length: count + 2 }, worker));
    return got.filter((g) => g !== undefined);
  }

  /** A picture that can be shown, or null. */
  private async load(url: string, signal: AbortSignal): Promise<{ body: Uint8Array; info: ImageInfo } | null> {
    return this.slot(async () => {
      if (signal.aborted) return null;
      try {
        const r = await this.o.fetch(url, { signal, timeoutMs: this.o.oneMs ?? 4000, maxBytes: MAX_BYTES });
        const info = r.truncated ? null : readImage(r.body);
        return info && !unfit(info) ? { body: r.body, info } : null;
      } catch {
        return null;
      }
    });
  }

  private async slot<T>(f: () => Promise<T>): Promise<T> {
    if (this.running >= PARALLEL) await new Promise<void>((go) => this.queue.push(go));
    else this.running++;
    try {
      return await f();
    } finally {
      const go = this.queue.shift();
      if (go) go(); // the slot goes on to the next one
      else this.running--;
    }
  }

  // ---- files ----

  private file(id: string, n: number) {
    return join(this.o.dir, `${id}-${n}`);
  }

  private write(id: string, n: number, body: Uint8Array) {
    const file = this.file(id, n);
    writeFileSync(`${file}.part`, body); // half a file is never served
    renameSync(`${file}.part`, file);
  }

  /** A picture of one of this person's chats, or null. */
  async picture(id: string, n: number, userId: string): Promise<{ mime: string; body: Uint8Array } | null> {
    const row = this.o.store.photoSet(id, userId);
    const item = row && parseItems(row)[n];
    if (!item) return null;
    const file = this.file(id, n);
    if (!existsSync(file) && !(await this.fetchAgain(id, n, item.url))) return null;
    try {
      const body = readFileSync(file);
      const now = Date.now();
      if (now - statSync(file).mtimeMs > DAY) utimesSync(file, now / 1000, now / 1000);
      const info = readImage(body);
      return info && { mime: info.mime, body };
    } catch {
      return null;
    }
  }

  private fetchAgain(id: string, n: number, url: string): Promise<boolean> {
    const key = `${id}-${n}`;
    if (!this.o.search || Date.now() - (this.gone.get(key) ?? 0) < 3600_000) return Promise.resolve(false);
    let p = this.again.get(key);
    if (!p) {
      p = this.load(url, AbortSignal.any([this.stop.signal, AbortSignal.timeout(this.o.totalMs ?? 12_000)]))
        .then((got) => {
          if (got && this.o.store.photoSetIds().has(id)) {
            this.write(id, n, got.body);
            this.trim();
            return true;
          }
          if (this.gone.size > 1000) this.gone.clear();
          this.gone.set(key, Date.now());
          return false;
        })
        .finally(() => this.again.delete(key));
      this.again.set(key, p);
    }
    return p;
  }

  private copyRow(from: PhotoSetRow, chatId: string, messageId: string, query = from.query): PhotoSetRow {
    const row = this.o.store.addPhotoSet({ chat_id: chatId, message_id: messageId, query, items: from.items });
    parseItems(from).forEach((_, n) => {
      try {
        linkSync(this.file(from.id, n), this.file(row.id, n)); // the same bytes on disk, gone with the last name
      } catch {
        // not there any more: fetched again when someone looks
      }
    });
    return row;
  }

  /** The pictures along a path go with it to a branched chat; `messages`: old message id → new one. */
  copy(fromChat: string, toChat: string, messages: ReadonlyMap<string, string>) {
    for (const s of this.o.store.photoSets(fromChat)) {
      const to = messages.get(s.message_id);
      if (to) this.copyRow(s, toChat, to);
    }
  }

  /** Files whose chat or account was deleted. */
  removeOrphans() {
    const ids = this.o.store.photoSetIds();
    for (const f of readdirSync(this.o.dir)) if (!ids.has(f.split("-")[0]!) || f.endsWith(".part")) this.unlink(f);
  }

  /** Files nobody has looked at for long, then the oldest ones until the rest fits. */
  trim() {
    const files = readdirSync(this.o.dir).map((f) => {
      const s = statSync(join(this.o.dir, f), { throwIfNoEntry: false });
      return { f, at: s?.mtimeMs ?? 0, size: s?.size ?? 0 };
    }).sort((a, b) => b.at - a.at);
    let total = 0;
    for (const { f, at, size } of files) {
      total += size;
      if (total > (this.o.maxDiskBytes ?? 512 * 1024 * 1024) || Date.now() - at > (this.o.keepMs ?? 30 * DAY)) this.unlink(f);
    }
  }

  private unlink(f: string) {
    try {
      unlinkSync(join(this.o.dir, f));
    } catch {
      // already gone
    }
  }

  shutdown() {
    this.stop.abort();
  }
}
