// "Save to artifacts" on a file of a chat. The same file again is the next version of the same artifact; only when that was changed
// elsewhere since is there something to ask.

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useApp } from "@/state";
import { useEffect, useRef, useState } from "react";
import { artifacts } from "./calls";
import { sourceAfter } from "./model";
import type { Artifact } from "./types";

export function SaveToArtifacts({ chatId, version, onClose }: { chatId: string; version: string; onClose: () => void }) {
  const { notify } = useApp();
  const [newer, setNewer] = useState<Artifact | null>(null);
  const save = async (how?: { over?: number; anew?: boolean }) => {
    try {
      const r = await artifacts.save(chatId, version, how);
      if (r.newer) return setNewer(r.newer);
      const { title, version: n } = r.artifact;
      notify(r.same ? `Already in your artifacts: ${title}` : r.created ? `Saved to your artifacts: ${title}` : `Saved as version ${n} of ${title}`);
    } catch (err) {
      notify((err as Error).message);
    }
    onClose();
  };
  const began = useRef(false);
  useEffect(() => {
    if (began.current) return;
    began.current = true;
    void save();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!newer) return null;
  return (
    // (It stays open until the answer is there.)
    <AlertDialog open onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent className="rounded-2xl sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>It was changed elsewhere</AlertDialogTitle>
          <AlertDialogDescription>
            <strong className="font-semibold text-foreground">{newer.title}</strong> has a version {newer.version} that this file doesn&apos;t know, {sourceAfter(newer.latest.source)}. If this
            file becomes version {newer.version + 1}, that one stays among the older versions.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction variant="outline" className="rounded-full" onClick={(e) => { e.preventDefault(); void save({ anew: true }); }}>As a new artifact</AlertDialogAction>
          <AlertDialogAction className="rounded-full" onClick={(e) => { e.preventDefault(); void save({ over: newer.version }); }}>As version {newer.version + 1}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
