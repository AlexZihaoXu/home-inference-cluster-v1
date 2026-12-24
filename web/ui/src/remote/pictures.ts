// The pictures that were sent from this page, to show them in the conversation: pi only says how many there are. They're in the
// page's memory, so after loading it again they are only a number.

import type { Attached, Sent } from "./session";
import type { UserItem } from "./types";

/** So many messages keep theirs. */
const MOST = 30;
const kept = new Map<string, readonly Attached[]>();
const keyOf = (item: UserItem) => `${item.id} ${item.at}`;

export const forget = (files: readonly Attached[] | undefined) => files?.forEach((f) => f.picture && URL.revokeObjectURL(f.picture));

/** A message from here is in the conversation now. */
export function arrivedWith(m: Sent, item: UserItem) {
  const pictures = m.files?.filter((f) => f.picture).map((f) => ({ ...f, file: null }));
  if (!pictures?.length || kept.has(keyOf(item))) return;
  kept.set(keyOf(item), pictures);
  const [oldest] = kept;
  if (kept.size <= MOST || !oldest) return;
  kept.delete(oldest[0]);
  forget(oldest[1]);
}
export const picturesOf = (item: UserItem): readonly Attached[] => kept.get(keyOf(item)) ?? [];
