// /ps: the commands in the background, the helpers and the workflows, what they write and do, writing to a helper, and ending one. A workflow opens as its tree, and
// each helper in it can be opened too. look.ts has the words, treeview.ts the tree, view.ts the way it's laid out.

import { Input, truncateToWidth } from "@earendil-works/pi-tui";
import { flowOver, isFlow, type Flow } from "./flows.ts";
import { isOver, tokensOf, type Helper } from "./helpers.ts";
import * as look from "./look.ts";
import { lines, type Program } from "./programs.ts";
import type { TreeNode } from "./protocol.ts";
import { effort } from "./tell.ts";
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
  /** Tells a helper at work something more; or why not. */
  write: (id: string, text: string) => string | undefined;
  redraw: () => void; done: () => void;
  /** A count on its way to `n` (glide.ts), by a name for it. */
  count?: (name: string, n: number) => number;
}

export function psView(o: PsOptions) {
  /** `open`: what one wrote or did is on the screen; `inside`: the tree of the marked workflow is, or was before that; `node`: the marked helper in it, or the workflow itself. */
  let at: Shown | undefined, open = false, inside = false, node: string | undefined, up = 0, sure = false, problem = "";
  /** A message to a helper is being written. */
  let writes: { to: string; input: Input } | undefined;
  const newest = () => o.list().slice().reverse().sort((a, b) => Number(over(a)) - Number(over(b)));
  const line = (width: number) => o.theme.fg("border", "─".repeat(Math.max(1, width)));
  const key = (id: string) => o.keys.getKeys(id).join("/");
  const chosen = () => { const all = newest(); if (!at || !all.includes(at)) { at = all[0]; inside = open = false; node = undefined; } return at; };
  const marked = (f: Flow): TreeNode | undefined => (node === undefined ? undefined : o.tree(f).find((n) => n.id === node));
  /** Whom one could write to: the marked helper, if it's at work. */
  const reader = (p: Shown | undefined, n: TreeNode | undefined) => (n ? (works(n) && n.state !== "stopping" ? n.helper : undefined) : p && isHelper(p) && !isOver(p) && p.state !== "stopping" ? p.id : undefined);
  const hints = (running: boolean, what: string, to: boolean): [string, string][] => (writes ? [[key("tui.select.confirm"), "send"], [key("tui.select.cancel"), "back"]] : sure ? [["x", "again to stop it"], ["any other key", "keep it"]] : open
    ? [["↑↓", "scroll"], ...(to ? [["m", "write"] as [string, string]] : []), ...(running ? [["x", "stop"] as [string, string]] : []), [key("tui.select.cancel"), "back"]]
    : [["↑↓", "navigate"], [key("tui.select.confirm"), what], ...(to ? [["m", "write"] as [string, string]] : []), ...(running ? [["x", "stop"] as [string, string]] : []), [key("tui.select.cancel"), inside ? "back" : "close"]]);
  /** What is free beside pi's own lines at the bottom: nothing of this may be out of sight. */
  const left = (used: number) => Math.max(3, o.rows() - 6 - used);
  const cut = (text: string, width: number) => truncateToWidth(text, Math.max(8, width), "…");
  /** So many of them around the marked one, and how many aren't there. */
  const part = <T,>(all: readonly T[], i: number, fit: number) => { const from = Math.max(0, Math.min(i - Math.floor(fit / 2), all.length - fit)); return { rows: all.slice(from, from + fit), above: from, below: Math.max(0, all.length - from - fit) }; };

  const count = (name: string, n: number) => o.count?.(name, n) ?? n;
  const much = (h: Helper) => effort(h, undefined, isOver(h) ? undefined : count(h.id, tokensOf(h)));
  const rowOf = (x: Shown, chosen: boolean, room: number) => (isFlow(x) ? look.flowRow(x, chosen, room) : isHelper(x) ? look.helperRow(x, chosen, room, much(x)) : look.programRow(x, chosen, room));

  function treeRows(f: Flow, width: number, end: string[]): string[] {
    const all = wholeTree(o.tree(f)), i = all.findIndex((l) => l.node?.id === node);
    const head = [line(width), "", ...look.flowRow(f, i < 0, Math.max(8, Math.min(width, 100) - 13)).map((r) => ` ${paint(o.theme, row(r, width - 1))}`), ""];
    const { rows, above, below } = part(all, Math.max(0, i), left(head.length + end.length + 1));
    return [...head, ...rows.map((l) => ` ${paint(o.theme, row([{ text: l === all[i] ? "→ " : "  ", role: "accent" }, ...(l === all[i] ? l.parts.map((p) => (p.role === "text" ? { ...p, role: "accent" as const } : p)) : l.parts)], width - 2))}`), ...(above + below > 0 ? draw(look.moreOf(above, below), width, o.theme) : []), ...end];
  }
  return {
    render(width: number): string[] {
      const p = chosen(), n = p && inside && isFlow(p) ? marked(p) : undefined;
      const end = [...(writes ? ["", ...draw(look.writeTo(writes.to), width, o.theme), ...writes.input.render(width - 2).map((l) => `  ${l}`)] : []), ...(problem ? ["", ...draw(look.problem(problem), width, o.theme)] : []), "", ...draw(look.keys(p ? hints(n ? works(n) : !over(p), inside ? (n ? "steps" : "all it said") : isFlow(p) ? "tree" : isHelper(p) ? "steps" : "output", reader(p, n) !== undefined) : [[key("tui.select.cancel"), "close"]]), width, o.theme), "", line(width)];
      if (!p) return [line(width), "", ...draw(look.nothingRuns(), width, o.theme), ...end];
      if (open) {
        const room1 = Math.min(72, width - 4), text = n ? o.steps(n.helper ?? "") : o.read(p);
        const head = [line(width), "", ...draw(n ? look.oneNode(n.tokens ? { ...n, tokens: count(`${p.id} ${n.id}`, n.tokens) } : n, up, room1) : isFlow(p) ? look.oneFlow(p, up, room1) : isHelper(p) ? look.oneHelper(p, up, room1, much(p)) : look.oneProgram(p, up, room1), width, o.theme), ""], room = left(head.length + end.length);
        if (text === undefined) return [...head, ...draw(n?.state === "waiting" ? look.notBegun() : look.stepsGone(), width, o.theme), ...end];
        const all = lines(text, 5000, 1000), most = Math.max(0, all.length - room);
        up = Math.min(up, most);
        const shown = all.slice(Math.max(0, all.length - room - up), all.length - up);
        return [...head, ...(shown.length > 0 ? shown.map((l) => `   ${o.theme.fg("text", cut(l, width - 6))}`) : draw(look.noOutput(), width, o.theme)), ...end];
      }
      if (inside && isFlow(p)) return treeRows(p, width, end);
      const all = newest(), { rows, above, below } = part(all, all.indexOf(p), Math.max(1, Math.floor(left(6 + end.length) / 2)));
      const drawn = rows.flatMap((x) => rowOf(x, x === p, Math.max(8, Math.min(width, 100) - 13)).map((r) => ` ${paint(o.theme, r)}`));
      return [line(width), "", ...draw(look.psTitle(all.some((x) => isFlow(x) || isHelper(x))), width, o.theme), "", ...drawn, ...(above + below > 0 ? draw(look.moreOf(above, below), width, o.theme) : []), ...end];
    },
    invalidate() { /* nothing is kept */ },
    handleInput(data: string) {
      const p = chosen(), n = p && inside && isFlow(p) ? marked(p) : undefined, was = sure;
      sure = false;
      problem = "";
      if (writes) {
        if (o.keys.matches(data, "tui.select.cancel")) writes = undefined; else writes.input.handleInput(data);
        o.redraw();
        return;
      }
      if (was && data !== "x") { o.redraw(); return; }
      if (o.keys.matches(data, "tui.select.cancel")) {
        if (open) { open = false; up = 0; } else if (inside) { inside = false; node = undefined; } else { o.done(); return; }
      } else if (p && data === "x" && (n ? works(n) : !over(p))) {
        if (!was) sure = true;
        else void (n ? o.stopPart(p as Flow, n.id) : o.stop(p)).then((ok) => { if (!ok) problem = `${n?.helper ?? p.id} couldn't be stopped`; o.redraw(); });
      } else if (data === "m" && reader(p, n) !== undefined) write(reader(p, n)!);
      else if (p && (o.keys.matches(data, "tui.select.up") || data === "k")) step(-1);
      else if (p && (o.keys.matches(data, "tui.select.down") || data === "j")) step(1);
      else if (p && o.keys.matches(data, "tui.select.pageUp")) step(-10);
      else if (p && o.keys.matches(data, "tui.select.pageDown")) step(10);
      else if (p && !open && (o.keys.matches(data, "tui.select.confirm") || data === "\n")) { if (isFlow(p) && !inside) { inside = true; node = undefined; } else { open = true; up = 0; } }
      o.redraw();
    },
  };
  function write(to: string): void {
    const input = new Input();
    input.focused = true;
    input.onSubmit = (text) => {
      if (!text.trim()) return;
      const why = o.write(to, text.trim());
      // What was written stays until it's sent.
      if (why === undefined) { writes = undefined; up = 0; } else problem = look.notWritten(to, why);
    };
    writes = { to, input };
  }
  function step(by: number): void {
    if (open) { up = Math.max(0, up - by); return; }
    const to = (i: number, n: number) => Math.max(0, Math.min(n - 1, i + by));
    // In the tree only the workflow itself and its helpers can be marked: there is nothing to open or stop in between.
    if (inside && at && isFlow(at)) { const all = [undefined, ...wholeTree(o.tree(at)).flatMap((l) => (l.node?.kind === "helper" ? [l.node.id] : []))]; node = all[to(Math.max(0, all.indexOf(node)), all.length)]; return; }
    const all = newest();
    at = all[to(all.indexOf(at!), all.length)];
  }
}
