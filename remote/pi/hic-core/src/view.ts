// look.ts in pi's colors: the only file that draws. Everything is laid out again for each width, and colored again when the
// theme changes.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { textOf } from "./items.ts";
import { problem, toolResult, toolStep, type Block, type Dialog, type Part } from "./look.ts";
import { oneLine } from "./protocol.ts";

export interface Theme { fg(color: string, text: string): string; bold(text: string): string }
interface Component { render(width: number): string[]; invalidate(): void; handleInput?(data: string): void }
interface Keys { matches(data: string, id: string): boolean; getKeys(id: string): string[] }

/** The most columns of text: longer lines aren't read well. */
const MOST = 72;
/** Marks are in the first column, and the text two further, always. */
const MARK = 2;
/** As much room a table's second column needs, or it goes under the first. */
const VALUE = 20;

/** pi's themes have no orange. This one of the 256 colors is in every terminal, and can be read on dark and on light. */
const ORANGE = "\x1b[38;5;208m", PLAIN = "\x1b[39m";
export const paint = (theme: Theme, parts: readonly Part[]) => parts.map((p) => { const text = p.bold ? theme.bold(p.text) : p.text; return p.role === "orange" ? `${ORANGE}${text}${PLAIN}` : theme.fg(p.role, text); }).join("");

/** `pad` is the free column on the left that everything in pi has; without `marks` there's no room for them. */
export function draw(block: Block, width: number, theme: Theme, pad = 1, marks = true): string[] {
  const edge = pad + (marks ? MARK : 0), room = Math.max(8, Math.min(MOST, width - edge - pad)), out: string[] = [];
  const put = (left: string, text: string, by: number) => {
    wrapTextWithAnsi(text, Math.max(8, room - by)).forEach((l, i) => out.push((i === 0 ? left : " ".repeat(edge + by)) + l));
  };
  // A table, if the second column has room and doesn't break a name in the middle.
  const named = block.filter((r) => r?.name !== undefined), names = Math.max(0, ...named.map((r) => visibleWidth(r!.name!)));
  const word = Math.max(VALUE, ...named.flatMap((r) => r!.parts.flatMap((p) => p.text.split(" ").map(visibleWidth))));
  const table = names + 2 + word <= room;
  for (const r of block) {
    if (!r) { out.push(""); continue; }
    const left = " ".repeat(pad) + (marks ? (r.mark ? `${paint(theme, [r.mark])} ` : "  ") : "");
    if (r.name === undefined) put(left, paint(theme, r.parts), 0);
    else if (table) put(`${left}${theme.fg("muted", r.name)}${" ".repeat(names + 2 - visibleWidth(r.name))}`, paint(theme, r.parts), names + 2);
    else { if (r.name) put(left, theme.fg("muted", r.name), 0); put(`${left}  `, paint(theme, r.parts), 2); }
  }
  return out;
}

/** A block that stays as it is until something else is shown. */
export function blockView(block: Block, theme: Theme, pad = 1, marks = true): Component {
  let lines: string[] | undefined, at = 0;
  return {
    render(width) { if (!lines || at !== width) { at = width; lines = draw(block, width, theme, pad, marks); } return lines; },
    invalidate() { lines = undefined; },
  };
}

/** In one row. (Cut before it's colored: pi's cut ends all colors, also that of the ground behind it.) */
export function row(parts: readonly Part[], width: number): Part[] {
  const out: Part[] = [];
  let left = width;
  for (const [i, p] of parts.entries()) {
    const w = visibleWidth(p.text), rest = parts.slice(i + 1).some((x) => x.text);
    if (w < left || (w === left && !rest)) { out.push(p); left -= w; continue; }
    out.push({ ...p, text: `${truncateToWidth(p.text, Math.max(0, left - 1), "").replace(/\x1b\[0?m/g, "")}…` });
    break;
  }
  return out;
}

