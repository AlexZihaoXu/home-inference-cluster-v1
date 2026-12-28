// This package as the base sees it (hic-core/src/hub.ts): the helpers and the workflows, which the base takes for one.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { joinHic, versionOf, type Agents, type Base } from "../../hic-core/src/hub.ts";
import type { Count, Shown } from "../../hic-core/src/ps.ts";
import { linesView, type Theme } from "../../hic-core/src/view.ts";
import { AgentTool } from "./agent.ts";
import { Beside } from "./beside.ts";
import { flowOver, treeOf, type Flow } from "./flows.ts";
import { Follow } from "./follow.ts";
import { isOver, tokensOf, type Helper } from "./helpers.ts";
import * as look from "./look.ts";
import type { TreeNode } from "../../hic-core/src/protocol.ts";
import { shortTree, wholeTree } from "./treeview.ts";
import { WorkflowTool } from "./workflow.ts";

const VERSION = versionOf(import.meta.url);

export default (pi: ExtensionAPI): (() => boolean) => joinHic(pi, "agents", VERSION, (base) => make(pi, base));

/** Without the full screen, a line that changes above what is on the screen makes pi write everything again and clear the terminal's scrollback:
 * the tree of a workflow is above the editor then. */
const regularIn = (pi: ExtensionAPI) => (): boolean => { const said = /--tui-mode[ =](\w+)/.exec(process.argv.join(" "))?.[1]; try { return (said ?? (pi as unknown as { getSettings(): { tuiMode?: string } }).getSettings().tuiMode) === "regular"; } catch { return false; } };

export function make(pi: ExtensionAPI, base: Base): Agents {
  const { computer, agentDir, mail, runs, secrets } = base, post = mail.post.bind(mail), regular = regularIn(pi), status = new FlowStatus(regular);
  const agents = new AgentTool(pi, { computer, agentDir, ours: base.ours, post, there: () => runs.offerStop(), changed: (h, state) => { if (state) base.ran(); page.changed(h, state); if (h.workflow) workflows.helperChanged(h, state); }, ask: base.prompt }), { helpers } = agents;
  const workflows = new WorkflowTool(pi, { computer, agents, post, changed: (f, state) => { if (state) base.ran(); status.show(f); page.changed(f, state); }, secrets, above: regular });
  const page = new Follow({ helpers, say: base.say, open: base.open, secrets, itemOf: base.itemOf, stop: (h) => agents.stopByUser(h), write: (h, text, interrupt) => agents.tellByUser(h, text, "hic", interrupt), asks: () => agents.letters.waits("main"), flows: () => workflows.list(), stopFlow: (f) => workflows.stopByUser(f), kept: (id) => workflows.steps(id) });
  const beside = new Beside(pi, { agents, prompt: base.prompt });
  /** Those of a workflow are in its tree, and it has a line of its own. */
  const own = (all: Helper[]) => all.filter((h) => !h.workflow);
  return {
    page,
    get on() { return agents.on; },
    get busy() { return helpers.running().length > 0 || workflows.running !== undefined; },
    begin(c, reason) {
      status.ctx = c;
      beside.begin(c);
      try { agents.begin(c, reason); } catch { /* pi works without helpers */ }
      try { workflows.begin(c, reason); } catch { /* and without workflows */ }
    },
    async close(reason) {
      status.close();
      try { await beside.close(); } catch { /* it ends with the others */ }
      try { await workflows.close(reason); } catch { /* its thread ends with the process */ }
      try { await agents.close(reason); } catch { /* they end with the process */ }
      status.ctx = undefined;
    },
    began: () => agents.letters.began(), turned: (e) => agents.letters.turned(e.toolResults ?? []), settles: (e) => agents.letters.settles(e), settled: (how) => agents.letters.settled(how),
    get knows() { return agents.knows; },
    beside,
    prompted: (options) => agents.prompted(options), wrote: () => agents.wrote(), more() { helpers.next(); workflows.more(); },
    async stopAll() { await workflows.stopAll(); await helpers.stopAll("closed"); },
    count: () => own(helpers.running()).length, stop: (id) => workflows.stopById(id) ?? agents.stopById(id),
    list: () => [...own(helpers.list()).map((h) => helperShown(h, agents)), ...workflows.list().map((f) => flowShown(f, agents, workflows))],
  };
}

// ---- in /ps ----

