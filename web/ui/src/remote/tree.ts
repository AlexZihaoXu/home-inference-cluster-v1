// The open folders of the session's folder, for as long as somebody looks at them: one stream for all, which begins with an id, and
// a request with it when others are open (docs/remote-sessions.md). An older package for pi can only look at one path at a time:
// then a few such looks take turns. No React here, so it can be tested.

import type { call } from "@/lib/api";
import type { Listed, Told, Why } from "./browse";
import type { stream } from "./stream";

/** `why`: there is nothing to list, and `list` is empty. */
export interface Folder { list: readonly Listed[]; more: boolean; why?: Why }
export type Folders = ReadonlyMap<string, Folder>;
/** What the stream says of a folder. `fresh`: it begins with nothing; else `list` has what is new or different, and `gone` the names that went. */
export interface ToldFolder { path: string; fresh?: boolean; list?: readonly Listed[]; gone?: readonly string[]; more?: boolean; none?: Why }

/** So many are followed, and so long may a path be, and all of them together: what the server takes. */
const MOST = 200, PATH = 2000, CHARS = 100_000;
/** So many entries of a folder are shown, whatever pi says. */
const ENTRIES = 1000;
/** One look for each folder: at so many at once, and the next one's turn. Without HTTP/2 a browser has only 6 connections, and with
 * those of the page and of an open file there has to be one left, or no message could be sent. */
const LOOKS = 2, TURN_MS = 1500;
/** A folder that nobody has seen yet doesn't wait for its turn: so many of them, and one more for each turn that nobody needed. A
 * person can only begin so many streams (one a second), and needs some for the conversation and for files. */
const QUICK = 30;
/** Without the tree: pi's package may be a newer one after so long. */
const OLD_MS = 10_000;
const AGAIN_MS = 2000;

const order = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** As pi has them (remote/pi/hic-core/src/browse.ts). */
export const inOrder = (a: Listed, b: Listed) => Number(!!b.dir) - Number(!!a.dir) || order.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export function toldFolders(was: Folders, told: readonly ToldFolder[]): Folders {
  const now = new Map(was);
  for (const { path, fresh, list = [], gone = [], more = false, none } of told) {
    if (none) {
      now.set(path, { list: [], more: false, why: none });
      continue;
    }
    const names = new Map((fresh ? [] : (now.get(path)?.list ?? [])).map((e) => [e.name, e]));
    for (const n of gone) names.delete(n);
    for (const e of list) names.set(e.name, e);
    now.set(path, { list: [...names.values()].sort(inOrder).slice(0, ENTRIES), more });
  }
  return now;
}

/** As many of the open folders as can be followed. */
export function followable(open: Iterable<string>): string[] {
  const all: string[] = [];
  let chars = 0;
  for (const p of open) if (p && p.length <= PATH && all.length < MOST && (chars += p.length) <= CHARS) all.push(p);
  return all;
}

/** The next one to look at when they take turns: one that nobody has seen, then the one that was seen longest ago. */
export const nextTurn = (open: readonly string[], now: { has(path: string): boolean }, seen: ReadonlyMap<string, number>) =>
  open.filter((p) => !now.has(p)).reduce<string | undefined>((best, p) => (best === undefined || (seen.get(p) ?? 0) < (seen.get(best) ?? 0) ? p : best), undefined);

export interface TreeHandlers {
  onFolders: (told: ToldFolder[]) => void;
  /** Why there is nothing, in words for people. */
  onTrouble: (message: string) => void;
}
/** How it asks. */
export interface Ways { stream: typeof stream; call: typeof call }
export interface Following {
  /** These are open now, besides the session's own folder. */
  open: (folders: readonly string[]) => void;
  stop: () => void;
}

