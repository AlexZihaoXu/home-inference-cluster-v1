// /ps: what runs beside the conversation, what each writes or does, writing to a helper, and ending one. What each kind looks like is its part's
// business (`Shown`); a workflow opens as its tree, and each helper in it can be opened too. look.ts has the words here, view.ts the way it's laid out.

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Input, truncateToWidth } from "@earendil-works/pi-tui";
import type { Glide } from "./glide.ts";
import * as look from "./look.ts";
import { lines } from "./programs.ts";
import type { Runs } from "./runs.ts";
import { tokens } from "./tell.ts";
import { draw, paint, row, type Theme } from "./view.ts";

interface Keys { matches(data: string, id: string): boolean; getKeys(id: string): string[] }
/** A count on its way to `n` (glide.ts), by a name for it. */
export type Count = (name: string, n: number) => number;
/** One of them, as it is at this moment. */
export interface Shown {
  id: string;
  /** How it's called, if that isn't its id. */
  name?: string | undefined;
  /** What it shows when it's opened. All but commands have steps. */
  has: "output" | "steps" | "tree" | "details";
  began: number; over: boolean;
  /** It's done, and stays ready for messages. */
  ready?: boolean;
  /** In one line, where there is no screen. */
  line: string;
  rows(chosen: boolean, room: number, count: Count): look.Part[][];
  /** Above of what it shows, which is so many lines from its end. */
  head(up: number, room: number, count: Count): look.Block;
  /** A block instead of a text says why there is none. */
  text(): string | look.Block;
  stop(): Promise<boolean>;
  /** Tells it something more, if it can be told; or why not. */
  write?: ((text: string) => string | undefined) | undefined;
  /** When it reads that, in words. */
  reads?: string;
  /** A message waits there: ends the step that it's at, so that it reads it now. */
  interrupt?: (() => void) | undefined;
  /** Its tree, with the helpers in it. */
  tree?(): { parts: look.Part[]; one?: Shown | undefined }[];
}
export interface PsOptions {
  theme: Theme; keys: Keys;
  /** Rows of the terminal. */
  rows: () => number;
  /** The newest last. */
  list: () => Shown[];
  /** Whether there can be commands here, and helpers. */
  can: look.Can;
  redraw: () => void; done: () => void; count?: Count;
}

