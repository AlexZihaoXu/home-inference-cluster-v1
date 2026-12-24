// Sharing for the file or the artifact in the panel: whether it's shared, and the window to change that.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Artifact } from "@/artifacts/types";
import { type Share, shares, type Subject } from "./data";
import { ShareWindow } from "./ShareWindow";

export interface Sharing {
  /** Others may open it (or will, once someone is on the list). */
  on: boolean;
  /** There's nothing to share yet: it's being written, or it was deleted. */
  disabled: boolean;
  open: () => void;
  window: ReactNode;
}
type State = { share: Share | null; publicLinks: boolean };

/** `ask`: null for what can't be shared. `gone`: it was deleted, and has lost its link. */
function useShared({ ask, of, name, gone, onClosed }: { ask: (() => Promise<State>) | null; of: Subject; name: string; gone: boolean; onClosed?: () => void }): Sharing | null {
  const [state, setState] = useState<State | null>(null);
  const [open, setOpen] = useState(false);
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    const r = await ask?.().catch(() => null);
    if (r && mine === turn.current) setState(r);
  }, [ask]);
  useEffect(() => {
    setState(null);
    setOpen(false);
    void load();
    return () => void turn.current++;
  }, [load, gone]);
  if (!ask) return null;
  return {
    on: !!state?.share && !gone,
    disabled: gone || !state || (of.kind === "file" && of.file === null),
    open: () => {
      void load(); // it may have been changed elsewhere
      setOpen(true);
    },
    window: (
      <ShareWindow
        open={open && !!state && (of.kind === "file" || !gone)}
        onClose={() => {
          setOpen(false);
          if (onClosed) setTimeout(onClosed, 250);
        }}
        name={name}
        of={of}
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

/** `file`: the version on screen, `old` if there's a newer one. Null for an incognito chat: its files can't be shared. */
export function useSharing({ chatId, path, name, file, old, deleted, incognito, onClosed }: { /** The window was closed, and has faded. */ onClosed?: () => void; chatId: string; path: string; name: string; file: string | null; old: boolean; deleted: boolean; incognito: boolean }): Sharing | null {
  const ask = useCallback(() => shares.ofChat(chatId).then((r) => ({ share: r.shares.find((s) => s.path === path) ?? null, publicLinks: r.publicLinks })), [chatId, path]);
  return useShared({ ask: incognito ? null : ask, of: { kind: "file", chatId, file, old }, name, gone: deleted, onClosed });
}

/** `artifact`: as it is now; null: it isn't there (any more). */
export function useArtifactSharing(id: string, artifact: Artifact | null, onClosed?: () => void): Sharing {
  const ask = useCallback(() => shares.ofArtifact(id), [id]);
  // Its name stays in the window while that closes.
  const last = useRef(artifact);
  if (artifact) last.current = artifact;
  const { title = "", version = 1 } = last.current ?? {};
  return useShared({ ask, of: { kind: "artifact", id, title, version }, name: title, gone: !artifact, onClosed })!;
}
