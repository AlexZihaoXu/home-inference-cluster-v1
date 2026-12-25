// /ps: the commands in the background, the helpers and the workflows, what they write and do, and ending one. A workflow opens as its tree, and
// each helper in it can be opened too. look.ts has the words, treeview.ts the tree, view.ts the way it's laid out.

import { truncateToWidth } from "@earendil-works/pi-tui";
import { flowOver, isFlow, type Flow } from "./flows.ts";
import { isOver, type Helper } from "./helpers.ts";
import * as look from "./look.ts";
import { lines, type Program } from "./programs.ts";
import type { TreeNode } from "./protocol.ts";
import { wholeTree } from "./treeview.ts";
import { draw, paint, row, type Theme } from "./view.ts";

interface Keys { matches(data: string, id: string): boolean; getKeys(id: string): string[] }
export type Shown = Program | Helper | Flow;
export const isHelper = (x: Shown): x is Helper => "prompt" in x;
const over = (x: Shown) => (isFlow(x) ? flowOver(x) : isHelper(x) ? isOver(x) : x.ended !== undefined);
const works = (n: TreeNode) => n.state === "running" || n.state === "waiting" || n.state === "stopping";
export interface PsOptions {
  theme: Theme; keys: Keys;
  /** Rows of the terminal. */
  rows: () => number;
  /** The newest last. */
  list: () => Shown[]; read: (p: Shown) => string; stop: (p: Shown) => Promise<boolean>;
  /** Of a workflow: its tree, what one of its helpers did (undefined: that's gone), and ending only that one. */
  tree: (f: Flow) => TreeNode[]; steps: (id: string) => string | undefined; stopPart: (f: Flow, node: string) => Promise<boolean>;
  redraw: () => void; done: () => void;
}