export function psView(o: PsOptions) {
  /** The ids of the marked one, and of the marked helper in its tree; without that it's the workflow itself. */
  let at: string | undefined, node: string | undefined;
  /** `open`: what one wrote or did is on the screen; `inside`: the tree of the marked workflow is, or was before that. */
  let open = false, inside = false, up = 0, sure = false, problem = "";
  /** A message to a helper is being written. */
  let writes: { to: string; when?: string | undefined; input: Input } | undefined;
  const count: Count = (name, n) => o.count?.(name, n) ?? n;
  const newest = () => o.list().slice().reverse().sort((a, b) => place(a) - place(b));
  const place = (x: Shown) => (x.over ? 2 : x.ready ? 1 : 0);
  const line = (width: number) => o.theme.fg("border", "─".repeat(Math.max(1, width)));
  const key = (id: string) => o.keys.getKeys(id).join("/");
  const chosen = (all: readonly Shown[]) => { let p = all.find((x) => x.id === at); if (!p) { p = all[0]; at = p?.id; inside = open = false; node = undefined; } return p; };
  const treeOf = (p: Shown) => p.tree?.() ?? [];
  const marked = (p: Shown | undefined) => (p && inside && node !== undefined ? treeOf(p).find((l) => l.one?.id === node)?.one : undefined);
  const named = (x: Shown) => x.name ?? x.id;
  const hints = (x: Shown, what: string): [string, string][] => {
    const more: [string, string][] = [...(x.write ? [["m", "write"] as [string, string]] : []), ...(x.interrupt ? [["i", "interrupt"] as [string, string]] : []), ...(x.over ? [] : [["x", x.ready ? "end" : "stop"] as [string, string]])];
    return writes ? [[key("tui.select.confirm"), "send"], [key("tui.select.cancel"), "back"]] : sure ? [["x", x.ready ? "again to end it" : "again to stop it"], ["any other key", "keep it"]] : open
      ? [["↑↓", "scroll"], ...more, [key("tui.select.cancel"), "back"]]
      : [["↑↓", "navigate"], [key("tui.select.confirm"), what], ...more, [key("tui.select.cancel"), inside ? "back" : "close"]];
  };
  /** What is free beside pi's own lines at the bottom: nothing of this may be out of sight. */
  const left = (used: number) => Math.max(3, o.rows() - 6 - used);
  const cut = (text: string, width: number) => truncateToWidth(text, Math.max(8, width), "…");
  /** So many of them around the marked one, and how many aren't there. */
  const part = <T,>(all: readonly T[], i: number, fit: number) => { const from = Math.max(0, Math.min(i - Math.floor(fit / 2), all.length - fit)); return { rows: all.slice(from, from + fit), above: from, below: Math.max(0, all.length - from - fit) }; };
  const room = (width: number) => Math.max(8, Math.min(width, 100) - 13);

  function treeRows(p: Shown, width: number, end: string[]): string[] {
    const all = treeOf(p), i = node === undefined ? -1 : all.findIndex((l) => l.one?.id === node);
    const head = [line(width), "", ...p.rows(i < 0, room(width), count).map((r) => ` ${paint(o.theme, row(r, width - 1))}`), ""];
    const { rows, above, below } = part(all, Math.max(0, i), left(head.length + end.length + 1));
    return [...head, ...rows.map((l) => ` ${paint(o.theme, row([{ text: l === all[i] ? "→ " : "  ", role: "accent" }, ...(l === all[i] ? l.parts.map((p) => (p.role === "text" ? { ...p, role: "accent" as const } : p)) : l.parts)], width - 2))}`), ...(above + below > 0 ? draw(look.moreOf(above, below), width, o.theme) : []), ...end];
  }
  return {
    render(width: number): string[] {
      const all = newest(), p = chosen(all), n = marked(p), x = n ?? p;
      const end = [...(writes ? ["", ...draw(look.writeTo(writes.to, writes.when), width, o.theme), ...writes.input.render(width - 2).map((l) => `  ${l}`)] : []), ...(problem ? ["", ...draw(look.problem(problem), width, o.theme)] : []), "", ...draw(look.keys(x ? hints(x, inside && !n ? "all it said" : x.has) : [[key("tui.select.cancel"), "close"]]), width, o.theme), "", line(width)];
      if (!p || !x) return [line(width), "", ...draw(look.nothingRuns(o.can), width, o.theme), ...end];
      if (open) {
        const text = x.text(), head = [line(width), "", ...draw(x.head(up, Math.min(72, width - 4), count), width, o.theme), ""], room = left(head.length + end.length);
        if (typeof text !== "string") return [...head, ...draw(text, width, o.theme), ...end];
        const written = lines(text, 5000, 1000), most = Math.max(0, written.length - room);
        up = Math.min(up, most);
        const shown = written.slice(Math.max(0, written.length - room - up), written.length - up);
        return [...head, ...(shown.length > 0 ? shown.map((l) => `   ${o.theme.fg("text", cut(l, width - 6))}`) : draw(look.noOutput(), width, o.theme)), ...end];
      }
      if (inside) return treeRows(p, width, end);
      const { rows, above, below } = part(all, all.indexOf(p), Math.max(1, Math.floor(left(6 + end.length) / 2)));
      const drawn = rows.flatMap((x) => x.rows(x === p, room(width), count).map((r) => ` ${paint(o.theme, r)}`));
      return [line(width), "", ...draw(look.psTitle({ ...o.can, helpers: all.some((x) => x.has === "steps" || x.has === "tree"), jobs: all.some((x) => x.id.startsWith("j")) }), width, o.theme), "", ...drawn, ...(above + below > 0 ? draw(look.moreOf(above, below), width, o.theme) : []), ...end];
    },
    invalidate() { /* nothing is kept */ },
    handleInput(data: string) {
      const p = chosen(newest()), x = marked(p) ?? p, was = sure;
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
      } else if (x && data === "x" && !x.over) {
        if (!was) sure = true;
        else void x.stop().then((ok) => { if (!ok) problem = `${named(x)} couldn't be stopped`; o.redraw(); });
      } else if (data === "m" && x?.write) write(named(x), x.reads);
      else if (data === "i" && x?.interrupt) x.interrupt();
      else if (p && (o.keys.matches(data, "tui.select.up") || data === "k")) step(-1);
      else if (p && (o.keys.matches(data, "tui.select.down") || data === "j")) step(1);
      else if (p && o.keys.matches(data, "tui.select.pageUp")) step(-10);
      else if (p && o.keys.matches(data, "tui.select.pageDown")) step(10);
      else if (p && !open && (o.keys.matches(data, "tui.select.confirm") || data === "\n")) { if (p.tree && !inside) { inside = true; node = undefined; } else { open = true; up = 0; } }
      o.redraw();
    },
  };
  function write(to: string, when: string | undefined): void {
    const input = new Input();
    input.focused = true;
    input.onSubmit = (text) => {
      if (!text.trim()) return;
      const p = chosen(newest()), one = marked(p) ?? p, why = one && named(one) === to && one.write ? one.write(text.trim()) : "over";
      // What was written stays until it's sent.
      if (why === undefined) { writes = undefined; up = 0; } else problem = look.notWritten(to, why);
    };
    writes = { to, when, input };
  }
  function step(by: number): void {
    if (open) { up = Math.max(0, up - by); return; }
    const to = (i: number, n: number) => Math.max(0, Math.min(n - 1, i + by)), list = newest(), p = chosen(list);
    // In the tree only the workflow itself and its helpers can be marked: there is nothing to open or stop in between.
    if (inside && p) { const all = [undefined, ...treeOf(p).flatMap((l) => (l.one ? [l.one.id] : []))]; node = all[to(Math.max(0, all.indexOf(node)), all.length)]; return; }
    at = list[to(list.findIndex((x) => x.id === at), list.length)]?.id;
  }
}

