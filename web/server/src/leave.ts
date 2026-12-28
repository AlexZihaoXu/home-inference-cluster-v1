// How the server stops (SIGTERM, from `docker compose` at an update). Whoever talks to it hears that it's back in a moment, so that pi
// waits (docs/remote-sessions.md, "When HIC is away"), and what is being written gets a few seconds to come to its end. All of it has to fit well into
// `stop_grace_period` of the compose files: after that the process is killed.

import type { App } from "./app.ts";

/** In ms: until pi has heard of it, for the answers that are being written, and until the last word of the others is out. */
export const LEAVE = { word: 200, writing: 6000, last: 150 };

/** How many answers had to be cut off. */
export async function leave(app: Pick<App, "goodbye" | "writing" | "cutOff">, t = LEAVE): Promise<number> {
  app.goodbye();
  await Bun.sleep(t.word);
  for (const end = performance.now() + t.writing; app.writing > 0 && performance.now() < end; ) await Bun.sleep(25);
  const cut = app.writing;
  app.cutOff();
  if (cut > 0) await Bun.sleep(t.last);
  return cut;
}
