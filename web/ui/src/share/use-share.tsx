// Sharing for the file in the panel: whether it's shared, and the window to change that.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { type Share, shares } from "./data";
import { ShareWindow } from "./ShareWindow";

export interface Sharing {
  /** Others may open it (or will, once someone is on the list). */
  on: boolean;
  /** There's nothing to share yet: it's being written, or it was deleted. */
  disabled: boolean;
  open: () => void;
  window: ReactNode;
}

/** `file`: the version on screen, `old` if there's a newer one. Null for an incognito chat: its files can't be shared. */
export function useSharing({ chatId, path, name, file, old, deleted, incognito, onClosed }: { /** The window was closed, and has faded. */ onClosed?: () => void; chatId: string; path: string; name: string; file: string | null; old: boolean; deleted: boolean; incognito: boolean }): Sharing | null {
  const [state, setState] = useState<{ share: Share | null; publicLinks: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    const r = await shares.ofChat(chatId).catch(() => null);
    if (r && mine === turn.current) setState({ share: r.shares.find((s) => s.path === path) ?? null, publicLinks: r.publicLinks });
    return r !== null;
  }, [chatId, path]);
  // A deleted file has lost its link.
  useEffect(() => {
    setState(null);
    setOpen(false);
    if (!incognito) void load();
    return () => void turn.current++;
  }, [load, incognito, deleted]);
  if (incognito) return null;
  return {
    on: !!state?.share && !deleted,
    disabled: file === null || deleted || !state,
    open: () => {
      void load(); // it may have been changed elsewhere
      setOpen(true);
    },
    window: (
      <ShareWindow
        open={open && !!state}
        onClose={() => {
          setOpen(false);
          if (onClosed) setTimeout(onClosed, 250);
        }}
        chatId={chatId}
        name={name}
        file={file}
        old={old}
        share={state?.share ?? null}
        publicLinks={state?.publicLinks ?? false}
        onShare={(share) => {
          turn.current++; // an answer from before this doesn't count
          setState((s) => s && { ...s, share });
        }}
        onStale={() => void load()}
      />
    ),
  };
}