/** The command. */
export async function openPs(c: ExtensionCommandContext, runs: Runs, can: look.Can, glide: Glide): Promise<void> {
  const list = () => runs.all.flatMap((r) => r.list());
  if (c.mode === "tui") {
    let tick: ReturnType<typeof setInterval> | undefined;
    await c.ui.custom<void>((tui, theme, keys, done) => {
      const redraw = () => tui.requestRender();
      tick = setInterval(redraw, 1000);
      runs.redraw = redraw;
      return psView({ theme: theme as unknown as Theme, keys: keys as never, rows: () => tui.terminal.rows, list: () => list().sort((a, b) => a.began - b.began), can, redraw, done: () => done(), count: (name, n) => glide.show(`ps ${name}`, n, redraw, { say: tokens, rest: 3000 }) ?? n }) as never;
    }).finally(() => { clearInterval(tick); runs.redraw = undefined; });
    return;
  }
  const all = list().filter((x) => !x.over);
  if (all.length === 0) { c.ui.notify(look.plainText(look.nothingRuns(can)), "info"); return; }
  const labels = all.map((x) => x.line), one = all[labels.indexOf((await c.ui.select(`Stop one of the ${all.some((x) => x.has !== "output") ? "subagents and commands" : "commands in the background"}?`, labels)) ?? "")];
  if (one && !(await one.stop())) c.ui.notify(`${one.id} couldn't be stopped`, "error");
}
