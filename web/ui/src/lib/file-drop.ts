// Files for a message: dropped anywhere in the chat area, not only on the message box itself, or pasted.

import { useEffect, useRef, useState, type RefObject } from "react";

const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

/** Files only, not text, links or parts of the page. */
export const draggedFiles = (dt: Pick<DataTransfer, "types"> | null): boolean => !!dt && Array.from(dt.types).includes("Files");

/** A pasted text from this length on is a file: it would only be in the way in the message box. */
const LONG_PASTE = 10_000;
/** The files in what is pasted; [] if it's a text for the box. `long`: a very long text may become a file. */
export function pastedFiles(from: DataTransfer, long: boolean): File[] {
  const files = Array.from(from.files);
  if (files.length || !long) return files;
  const text = from.getData("text/plain");
  return text.length >= LONG_PASTE ? [new File([text], "Pasted text.txt", { type: "text/plain" })] : [];
}

/**
 * Watches the whole window. Over `within`'s <main> the files can be dropped; elsewhere (the sidebar, an open
 * dialog) they are refused, so a miss doesn't make the browser leave the app to show the file.
 */
export function useFileDrop(within: RefObject<HTMLElement | null>, onFiles: (files: File[]) => void): boolean {
  const [over, setOver] = useState(false);
  const handler = useRef(onFiles);
  handler.current = onFiles;
  useEffect(() => {
    let hide = 0;
    const target = (e: DragEvent): boolean => {
      const what = draggedFiles(e.dataTransfer);
      const main = within.current?.closest("main");
      return what && !!main?.contains(e.target as Node) && !document.querySelector(OPEN_DIALOG);
    };
    const onOver = (e: DragEvent) => {
      if (!draggedFiles(e.dataTransfer)) return;
      e.preventDefault();
      const what = target(e);
      e.dataTransfer!.dropEffect = what ? "copy" : "none";
      setOver(what);
      // dragover repeats while files are held over the window; without it the drag has ended or left.
      window.clearTimeout(hide);
      hide = window.setTimeout(() => setOver(false), 600);
    };
    const onLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setOver(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!draggedFiles(e.dataTransfer)) return;
      e.preventDefault();
      window.clearTimeout(hide);
      setOver(false);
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
