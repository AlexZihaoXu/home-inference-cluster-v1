// What was typed in the message box when the session ended, for the same person to go on with after signing in again
// (lib/session.ts reloads the page for anyone else). Only in memory, except on the way to the page with Google's button and
// back: that is another document, so the draft waits in this tab's storage. It goes when it's read, and when someone else
// signs in (lib/personal.ts).

import type { PendingFile } from "@/components/Composer";

interface Draft {
  text: string;
  images: PendingFile[];
}
let kept: Draft | null = null;

/** Files that are still being uploaded can't be finished later. */
export const keepDraft = (d: Draft) => {
  kept = { text: d.text, images: d.images.filter((i) => i.id !== null) };
};
const KEY = "draft";
export function packDraft() {
  if (!kept?.text && !kept?.images.length) return;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ text: kept.text, images: kept.images.map((i) => i.id), files: Object.fromEntries(kept.images.filter((i) => i.file).map((i) => [i.id!, i.file!])) }));
  } catch {
    // storage is blocked: it's lost
  }
}
function unpack(): Draft | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    const d = JSON.parse(raw ?? "null") as { text: string; images: string[]; files?: Record<string, PendingFile["file"]> } | null;
    return d && { text: String(d.text), images: d.images.map((id) => (d.files?.[id] ? { key: id, id, preview: "", file: d.files[id] } : { key: id, id, preview: `/api/attachments/${id}` })) };
  } catch {
    return null;
  }
}
export const keptDraft = () => (kept ??= unpack());
export const dropDraft = () => {
  kept = null;
};
