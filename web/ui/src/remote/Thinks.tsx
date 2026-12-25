// The dot of the chat, while pi or a helper works and nothing else in its conversation moves.

import { useEffect, useState } from "react";
import type { Item } from "./types";

/** A text that got no letter for this long isn't moving. */
const QUIET_MS = 1200;
export function Thinks({ items }: { items: readonly Item[] | null }) {
  const moves = items?.slice(-20).some((i) => (i.kind === "tool" && i.state === "running") || (i.kind === "thinking" && i.open));
  const last = items?.at(-1);
  const writes = last?.kind === "text" && last.open ? `${last.id} ${last.text.length}` : null;
  // The model may pause, or write something that pi doesn't tell of.
  const [quiet, setQuiet] = useState<string | null>(null);
  useEffect(() => {
    if (writes === null) return;
    const t = setTimeout(() => setQuiet(writes), QUIET_MS);
    return () => clearTimeout(t);
  }, [writes]);
  if (moves || (writes !== null && quiet !== writes)) return null;
  return <div className="pending-dot my-2 shrink-0" aria-label="Working" />;
}
