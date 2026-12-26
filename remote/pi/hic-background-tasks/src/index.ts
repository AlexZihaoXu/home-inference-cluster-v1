// What pi loads. All else of this package needs the package `hic-core` beside it, in the same version: without it there are no tools, and one line says so.
// (Read at once, so that nothing of it is from another version when pi begins a new session after an update.)

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const NAME = "hic-background-tasks", TOLD = Symbol.for(`${NAME}.told`), global = globalThis as unknown as Record<symbol, boolean | undefined>;
const rest = import("./part.ts").then((m) => m.default, () => undefined);

export default async function (pi: ExtensionAPI): Promise<void> {
  let found = (): boolean => false;
  try { found = (await rest)?.(pi) ?? found; } catch { /* said below */ }
  pi.on("session_start", (_e, c) => {
    if (found() || global[TOLD] || !c.hasUI) return;
    global[TOLD] = true;
    c.ui.notify(`${NAME} is off: it needs the package hic-core in the same version. Try /reload, or run HIC's setup command again`, "warning");
  });
}
