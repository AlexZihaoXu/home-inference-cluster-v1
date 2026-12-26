// This package as the base sees it (hic/src/hub.ts).

import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { joinHic, versionOf, type Base, type Background as Part } from "../../hic/src/hub.ts";
import type { Shown } from "../../hic/src/ps.ts";
import { Background } from "./background.ts";
import * as look from "./look.ts";
import type { Program } from "./programs.ts";
import { Watch } from "./watch.ts";

const VERSION = versionOf(import.meta.url);
const GUIDE = fileURLToPath(new URL("../skills/background-commands/SKILL.md", import.meta.url)).replaceAll("\\", "/");

export default (pi: ExtensionAPI): (() => boolean) => joinHic(pi, "background", VERSION, (base) => make(pi, base));

export function make(pi: ExtensionAPI, base: Base): Part {
  const { computer, mail, runs } = base;
  const background = new Background(pi, { computer, mail, guide: GUIDE, there: () => runs.offerStop(), changed: () => { base.ran(); page.changed(); } }), { programs } = background;
  const page = new Watch({ programs, say: base.say, open: base.open, secrets: base.secrets, stop: (p) => background.stopByUser(p) });
  return {
    page,
    begin: (c, reason) => background.begin(c, reason), close: (reason) => background.close(reason), called: (id, by) => background.called(id, by), wrote: () => background.wrote(),
    stopAll: async () => { await programs.stopAll("stopped"); }, count: () => programs.running().length, list: () => programs.list().map((p) => programShown(p, background)), stop: (id) => background.stop(id),
  };
}

/** One in /ps. */
export const programShown = (p: Program, background: Pick<Background, "programs" | "stopByUser">): Shown => ({
  id: p.id, has: "output", began: p.started, over: p.ended !== undefined, line: look.newsLine("ended", p),
  rows: (chosen, room) => look.programRow(p, chosen, room), head: (up, room) => look.oneProgram(p, up, room), text: () => background.programs.read(p), stop: () => background.stopByUser(p),
});
