// What is in the open folders of the session's folder, for as long as somebody looks, and the files in it that have a name like this.

import { ApiError, call } from "@/lib/api";
import { useEffect, useMemo, useRef, useState } from "react";
import { stream } from "./stream";
import { type Folder, type Folders, followable, followTree, type Following, toldFolders } from "./tree";

export interface Tree {
  /** By path, "" is the session's own folder. A folder that isn't here yet is still loading. */
  folders: Folders;
  trouble: string | null;
}

/** What was seen last is there at once on the way back, until pi has said how it is now. */
const SESSIONS = 5, KEPT = 400;
const kept = new Map<string, Folders>();
function keep(session: string, folders: Folders) {
  kept.delete(session);
  kept.set(session, folders);
  if (kept.size > SESSIONS) kept.delete(kept.keys().next().value!);
}
const NONE: Folders = new Map();
/** More are open than can be followed. */
const TOO_MANY: Folder = { list: [], more: false, why: "failed" };

/** `open`: the folders that are open, besides the session's own. */
export function useTree(session: string, open: ReadonlySet<string>, on: boolean): Tree {
  const [now, setNow] = useState(() => ({ session, folders: kept.get(session) ?? NONE }));
  const [trouble, setTrouble] = useState<string | null>(null);
  const following = useRef<Following | null>(null);
  const all = now.session === session ? now.folders : (kept.get(session) ?? NONE);
  // A new set with the same folders is no change. (No path has a line break.)
  const key = [...open].join("\n");
  const followed = useMemo(() => followable(key.split("\n")), [key]);
  useEffect(() => {
    if (!on) return;
    let folders = kept.get(session) ?? NONE;
    let wanted = new Set<string>();
    setTrouble(null);
    const f = followTree(session, {
      onFolders: (told) => {
        folders = toldFolders(folders, told);
        // Closed folders stay for when they're opened again, but not without end.
        if (folders.size > KEPT) folders = new Map([...folders].filter(([p]) => !p || wanted.has(p)));
        keep(session, folders);
        setNow({ session, folders });
        setTrouble(null);
      },
      onTrouble: setTrouble,
    }, { stream, call });
    following.current = {
      ...f,
      open: (list) => {
        wanted = new Set(list);
        f.open(list);
      },
    };
    return () => {
      f.stop();
      following.current = null;
    };
  }, [session, on]);
  useEffect(() => following.current?.open(followed), [followed, session, on]);
  const folders = useMemo(() => {
    const [mine, can] = [new Map<string, Folder>(), new Set(["", ...followed])];
    for (const p of ["", ...(key ? key.split("\n") : [])]) {
      const f = can.has(p) ? all.get(p) : TOO_MANY;
      if (f) mine.set(p, f);
    }
    return mine;
  }, [all, key, followed]);
  return { folders, trouble };
}

/** After so long without another letter. */
const TYPED_MS = 120;
const AGAIN_MS = 1500;
const WORDS = 200;
export interface Finding {
  /** What this is the answer to. */
  words: string;
  /** Paths in the session's folder, the best first; null: nothing is asked for, or the first answer isn't here yet. */
  hits: readonly string[] | null;
  /** There are more than these. */
  more: boolean;
  trouble: string | null;
}
const NOTHING: Finding = { words: "", hits: null, more: false, trouble: null };

/** What pi is asked for when somebody types this. */
export const asWords = (typed: string) => typed.trim().replace(/\s+/g, " ").slice(0, WORDS);

/** Files by a part of their name, or several words. The last answer stays until the next one is here, so nothing flickers. */
export function useFind(session: string, words: string, on: boolean): Finding {
  const asked = on ? asWords(words) : "";
  const [now, setNow] = useState({ session, finding: NOTHING });
  useEffect(() => {
    const set = (finding: Finding) => setNow({ session, finding });
    if (!asked) return set(NOTHING);
    const off = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const ask = () => {
      call<{ hits: string[]; more: boolean }>("POST", `/api/remote/${encodeURIComponent(session)}/find`, { words: asked }, off.signal).then(
        ({ hits, more }) => !off.signal.aborted && set({ words: asked, hits, more, trouble: null }),
        (e) => {
          if (off.signal.aborted) return;
          if (e instanceof ApiError && e.status === 429) timer = setTimeout(ask, AGAIN_MS);
          else set({ ...NOTHING, words: asked, trouble: e instanceof ApiError ? e.message : "This couldn't be searched. Check the connection." });
        },
      );
    };
    timer = setTimeout(ask, TYPED_MS);
    return () => {
      clearTimeout(timer);
      off.abort();
    };
  }, [session, asked]);
  return asked && now.session === session ? now.finding : NOTHING;
}
