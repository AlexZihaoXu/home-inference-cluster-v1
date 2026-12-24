// What is in the open folders of the session's folder. PROTOTYPE: it opens one stream for each folder; one stream for all of them
// takes its place (branch finder-data), with these same types.

import { useEffect, useRef, useState } from "react";
import type { Listed, Told } from "./browse";
import { stream } from "./stream";

export interface Tree {
  /** By path, "" is the session's own folder. A folder that isn't here yet is still loading. */
  folders: ReadonlyMap<string, { list: readonly Listed[]; more: boolean }>;
  trouble: string | null;
}
/** Asks once for each open folder, which is enough for pictures: a page may only have a few streams at a time. */
const seen = new Map<string, { list: readonly Listed[]; more: boolean }>();
export function useTree(session: string, open: ReadonlySet<string>, on: boolean): Tree {
  const [, draw] = useState(0);
  const asked = useRef(new Set<string>());
  const [trouble, setTrouble] = useState<string | null>(null);
  const all = ["", ...open];
  useEffect(() => {
    if (!on) return;
    for (const path of all) {
      const key = `${session}\n${path}`;
      if (seen.has(key) || asked.current.has(key)) continue;
      if (asked.current.size >= 3) return;
      asked.current.add(key);
      const stop = stream(`/api/remote/${encodeURIComponent(session)}/file?path=${encodeURIComponent(path)}`, ["file", "gone"], {
        on: (name, data) => {
          if (name === "gone") return;
          const m = data as Told;
          seen.set(key, { list: m.folder?.list ?? [], more: !!m.folder?.more });
          asked.current.delete(key);
          stop();
          draw((n) => n + 1);
        },
        onRefused: (_, message) => setTrouble(message),
      });
    }
  });
  return { folders: new Map(all.flatMap((p) => { const f = seen.get(`${session}\n${p}`); return f ? [[p, f] as const] : []; })), trouble };
}