export function followTree(session: string, { onFolders, onTrouble }: TreeHandlers, ways: Ways): Following {
  const at = `/api/remote/${encodeURIComponent(session)}`;
  let open: readonly string[] = [];
  let over = false;
  let end = () => {};
  /** Something changed in `open`. */
  let changed = () => {};

  function together() {
    let tree: string | null = null;
    let told = "";
    let asking = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    changed = async () => {
      if (asking) return;
      asking = true;
      clearTimeout(again);
      // One at a time, so that the last one that arrives is the last one that was sent.
      for (let now: string; tree !== null && (now = JSON.stringify({ tree, open })) !== told; ) {
        try {
          await ways.call("POST", `${at}/tree`, { tree, open });
        } catch (e) {
          // One that isn't there any more: the stream comes back with another.
          const { status = 0 } = e as { status?: number };
          if (status < 400 || status >= 500 || status === 429) {
            again = setTimeout(changed, AGAIN_MS);
            break;
          }
        }
        told = now;
      }
      asking = false;
    };
    const stop = ways.stream(`${at}/tree`, ["tree", "folders", "gone"], {
      on: (name, data) => {
        if (name === "tree") {
          tree = (data as { id: string }).id;
          // It begins with none open.
          told = JSON.stringify({ tree, open: [] });
          changed();
        } else if (name === "folders") onFolders((data as { folders: ToldFolder[] }).folders);
      },
      onBreak: () => (tree = null),
      onRefused: (status, message) => {
        if (status === 501) begin(oneByOne);
        else if (status !== 404) onTrouble(message);
      },
    });
    end = () => {
      tree = null;
      clearTimeout(again);
      stop();
    };
  }

  function oneByOne() {
    const since = Date.now();
    const looks = new Map<string, () => void>();
    const seen = new Map<string, number>();
    let count = 0;
    let quick = QUICK;
    const leave = (path: string) => {
      looks.get(path)?.();
      looks.delete(path);
    };
    const look = (path: string) => {
      looks.set(path, () => {});
      const stop = ways.stream(`${at}/file?path=${encodeURIComponent(path)}`, ["file"], {
        on: (_, data) => {
          const { folder, none } = data as Told;
          onFolders([folder ? { path, fresh: true, list: folder.list, more: folder.more } : { path, none: none?.why ?? "other" }]);
          seen.set(path, ++count);
          changed();
        },
        onBreak: () => Date.now() - since > OLD_MS && begin(together),
        onRefused: (status, message) => status !== 404 && !seen.size && onTrouble(message),
      });
      looks.set(path, stop);
    };
    /** The next one takes the place of the one that was seen longest ago. False: there's none, or no place. */
    const turn = (next = nextTurn(["", ...open], looks, seen)) => {
      const oldest = [...looks.keys()].filter((p) => seen.has(p)).sort((a, b) => seen.get(a)! - seen.get(b)!)[0];
      if (next === undefined || (looks.size >= LOOKS && oldest === undefined)) return false;
      if (looks.size >= LOOKS) leave(oldest!);
      look(next);
      return true;
    };
    changed = () => {
      const all = new Set(["", ...open]);
      for (const p of [...looks.keys(), ...seen.keys()]) {
        if (all.has(p)) continue;
        leave(p);
        seen.delete(p);
      }
      for (let next: string | undefined; quick > 0 && (next = nextTurn([...all], looks, seen)) !== undefined && (looks.size < LOOKS || !seen.has(next)) && turn(next); ) quick--;
    };
    const turns = setInterval(() => {
      // Out of sight nothing new begins (stream.ts).
      if (globalThis.document?.hidden) return;
      if (!turn()) quick = Math.min(QUICK, quick + 1);
    }, TURN_MS);
    end = () => {
      clearInterval(turns);
      for (const p of [...looks.keys()]) leave(p);
    };
    changed();
  }

  function begin(way: () => void) {
    if (over) return;
    end();
    way();
  }
  begin(together);
  return {
    open: (folders) => {
      open = folders;
      changed();
    },
    stop: () => {
      over = true;
      end();
      changed = () => {};
    },
  };
}
