// What a part gets of the base, for a pretend pi: the real mailbox, count and task_stop, without the rest of index.ts.

import type { Json } from "./pi.ts";
import "./pi.ts";
const { Mailbox } = await import("../hic-core/src/mailbox.ts"), { Runs } = await import("../hic-core/src/runs.ts");

/** `parts`: count and stop of those that the test has. */
export function baseOf(pi: Json, parts: Json) {
  const all = { registerMessageRenderer: () => {}, ...pi } as never, mail = new Mailbox(all, () => true), runs = new Runs(all, parts as never, () => {});
  return { mail, runs, begin(c: unknown, reason: string) { mail.begin(c as never, reason); runs.ctx = c as never; }, close(reason: string) { mail.close(reason); runs.ctx = undefined; } };
}
/** What /ps needs of the terminal. */
export const SCREEN = { theme: { fg: (_: string, t: string) => t, bold: (t: string) => t } as never, can: { commands: true, helpers: true }, redraw: () => {}, keys: { getKeys: (id: string) => [id.split(".").at(-1)!], matches: (d: string, id: string) => d === id.split(".").at(-1) } };