/** Lines that are different each time, one row each however narrow it is. */
export function linesView(make: () => readonly Part[][], theme: Theme, pad = 0): Component {
  let last: string[] = [];
  return {
    render(width) {
      const now = make().map((l) => (l.length > 0 ? " ".repeat(pad) + paint(theme, row(l, Math.max(8, width - 2 * pad))) : ""));
      // The same lines are the same list, so that pi doesn't draw what is around them again.
      return now.length === last.length && now.every((l, i) => l === last[i]) ? last : (last = now);
    },
    invalidate() { last = []; },
  };
}

/** The same, as they are the first time. */
export function stillView(make: () => readonly Part[][], theme: Theme, pad = 0): Component { let made: readonly Part[][] | undefined; return linesView(() => (made ??= make()), theme, pad); }

/** How a tool's steps are drawn while pi doesn't have the tool yet. (A pi that is too old for it shows them plainly until then.) */
export function drawnBefore(pi: ExtensionAPI, name: string, drawn: object): void {
  (pi as { registerToolRenderer?: (f: (tool: string, next: () => unknown) => unknown) => void }).registerToolRenderer?.((tool, next) => next() ?? (tool === name ? drawn : undefined));
}

/** The steps of tools whose words are for the model: the name with a word or two, and of the result two lines while it's folded. */
export function drawSteps(pi: ExtensionAPI, names: readonly string[], said: (name: string, a: Record<string, unknown>) => string): void {
  type Result = { content?: unknown };
  (pi as { registerToolRenderer?: (f: (tool: string, next: () => unknown) => unknown) => void }).registerToolRenderer?.((tool, next) => (names.includes(tool) ? {
    renderCall: (a: Record<string, unknown> | undefined, theme: Theme) => blockView(toolStep(tool, said(tool, a ?? {})), theme, 0, false),
    renderResult: (r: Result, o: { expanded: boolean }, theme: Theme, c: { isError?: boolean }) => { const text = textOf(r.content); return blockView([null, ...(c?.isError ? problem(oneLine(text, 300)) : toolResult(text, o.expanded))], theme, 0); },
  } : next()));
}

/** A dialog as pi's own ones: a line above and below, the choices with an arrow, and at the end the keys. */
export function dialogView<T extends string>(d: Dialog<T>, theme: Theme, keys: Keys, redraw: () => void, done: (v: T | undefined) => void): Component {
  let at = 0;
  const key = (id: string) => keys.getKeys(id).join("/");
  const move = (by: number) => { at = Math.max(0, Math.min(d.choices.length - 1, at + by)); redraw(); };
  return {
    render(width) {
      const line = theme.fg("border", "─".repeat(Math.max(1, width)));
      const choices: Block = d.choices.map((c, i) => (i === at ? { mark: { text: "→", role: "accent" }, parts: [{ text: c.label, role: "accent" }] } : { parts: [{ text: c.label, role: "text" }] }));
      const hint = (k: string, what: string): Part[] => [{ text: k, role: "dim" }, { text: ` ${what}`, role: "muted" }];
      const hints: Block = [{ parts: [...hint("↑↓", "navigate"), { text: "  ", role: "dim" }, ...hint(key("tui.select.confirm"), "select"), { text: "  ", role: "dim" }, ...hint(key("tui.select.cancel"), "cancel")] }];
      return [line, "", ...draw(d.body, width, theme), "", ...draw(choices, width, theme), "", ...draw(hints, width, theme), "", line];
    },
    invalidate() { /* nothing is kept */ },
    handleInput(data) {
      if (keys.matches(data, "tui.select.up") || data === "k") move(-1);
      else if (keys.matches(data, "tui.select.down") || data === "j") move(1);
      else if (keys.matches(data, "tui.select.confirm") || data === "\n") done(d.choices[at]?.value);
      else if (keys.matches(data, "tui.select.cancel")) done(undefined);
    },
  };
}