/** Writing to one, for the user, and what waits there. */
function writer(agents: AgentTool, h: Helper | undefined): Pick<Shown, "write" | "reads" | "interrupt"> {
  if (!h || !agents.helpers.hears(h)) return {};
  return { write: (text) => agents.tellByUser(h, text, "pi"), reads: look.helperReads(h), ...(h.state === "running" && agents.helpers.unread(h).length > 0 ? { interrupt: () => { agents.tellByUser(h, undefined, "pi", true); } } : {}) };
}
export function helperShown(h: Helper, agents: AgentTool): Shown {
  const over = isOver(h) && !h.ready, much = (count: Count) => look.much(h, over ? undefined : count(h.id, tokensOf(h)));
  return {
    id: h.id, has: "steps", began: h.asked, over, ...(h.ready ? { ready: true } : {}), line: look.helperSaid(h), rows: (chosen, room, count) => look.helperRow(h, chosen, room, much(count)), head: (up, room, count) => look.oneHelper(h, up, room, much(count)),
    text: () => look.stepsText(agents.helpers.items(h)), stop: () => agents.stopByUser(h), ...writer(agents, h),
  };
}
export function flowShown(f: Flow, agents: AgentTool, workflows: WorkflowTool): Shown {
  return {
    id: f.id, has: "tree", began: f.started, over: flowOver(f), line: `${f.id}, ${f.title}: ${look.flowNow(f)}`, rows: (chosen, room) => look.flowRow(f, chosen, room), head: (up, room) => look.oneFlow(f, up, room), text: () => look.flowText(f), stop: () => workflows.stopByUser(f),
    tree: () => wholeTree(treeOf(f, undefined, 5000, 10_000_000).tree).map(({ parts, node }) => (node?.kind === "helper" ? { parts, one: nodeShown(node, f, agents, workflows) } : { parts })),
  };
}
/** A helper of a workflow, by its node: also one that this pi only knows from the tree. */
function nodeShown(n: TreeNode, f: Flow, agents: AgentTool, workflows: WorkflowTool): Shown {
  const works = n.state === "running" || n.state === "waiting", id = n.helper;
  return {
    id: n.id, name: id ?? f.id, has: "steps", began: f.started, over: !works && n.state !== "stopping", line: n.title, rows: () => [], head: (up, room, count) => look.oneNode(n.tokens ? { ...n, tokens: count(`${f.id} ${n.id}`, n.tokens) } : n, up, room),
    text: () => { const h = agents.helpers.list().find((x) => x.id === id), items = h ? agents.helpers.items(h) : workflows.steps(id)?.items; return items ? look.stepsText(items) : n.state === "waiting" ? look.notBegun() : look.stepsGone(); },
    stop: () => workflows.stopPart(f, n.id), ...(works ? writer(agents, agents.helpers.list().find((x) => x.id === id)) : {}),
  };
}

// ---- how far a workflow is, while one runs ----

class FlowStatus {
  ctx: ExtensionContext | undefined;
  private tick: ReturnType<typeof setInterval> | undefined;
  private said = "";
  private widget: (() => void) | undefined;
  private readonly regular: () => boolean;
  constructor(regular: () => boolean) { this.regular = regular; }

  close(): void { clearInterval(this.tick); }
  show(f: Flow): void {
    if (!this.tick && !flowOver(f)) { this.tick = setInterval(() => this.draw(f), 1000); this.tick.unref?.(); }
    if (flowOver(f) || (this.said === "" && !this.widget)) this.draw(f);
  }
  private draw(f: Flow): void { try { this.drawn(f); } catch { /* only the terminal */ } }
  private drawn(f: Flow): void {
    const { ctx } = this;
    if (flowOver(f)) { clearInterval(this.tick); this.tick = undefined; }
    if (ctx && (this.widget || (!flowOver(f) && this.regular()))) {
      if (flowOver(f)) { this.widget = undefined; ctx.ui.setWidget("hic-workflow", undefined); return; }
      if (this.widget) { this.widget(); return; }
      this.widget = () => {};
      ctx.ui.setWidget("hic-workflow", ((tui: { requestRender(): void }, theme: unknown) => { this.widget = () => tui.requestRender(); return linesView(() => [look.flowHead(f), ...shortTree(treeOf(f).tree).map((l) => l.parts)], theme as Theme, 1); }) as never);
      return;
    }
    const parts = flowOver(f) ? [] : look.flowStatus(f), now = parts.map((p) => p.text).join("");
    if (now === this.said || !ctx) return;
    this.said = now;
    const theme = ctx.ui.theme as unknown as Theme;
    ctx.ui.setStatus("hic-workflow", now ? parts.map((p) => theme.fg(p.role, p.text)).join("") : undefined);
  }
}
