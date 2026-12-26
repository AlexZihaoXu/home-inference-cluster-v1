// This package as the base sees it (hic-core/src/hub.ts): the jobs in /ps, and for HIC's page.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { joinHic, versionOf, type Base, type Cron as Part } from "../../hic-core/src/hub.ts";
import type { Shown } from "../../hic-core/src/ps.ts";
import { oneLine, type Job as Listed } from "../../hic-core/src/protocol.ts";
import { hideSecrets } from "../../hic-core/src/secrets.ts";
import { Cron } from "./cron.ts";
import { CLOCK, type Clock, type Job } from "./jobs.ts";
import * as look from "./look.ts";
import { removed } from "./tell.ts";
import { words } from "./times.ts";

const VERSION = versionOf(import.meta.url), TOLD = Symbol.for("hic-cron.told"), global = globalThis as unknown as Record<symbol, boolean | undefined>;

export default (pi: ExtensionAPI): (() => boolean) => joinHic(pi, "cron", VERSION, (base) => make(pi, base));

export function make(pi: ExtensionAPI, base: Base, clock: Clock = CLOCK): Part {
  const cron: Cron = new Cron(pi, base, () => { base.ran(); tell(); }, clock), { jobs } = cron;
  const line = (s: string, most = 200) => oneLine(hideSecrets(s, base.secrets()), most), helper = (j: Job) => (cron.run?.job === j ? cron.run.helper : undefined);
  const listed = (j: Job): Listed => {
    const running = jobs.isRunning(j), now = clock.now(), id = helper(j);
    return {
      id: j.id, name: line(j.name, 60), when: words(j.when), where: j.where, state: running ? "running" : j.over ? "over" : "waiting", ...(running || j.over || j.next === undefined ? {} : { next: Math.max(0, j.next - now) }),
      runs: j.runs, ...(j.most === undefined ? {} : { most: j.most }), ...(id ? { helper: id } : {}), ...(j.last ? { last: { ago: Math.max(0, now - j.last.at), end: j.last.end, line: line(j.last.line) } } : {}),
    };
  };
  function tell(): void { if (cron.on && base.open()) base.say({ t: "jobs", list: jobs.list.map(listed) }); }
  const shown = (j: Job): Shown => {
    const now = () => ({ helper: helper(j), running: jobs.isRunning(j), at: clock.now() });
    return {
      id: j.id, has: "details", began: j.created, over: j.over === true, line: `${j.id}, ${j.name}: ${words(j.when)}`,
      rows: (chosen, room) => look.jobRow(j, now(), chosen, room), head: () => look.oneJob(j, now()), text: () => look.jobText(j), stop: () => cron.stopByUser(j),
    };
  };
  return {
    get on() { return cron.on; },
    is: (id) => typeof id === "string" && /^j\d+$/.test(id),
    begin(c, reason) {
      cron.begin(c, reason);
      if (base.parts.agents || global[TOLD] || !c.hasUI) return;
      global[TOLD] = true;
      c.ui.notify(look.needsHelpers(), "warning");
    },
    close: (reason) => cron.close(reason), wrote() { /* no run is waited for */ },
    async stopAll() { for (const j of jobs.list.slice()) await jobs.remove(j); },
    // A run is a helper, which is counted there.
    count: () => 0, list: () => jobs.list.map(shown),
    stop: (id) => { const j = cron.on ? jobs.get(id) : undefined; return j && jobs.remove(j).then(() => removed(j)); },
    page: {
      running: 0, tell, look: (to) => base.say({ t: "out", to, gone: true }), unlook() { /* nothing is looked at */ }, again: tell, close() { /* the same */ },
      async end(id) { const j = jobs.list.find((x) => x.id === id); return !j ? "unknown" : (await cron.stopByUser(j)) ? undefined : "stays"; },
    },
  };
}
