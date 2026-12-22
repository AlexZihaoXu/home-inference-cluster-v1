// Dropping files anywhere in the chat area adds them to the message, not only on the message box itself.

import { useEffect, useRef, useState, type RefObject } from "react";

const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

/** What is being dragged, as far as the browser tells before the drop. */
export type Dragged = "images" | "other";

/** Files only (not text, links or parts of the page). A file without a type may be a photo (HEIC): give it a chance. */
export function draggedFiles(dt: Pick<DataTransfer, "types" | "items"> | null): Dragged | null {
  if (!dt || !Array.from(dt.types).includes("Files")) return null;
  const files = Array.from(dt.items ?? []).filter((i) => i.kind === "file");
  return files.length === 0 || files.some((i) => i.type === "" || i.type.startsWith("image/")) ? "images" : "other";
}

/**
 * Watches the whole window. Over `within`'s <main> the files can be dropped; elsewhere (the sidebar, an open
 * dialog) they are refused, so a miss doesn't make the browser leave the app to show the file.
 */
export function useFileDrop(within: RefObject<HTMLElement | null>, onFiles: (files: File[]) => void): Dragged | null {
  const [over, setOver] = useState<Dragged | null>(null);
  const handler = useRef(onFiles);
  handler.current = onFiles;
  useEffect(() => {
    let hide = 0;
    const target = (e: DragEvent): Dragged | null => {
      const what = draggedFiles(e.dataTransfer);
      const main = within.current?.closest("main");
      return what && main?.contains(e.target as Node) && !document.querySelector(OPEN_DIALOG) ? what : null;
    };
    const onOver = (e: DragEvent) => {
      if (!draggedFiles(e.dataTransfer)) return;
      e.preventDefault();
      const what = target(e);
      e.dataTransfer!.dropEffect = what ? "copy" : "none";
      setOver(what);
      // dragover repeats while files are held over the window; without it the drag has ended or left.
      window.clearTimeout(hide);
      hide = window.setTimeout(() => setOver(null), 600);
    };
    const onLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setOver(null);
    };
    const onDrop = (e: DragEvent) => {
      if (!draggedFiles(e.dataTransfer)) return;
      e.preventDefault();
      window.clearTimeout(hide);
      setOver(null);
      if (target(e)) handler.current(Array.from(e.dataTransfer!.files));
    };
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.clearTimeout(hide);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [within]);
  return over;
}
