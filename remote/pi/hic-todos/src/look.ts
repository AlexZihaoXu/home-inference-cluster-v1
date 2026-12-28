// What people see in the terminal of the to-do list.

import { dim, part, row, type Block, type Part } from "../../hic-core/src/look.ts";
import type { Todo } from "../../hic-core/src/protocol.ts";

export { problem } from "../../hic-core/src/look.ts";

/** The step that writes it: the list itself is above the input. */
export const todoCall = (): Block => [row(part("text", "to-do list", true))];
export const todoSaid = (said: string): Block => [dim(said)];
/** So many items at once. (Only signs that aren't emoji too: Windows draws those twice as wide, over what comes next.) */
const TODOS = 4;
/** Above the input: how far it is, and the items around the one it's at. All done, it's one line. */
export function todoLines(list: readonly Todo[]): Part[][] {
  const done = list.filter((t) => t.state === "done").length;
  if (list.length === 0) return [];
  if (done === list.length) return [[part("success", "✓"), part("muted", ` ${done} of ${list.length} done`)]];
  const at = ["now", "blocked", "open"].map((s) => list.findIndex((t) => t.state === s)).find((i) => i >= 0) ?? 0;
  const from = Math.max(0, Math.min(at - 1, list.length - TODOS)), shown = list.slice(from, from + TODOS), more = list.slice(from + TODOS).length;
  return [
    [part("dim", `${done} of ${list.length} done`)],
    ...shown.map((t) => (t.state === "done" ? [part("success", "✓"), part("dim", ` ${t.text}`)] : t.state === "now" ? [part("accent", "■"), part("accent", ` ${t.now ?? t.text}`, true)] : t.state === "blocked" ? [part("warning", "!", true), part("text", ` ${t.text}`), part("warning", ` ${t.why ?? ""}`)] : [part("dim", "□"), part("text", ` ${t.text}`)])),
    ...(more > 0 ? [[part("dim", `  and ${more} more`)]] : []),
  ];
}
