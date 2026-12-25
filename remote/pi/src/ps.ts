// /ps: the commands in the background, the helpers and the workflows, what they write and do, and ending one. look.ts has the words, view.ts the way it's laid out.

import { truncateToWidth } from "@earendil-works/pi-tui";
import { flowOver, isFlow, type Flow } from "./flows.ts";
import { isOver, type Helper } from "./helpers.ts";
import * as look from "./look.ts";
import { lines, type Program } from "./programs.ts";
import { draw, type Theme } from "./view.ts";

interface Keys { matches(data: string, id: string): boolean; getKeys(id: string): string[] }
export type Shown = Program | Helper | Flow;
export const isHelper = (x: Shown): x is Helper => "prompt" in x;
const over = (x: Shown) => (isFlow(x) ? flowOver(x) : isHelper(x) ? isOver(x) : x.ended !== undefined);
export interface PsOptions {
  theme: Theme; keys: Keys;
  /** Rows of the terminal. */
  rows: () => number;
  /** The newest last. */
  list: () => Shown[]; read: (p: Shown) => string; stop: (p: Shown) => Promise<boolean>;
  redraw: () => void; done: () => void;
}

export function psView(o: PsOptions) {
  let at: Shown | undefined, open = false, up = 0, sure = false, problem = "";
  const newest = () => o.list().slice().reverse().sort((a, b) => Number(over(a)) - Number(over(b)));
  const line = (width: number) => o.theme.fg("border", "─".repeat(Math.max(1, width)));
  const key = (id: string) => o.keys.getKeys(id).join("/");
  const chosen = () => { const all = newest(); if (!at || !all.includes(at)) at = all[0]; return at; };
  const hints = (running: boolean, what: string): [string, string][] => (sure ? [["x", "again to stop it"], ["any other key", "keep it"]] : open
    ? [["↑↓", "scroll"], ...(running ? [["x", "stop"] as [string, string]] : []), [key("tui.select.cancel"), "back"]]
    : [["↑↓", "navigate"], [key("tui.select.confirm"), what], ...(running ? [["x", "stop"] as [string, string]] : []), [key("tui.select.cancel"), "close"]]);
  /** What is free beside pi's own lines at the bottom: nothing of this may be out of sight. */
  const left = (used: number) => Math.max(3, o.rows() - 6 - used);
  return {
    render(width: number): string[] {
      const p = chosen(), end = [...(problem ? ["", ...draw(look.problem(problem), width, o.theme)] : []), "", ...draw(look.keys(p ? hints(!over(p), isFlow(p) || isHelper(p) ? "steps" : "output") : [[key("tui.select.cancel"), "close"]]), width, o.theme), "", line(width)];
      if (!p) return [line(width), "", ...draw(look.nothingRuns(), width, o.theme), ...end];
      if (open) {
        const head = [line(width), "", ...draw((isFlow(p) ? look.oneFlow : isHelper(p) ? look.oneHelper : look.oneProgram)(p as never, up, Math.min(72, width - 4)), width, o.theme), ""], room = left(head.length + end.length);
        const all = lines(o.read(p), 5000, 1000), most = Math.max(0, all.length - room);
        up = Math.min(up, most);
        const shown = all.slice(Math.max(0, all.length - room - up), all.length - up);
        return [...head, ...(shown.length > 0 ? shown.map((l) => `   ${o.theme.fg("text", truncateToWidth(l, Math.max(8, width - 6), "…"))}`) : draw(look.noOutput(), width, o.theme)), ...end];
      }
      const all = newest(), fit = Math.max(1, Math.floor(left(6 + end.length) / 2)), from = Math.max(0, Math.min(all.indexOf(p) - Math.floor(fit / 2), all.length - fit));
      const rows = all.slice(from, from + fit).flatMap((x) => (isFlow(x) ? look.flowRow : isHelper(x) ? look.helperRow : look.programRow)(x as never, x === p, Math.max(8, Math.min(width, 100) - 13)).map((r) => ` ${r.map((q) => o.theme.fg(q.role, q.text)).join("")}`));
      const more = all.length > fit ? draw(look.moreOf(from, all.length - from - fit), width, o.theme) : [];
      return [line(width), "", ...draw(look.psTitle(all.some((x) => isFlow(x) || isHelper(x))), width, o.theme), "", ...rows, ...more, ...end];
    },
    invalidate() { /* nothing is kept */ },
    handleInput(data: string) {
      const p = chosen(), was = sure;
      sure = false;
      problem = "";
      if (was && data !== "x") { o.redraw(); return; }
      if (o.keys.matches(data, "tui.select.cancel")) { if (open) { open = false; up = 0; } else { o.done(); return; } }
      else if (p && data === "x" && !over(p)) {
        if (!was) sure = true;
        else void o.stop(p).then((ok) => { if (!ok) problem = `${p.id} couldn't be stopped`; o.redraw(); });
      } else if (p && (o.keys.matches(data, "tui.select.up") || data === "k")) step(-1);
      else if (p && (o.keys.matches(data, "tui.select.down") || data === "j")) step(1);
      else if (p && !open && (o.keys.matches(data, "tui.select.confirm") || data === "\n")) { open = true; up = 0; }
      o.redraw();
    },
  };
  function step(by: number): void {
    if (open) { up = Math.max(0, up - by); return; }
    const all = newest();
    at = all[Math.max(0, Math.min(all.length - 1, all.indexOf(at!) + by))];
  }
}
