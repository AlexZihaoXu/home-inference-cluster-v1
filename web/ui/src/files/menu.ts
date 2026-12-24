// What the menu of a file has in it, wherever the file shows: a chip or picture in a message, a card under a reply, a row of
// the files panel, a picture shown large. The same order and words everywhere; what doesn't apply isn't there. No React here, so it can be tested.

import type { FileInfo } from "@/lib/api";

/** What the menu is about. */
export type About =
  /** One of the chat's files. `version`: the one a card stands for, if not the current one. */
  | { kind: "file"; file: FileInfo; version?: string | null; /** The model is writing it right now. */ writing?: boolean }
  | { kind: "folder"; path: string; name: string; files: number }
  /** It came with a message, but isn't among the files (any more): deleted, or a picture from before there were files. */
  | { kind: "sent"; id: string; picture: boolean }
  /** A picture that isn't among the files: one that Python drew, a photo in an answer, or any picture shown large. `save`: where the original is. */
  | { kind: "picture"; src: string; save?: string }
  /** In the message box, not sent yet. */
  | { kind: "waiting"; failed: boolean };

export type Entry = "open" | "close" | "download" | "copy-text" | "copy-image" | "share" | "artifact" | "folder" | "rename" | "move" | "delete" | "retry" | "remove";
export interface Line { entry: Entry; label: string; disabled?: boolean }

export const LABELS: Record<Entry, string> = {
  open: "Open", close: "Close", download: "Download", "copy-text": "Copy text", "copy-image": "Copy image", share: "Share", artifact: "Save to artifacts", folder: "New folder in it", rename: "Rename", move: "Move to…", delete: "Delete",
  retry: "Try again", remove: "Remove",
};

/** An uploaded text up to this comes whole in one part (READ_MAX_BYTES and READ_MAX_LINES in web/server/src/files/lines.ts). */
const WHOLE = { size: 50 * 1024, lines: 2000 };

/**
 * In groups, with a line between them. `open`: it's shown now; null: there is nothing to open. `busy`: a reply is being
 * written, and files can't be changed. `images`: the browser can copy pictures.
 */
export function menuOf(about: About, o: { open: boolean | null; busy: boolean; incognito: boolean; images: boolean }): Line[][] {
  const line = (entry: Entry, disabled = false): Line => ({ entry, label: LABELS[entry], ...(disabled ? { disabled } : {}) });
  const show = o.open === null ? [] : [line(o.open ? "close" : "open")];
  const change = [line("rename", o.busy), line("move", o.busy)];
  const groups = (): Line[][] => {
    switch (about.kind) {
      case "waiting":
        return [[...(about.failed ? [line("retry")] : []), line("remove")]];
      case "sent":
        return [[...show, line("download"), ...(about.picture && o.images ? [line("copy-image")] : [])]];
      case "picture":
        return [[...show, ...(about.save ? [line("download")] : []), ...(o.images ? [line("copy-image")] : [])]];
      case "folder":
        return [[line("folder", o.busy), ...change], [line("delete", o.busy)]];
      case "file": {
        const { file: f, writing = false } = about;
        const u = f.upload;
        const text = u ? u.way === "text" && f.size <= WHOLE.size && f.lines <= WHOLE.lines : true;
        return [
          [...show, line("download", writing), ...(text ? [line("copy-text", writing)] : []), ...(u?.way === "picture" && o.images ? [line("copy-image")] : []), ...(!u && !o.incognito && !f.deleted ? [line("share", writing), line("artifact", writing)] : [])],
          ...(f.deleted ? [] : [change, [line("delete", o.busy)]]),
        ];
      }
    }
  };
  return groups().filter((g) => g.length);
}
