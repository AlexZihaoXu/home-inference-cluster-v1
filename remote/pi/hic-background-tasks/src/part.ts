// This package as the base sees it (hic-core/src/hub.ts).

import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { joinHic, versionOf, type Base, type Background as Part } from "../../hic-core/src/hub.ts";
import type { Shown } from "../../hic-core/src/ps.ts";
import { Background, type BackgroundOptions } from "./background.ts";
import * as look from "./look.ts";
import type { Program } from "./programs.ts";
import type { Monitor } from "./monitor.ts";
import { Watch } from "./watch.ts";

const VERSION = versionOf(import.meta.url);
const GUIDE = fileURLToPath(new URL("../skills/background-commands/SKILL.md", import.meta.url)).replaceAll("\\", "/");

export default (pi: ExtensionAPI): (() => boolean) => joinHic(pi, "background", VERSION, (base) => make(pi, base));

/** `test`: shorter times. */
export function make(pi: ExtensionAPI, base: Base, test: Pick<BackgroundOptions, "apart" | "silent"> = {}): Part {
  const { computer, mail, runs } = base;
  const background = new Background(pi, { ...test, computer, mail, guide: GUIDE, beside: () => (base.parts.agents?.on ? base.parts.agents.beside : undefined), there: () => runs.offerStop(), changed: () => { base.ran(); page.changed(); } }), { programs } = background;
  const page = new Watch({ programs, say: base.say, open: base.open, secrets: base.secrets, stop: (p) => background.stopByUser(p), monitors: () => onCommands(background), stopMonitor: (m) => background.stopMonitor(m) });
  return {
    page,
    begin: (c, reason) => background.begin(c, reason), close: (reason) => background.close(reason), called: (id, by) => background.called(id, by), wrote: () => background.wrote(),
    stopAll: async () => { await programs.stopAll("stopped"); }, count: () => programs.running().length, list: () => [...programs.list().map((p) => programShown(p, background)), ...onCommands(background).map((m) => monitorShown(m, background))], stop: (id) => background.stop(id),
  };
}

/** Monitors that have no command of their own: those have a row. */
const onCommands = (b: Background): Monitor[] => b.monitors.list().filter((m) => !m.own);

/** One in /ps. */
export const programShown = (p: Program, background: Pick<Background, "programs" | "stopByUser"> & Partial<Pick<Background, "monitors" | "looks">>): Shown => ({
  id: p.id, has: "output", began: p.started, over: p.ended !== undefined, line: look.newsLine("ended", p),
  rows: (chosen, room) => look.programRow(p, chosen, room, looksOf(p, background)), head: (up, room) => look.oneProgram(p, up, room), text: () => background.programs.read(p), stop: () => background.stopByUser(p),
});
const looksOf = (p: Program, b: Partial<Pick<Background, "monitors" | "looks">>): string => { const m = p.monitor && b.monitors?.of(p)[0]; return m ? look.looksOf(m, b.looks?.helper(m)) : ""; };
export const monitorShown = (m: Monitor, b: Background): Shown => ({
  id: m.id, has: "details", began: m.until! - m.minutes * 60_000, over: false, line: look.plainText(look.oneMonitor(m, b.looks.helper(m)).slice(0, 1)),
  rows: (chosen, room) => look.monitorRow(m, b.looks.helper(m), chosen, room), head: () => look.oneMonitor(m, b.looks.helper(m)), text: () => look.monitorText(m), stop: () => b.stopMonitor(m),
});