export function psView(o: PsOptions) {
  /** `open`: what one wrote or did is on the screen; `inside`: the tree of the marked workflow is, or was before that; `node`: the marked helper in it, or the workflow itself. */
  let at: Shown | undefined, open = false, inside = false, node: string | undefined, up = 0, sure = false, problem = "";
  const newest = () => o.list().slice().reverse().sort((a, b) => Number(over(a)) - Number(over(b)));
  const line = (width: number) => o.theme.fg("border", "─".repeat(Math.max(1, width)));
  const key = (id: string) => o.keys.getKeys(id).join("/");
  const chosen = () => { const all = newest(); if (!at || !all.includes(at)) { at = all[0]; inside = open = false; node = undefined; } return at; };
  const marked = (f: Flow): TreeNode | undefined => (node === undefined ? undefined : o.tree(f).find((n) => n.id === node));
  const hints = (running: boolean, what: string): [string, string][] => (sure ? [["x", "again to stop it"], ["any other key", "keep it"]] : open
    ? [["↑↓", "scroll"], ...(running ? [["x", "stop"] as [string, string]] : []), [key("tui.select.cancel"), "back"]]
    : [["↑↓", "navigate"], [key("tui.select.confirm"), what], ...(running ? [["x", "stop"] as [string, string]] : []), [key("tui.select.cancel"), inside ? "back" : "close"]]);
  /** What is free beside pi's own lines at the bottom: nothing of this may be out of sight. */
  const left = (used: number) => Math.max(3, o.rows() - 6 - used);
  const cut = (text: string, width: number) => truncateToWidth(text, Math.max(8, width), "…");
  /** So many of them around the marked one, and how many aren't there. */
  const part = <T,>(all: readonly T[], i: number, fit: number) => { const from = Math.max(0, Math.min(i - Math.floor(fit / 2), all.length - fit)); return { rows: all.slice(from, from + fit), above: from, below: Math.max(0, all.length - from - fit) }; };

  function treeRows(f: Flow, width: number, end: string[]): string[] {
    const all = wholeTree(o.tree(f)), i = all.findIndex((l) => l.node?.id === node);
    const head = [line(width), "", ...look.flowRow(f, i < 0, Math.max(8, Math.min(width, 100) - 13)).map((r) => ` ${paint(o.theme, row(r, width - 1))}`), ""];
    const { rows, above, below } = part(all, Math.max(0, i), left(head.length + end.length + 1));
    return [...head, ...rows.map((l) => ` ${paint(o.theme, row([{ text: l === all[i] ? "→ " : "  ", role: "accent" }, ...(l === all[i] ? l.parts.map((p) => (p.role === "text" ? { ...p, role: "accent" as const } : p)) : l.parts)], width - 2))}`), ...(above + below > 0 ? draw(look.moreOf(above, below), width, o.theme) : []), ...end];
  }
  return {
    render(width: number): string[] {
      const p = chosen(), n = p && inside && isFlow(p) ? marked(p) : undefined;
      const end = [...(problem ? ["", ...draw(look.problem(problem), width, o.theme)] : []), "", ...draw(look.keys(p ? hints(n ? works(n) : !over(p), inside ? (n ? "steps" : "all it said") : isFlow(p) ? "tree" : isHelper(p) ? "steps" : "output") : [[key("tui.select.cancel"), "close"]]), width, o.theme), "", line(width)];
      if (!p) return [line(width), "", ...draw(look.nothingRuns(), width, o.theme), ...end];
      if (open) {
        const room1 = Math.min(72, width - 4), text = n ? o.steps(n.helper ?? "") : o.read(p);
        const head = [line(width), "", ...draw(n ? look.oneNode(n, up, room1) : (isFlow(p) ? look.oneFlow : isHelper(p) ? look.oneHelper : look.oneProgram)(p as never, up, room1), width, o.theme), ""], room = left(head.length + end.length);
        if (text === undefined) return [...head, ...draw(n?.state === "waiting" ? look.notBegun() : look.stepsGone(), width, o.theme), ...end];
        const all = lines(text, 5000, 1000), most = Math.max(0, all.length - room);
        up = Math.min(up, most);
        const shown = all.slice(Math.max(0, all.length - room - up), all.length - up);
        return [...head, ...(shown.length > 0 ? shown.map((l) => `   ${o.theme.fg("text", cut(l, width - 6))}`) : draw(look.noOutput(), width, o.theme)), ...end];
      }
      if (inside && isFlow(p)) return treeRows(p, width, end);
      const all = newest(), { rows, above, below } = part(all, all.indexOf(p), Math.max(1, Math.floor(left(6 + end.length) / 2)));
      const drawn = rows.flatMap((x) => (isFlow(x) ? look.flowRow : isHelper(x) ? look.helperRow : look.programRow)(x as never, x === p, Math.max(8, Math.min(width, 100) - 13)).map((r) => ` ${paint(o.theme, r)}`));
      return [line(width), "", ...draw(look.psTitle(all.some((x) => isFlow(x) || isHelper(x))), width, o.theme), "", ...drawn, ...(above + below > 0 ? draw(look.moreOf(above, below), width, o.theme) : []), ...end];
    },
    invalidate() { /* nothing is kept */ },
    handleInput(data: string) {
      const p = chosen(), n = p && inside && isFlow(p) ? marked(p) : undefined, was = sure;
      sure = false;
      problem = "";
      if (was && data !== "x") { o.redraw(); return; }
      if (o.keys.matches(data, "tui.select.cancel")) {
        if (open) { open = false; up = 0; } else if (inside) { inside = false; node = undefined; } else { o.done(); return; }
      } else if (p && data === "x" && (n ? works(n) : !over(p))) {
        if (!was) sure = true;
        else void (n ? o.stopPart(p as Flow, n.id) : o.stop(p)).then((ok) => { if (!ok) problem = `${n?.helper ?? p.id} couldn't be stopped`; o.redraw(); });
      } else if (p && (o.keys.matches(data, "tui.select.up") || data === "k")) step(-1);
      else if (p && (o.keys.matches(data, "tui.select.down") || data === "j")) step(1);
      else if (p && o.keys.matches(data, "tui.select.pageUp")) step(-10);
      else if (p && o.keys.matches(data, "tui.select.pageDown")) step(10);
      else if (p && !open && (o.keys.matches(data, "tui.select.confirm") || data === "\n")) { if (isFlow(p) && !inside) { inside = true; node = undefined; } else { open = true; up = 0; } }
      o.redraw();
    },
  };
  function step(by: number): void {
    if (open) { up = Math.max(0, up - by); return; }
    const to = (i: number, n: number) => Math.max(0, Math.min(n - 1, i + by));
    // In the tree only the workflow itself and its helpers can be marked: there is nothing to open or stop in between.
    if (inside && at && isFlow(at)) { const all = [undefined, ...wholeTree(o.tree(at)).flatMap((l) => (l.node?.kind === "helper" ? [l.node.id] : []))]; node = all[to(Math.max(0, all.indexOf(node)), all.length)]; return; }
    const all = newest();
    at = all[to(all.indexOf(at!), all.length)];
  }
}
