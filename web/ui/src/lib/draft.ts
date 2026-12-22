// What was typed in the message box when the session ended, for the same person to go on with after signing in again
// (lib/session.ts reloads the page for anyone else). Only in memory.

import type { PendingImage } from "@/components/Composer";

interface Draft {
  text: string;
  images: PendingImage[];
}
let kept: Draft | null = null;

/** Images that are still being uploaded can't be finished later. */
export const keepDraft = (d: Draft) => {
  kept = { text: d.text, images: d.images.filter((i) => i.id !== null) };
};
export const keptDraft = () => kept;
export const dropDraft = () => {
  kept = null;
};
