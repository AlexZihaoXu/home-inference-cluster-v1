// Slash commands for pi, as its package offers them. No React here, so it can be tested with bun test.

import type { Command } from "./types";

export interface Choice {
  key: string;
  /** What stands in the box when it's chosen. */
  text: string;
  /** It can be sent as it is. */
  whole: boolean;
  title: string;
  about: string;
  /** What can come after it, but doesn't have to. */
  takes?: string;
  /** How it is now. */
  now?: boolean;
}

/** The best first: what begins with it, then where a word begins with it, then where it's anywhere in it. */
function rank(q: string, ...names: string[]): number {
  if (!q) return 0;
  let best = 9;
  for (const n of names) {
    const s = n.toLowerCase();
    const at = s.indexOf(q);
    if (at < 0) continue;
    best = Math.min(best, at === 0 ? 0 : /[^\p{L}\p{N}]/u.test(s[at - 1]!) ? 1 : 2);
  }
  return best;
}
const sorted = <T>(all: readonly T[], of: (x: T) => number): T[] =>
  all.map((x, i) => ({ x, i, r: of(x) })).filter((e) => e.r < 9).sort((a, b) => a.r - b.r || a.i - b.i).map((e) => e.x);

const parse = (text: string) => /^\/(\S*)(?:(\s+)([\s\S]*))?$/.exec(text);

/** Turns remote control off, as in pi. The page does it, which asks first. */
export const OFF: Command = { name: "remote-control-off", kind: "pi", about: "Turn off remote control for this session" };
export const withOff = (commands: Command[] | null) => commands && [...commands.filter((c) => c.name !== OFF.name), OFF];

/** What to suggest for what is in the box: commands, or what can come after one. */
export function choicesFor(text: string, commands: readonly Command[] | null): Choice[] {
  const m = parse(text);
  if (!m || !commands) return [];
  const [, name = "", gap, rest = ""] = m;
  if (gap === undefined) {
    const q = name.toLowerCase();
    // "/skill:" is the same for all of them.
    return sorted(commands, (c) => rank(q, c.name, c.name.replace(/^skill:/, ""))).map((c) => {
      const whole = c.kind === "pi" && !c.needs;
      return { key: c.name, text: whole ? `/${c.name}` : `/${c.name} `, whole, title: `/${c.name}`, about: c.about, takes: c.needs ? undefined : c.takes };
    });
  }
  const c = commands.find((c) => c.name === name);
  if (!c?.options || rest.includes("\n")) return [];
  return sorted(c.options, (o) => rank(rest.trim().toLowerCase(), o.value, o.label ?? "")).map((o) => ({
    key: `${c.name} ${o.value}`, text: `/${c.name} ${o.value}`, whole: true, title: o.label ?? o.value, about: o.label && o.label !== o.value ? o.value : "", now: o.value === c.now,
  }));
}

/** Files can't go along with a command, nor with a prompt template, which may leave out where they're named. */
export const refusesFiles = (text: string, commands: readonly Command[] | null): boolean =>
  commandOf(text, commands) !== null || commands?.some((c) => c.kind === "prompt" && c.name === parse(text.trim())?.[1]) === true;

/** The command that pi does itself; null: a message, which skills and prompt templates are too. */
export function commandOf(text: string, commands: readonly Command[] | null): Command | null {
  const m = parse(text.trim());
  const c = m && commands?.find((c) => c.name === m[1]);
  // "/new files aren't seen" is a message, as in pi.
  if (c?.kind === "pi" && !c.takes && m?.[3]) return null;
  return c && (c.kind === "pi" || c.kind === "extension") ? c : null;
}
