// What the model reads about commands in the background: the tools' descriptions, their results, and the messages that come later.
// For small models too: what happened comes first, then what to do, in short sentences that leave nothing to guess.

import type { Monitor, Told } from "./monitor.ts";
import type { Program } from "./programs.ts";

/** "41 s", "3 min", "2 h 5 min" */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
/** "2.5 minutes" */
const minutes = (ms: number) => { const m = Math.round(ms / 6000) / 10; return ms < 60_000 ? `${Math.round(ms / 1000)} seconds` : `${m} ${m === 1 ? "minute" : "minutes"}`; };

// ---- the tools ----

export const bashText = (afterMs: number) => ` A command that is still running after ${minutes(afterMs)} goes on in the background, and you are told.`;
export const MORE = {
  run_in_background: {
    type: "boolean",
    description: "Set to true for a command that keeps running (dev server, watcher) or takes minutes (big build, long tests). Returns at once with an id and a log file, and you get a message when it ends. Use this instead of &, nohup or sleep.",
  },
  notify_on: {
    type: "string",
    description: 'Only with run_in_background: a text in the output to wait for, for example "ready" or "Local:". You get a message when it appears. Several: "ready|error".',
  },
} as const;
export const STOP = {
  name: "task_stop", label: "task_stop",
  description: "Stop a command that runs in the background, with everything it started. Also ends a monitor.",
  promptSnippet: "Stop a background command or a monitor",
  parameters: { type: "object", properties: { id: { type: "string", description: 'The id of the background command or the monitor, for example "bg-1"' } }, required: ["id"] },
} as const;

export const MONITOR = {
  name: "monitor", label: "monitor",
  description: "Get a message each time something happens, for example each error of a dev server. Either give task and pattern: each new line of that background command that contains the pattern is sent to you. Or give command: it runs in the background, and each line it writes is sent to you. Ends with the command, when its time is up, or with task_stop. To wait for one thing only, use bash with notify_on instead.",
  promptSnippet: "Get a message each time something happens",
  parameters: {
    type: "object",
    properties: {
      task: { type: "string", description: 'The id of a running background command, for example "bg-1". Needs pattern.' },
      pattern: { type: "string", description: 'The text to look for in each line, for example "error". Several: "error|failed". Include what a failure looks like, not only success.' },
      command: { type: "string", description: "Instead of task: a command that writes a line only when something happens, for example a loop with sleep that checks and prints changes." },
      minutes: { type: "number", description: "How long to watch. Default: 30" },
    },
  },
} as const;

// ---- results ----

const output = (l: readonly string[], what: string) => (l.length > 0 ? `${what}\n${l.map((x) => `  ${x}`).join("\n")}` : false);
const join = (...parts: (string | false | undefined)[]) => parts.filter((p) => typeof p === "string").join("\n");
const COMES = "You get a message when it ends.";

export function started(p: Program, last: readonly string[]): string {
  return join(
    `Started in the background (id: ${p.id}). It is running.`,
    p.seen ? `"${p.watch}" has already appeared: ${p.seen}` : false,
    output(last, "Output so far:"),
    `Log: ${p.log}`,
    p.watch && !p.seen ? `You get a message when "${p.watch}" appears, and when it ends.` : COMES,
    "Do not wait for it or check it again and again. Go on with something else, or end your turn.",
  );
}
export function endedAtOnce(p: Program, last: readonly string[]): string {
  return join(`The command has already ended, with exit code ${p.code}. It is not running in the background.`, last.length > 0 ? `\n${last.join("\n")}` : "(no output)");
}
const written = (p: Program, now: number) => (p.wrote ? `${span(now - p.wrote)} ago` : "none so far");

/** It took too long. */
export function late(p: Program, last: readonly string[], afterMs: number, guide: string, now = Date.now()): string {
  return join(
    `Timed out: still running after ${minutes(afterMs)}, so it was moved to the background (id: ${p.id}). It has NOT finished.`,
    "Make sure it isn't hanging before you go on.",
    "",
    `Last output: ${written(p, now)}`,
    ...last.map((l) => `  ${l}`),
    "",
    `- Hanging, or waiting for input? Nobody can type anything into it. End it with task_stop (id: ${p.id}) and run it another way.`,
    `- Still working? Leave it. Do not start it again, and do not begin anything that needs its result. ${COMES}`,
    `Log: ${p.log}`,
    `More about this: ${guide}`,
  );
}
/** The user wrote something. */
export function forMessage(p: Program, last: readonly string[], now = Date.now()): string {
  return join(
    `The user wrote a message, so this command was moved to the background (id: ${p.id}). It is still running and has NOT finished.`,
    `Read the user's message first. Do not start the command again. ${COMES}`,
    `Last output: ${written(p, now)}`,
    ...last.map((l) => `  ${l}`),
    `Log: ${p.log}`,
  );
}
/** Added to the result of a command that began something and ended itself. */
export const leftBehind = (p: Program, guide: string) => `\n\n[This command left something running in the background (id: ${p.id}, log: ${p.log}). It ends when pi closes; task_stop ends it now. You get no message about it. Next time use run_in_background instead of & or nohup: ${guide}]`;
/** On Windows. */
export const lost = (guide: string) => `\n\n[This command may have left something running that can't be followed or stopped from here. Use run_in_background instead of & or nohup: ${guide}]`;
export const tooMany = (all: readonly Program[]) => `${all.length} commands already run in the background, which is the most. Stop one with task_stop first: ${all.map((p) => `${p.id} (${short(p.command, 60)})`).join(", ")}`;
export const endedForRoom = (afterMs: number, all: readonly Program[]) => `Command ended after ${minutes(afterMs)}: it was still running, and it couldn't go on in the background. ${tooMany(all)}`;
const withIt = (p: Program) => (p.ends?.length ? `The ${p.ends.length === 1 ? "monitor" : "monitors"} ${p.ends.join(", ")} on it ended with it.` : false);
export const stopped = (p: Program) => join(`Stopped ${p.id} and everything it started: ${short(p.command)}`, withIt(p));
export const notStopped = (p: Program) => (p.child.exitCode !== null && process.platform === "win32" ? `${p.id} couldn't be stopped: what is left of it can't be found any more on Windows.` : `${p.id} couldn't be stopped. It is still running (process ${p.child.pid}).`);
export const over = (p: Program) => `${p.id} isn't running any more: it ${ending(p)}.`;
export const unknown = (id: string, all: readonly Program[]) => `There is no background command "${id.slice(0, 40)}". ${all.length > 0 ? `Running: ${all.map((p) => `${p.id} (${short(p.command, 60)})`).join(", ")}` : "None is running."}`;

/** A command on one line. */
export function short(command: string, most = 200): string {
  const l = command.trim().split("\n"), first = l.length > 1 ? `${l[0]!.trim()} …` : l[0]!;
  return first.length > most ? `${first.slice(0, most - 1)}…` : first;
}
export function ending(p: Program): string {
  const after = `after ${span((p.ended ?? Date.now()) - p.started)}`;
  switch (p.why) {
    case "stopped": return `was stopped ${after}`;
    case "time": return `was ended ${after}, as its timeout was reached`;
    case "closed": return "was stopped when pi closed";
    case "failed": return `couldn't be started: ${p.error}`;
    default: return p.code === 0 ? `ended with exit code 0 (success) ${after}` : `failed with exit code ${p.code} ${after}`;
  }
}

// ---- monitors ----

/** Without pattern or task: what to say instead of starting one. */
export const HOW = 'Give either task (the id of a running background command) and pattern, or command. For example {"task": "bg-1", "pattern": "error|failed"}';
export const tooClever = (pattern: string) => `"${pattern.slice(0, 200)}" can't be used: this is plain text, not a regular expression. Only "|" (either) and ".*" (anything in between) have a meaning. For a real regular expression use the tool monitor with a command, for example: tail -n 0 -f LOG | grep --line-buffered -E "..."`;
export const notWatched = (p: Program) => `${over(p)} So there is nothing to watch. Its output is in ${p.log}`;
export const tooManyMonitors = (all: readonly Monitor[]) => `${all.length} monitors already run, which is the most. End one with task_stop first: ${all.map((m) => m.id).join(", ")}`;
/** As one would call it: 'bg-1: "error"' */
export const monitorOf = (m: Monitor) => (m.own ? short(m.p.command) : `monitor of ${m.p.id}: "${short(m.pattern!, 80)}"`);
const comes = (m: Monitor) => (m.own ? `each new line it writes${m.pattern ? ` that contains "${m.pattern}"` : ""}` : `each new line of ${m.p.id} that contains "${m.pattern}"`);
const shown = (t: Told, log: string) => join(t.more > 0 ? `  (${t.more} ${t.more === 1 ? "line" : "lines"} before these left out, all are in ${log})` : false, ...t.lines.map((l) => `  ${l}`));
export function monitoring(m: Monitor, t: Told): string {
  return join(
    `Monitor started (id: ${m.id}). You get a message for ${comes(m)}, for ${span(m.minutes * 60_000)} at most.`,
    t.lines.length > 0 ? `${m.own ? "It has already written" : "Already in its output before this"}:\n${shown(t, m.p.log)}` : false,
    `Log: ${m.p.log}`,
    "Do not wait for it or check it. Go on with something else, or end your turn. End it with task_stop when it isn't needed any more.",
  );
}
export const monitorOver = (p: Program, last: readonly string[]) => join(`The command has already ended, with exit code ${p.code}, so nothing is watched. A command for a monitor has to go on running, for example: while true; do ...; sleep 30; done`, last.length > 0 ? `\n${last.join("\n")}` : "(no output)");
export const monitorStopped = (m: Monitor) => `Ended the monitor ${m.id}. ${m.p.id} goes on running.`;
export type MonitorNews = "lines" | "expired" | "flood";
export function monitorNews(what: MonitorNews, m: Monitor, t: Told): string {
  const which = `Monitor ${m.id}${m.own ? "" : ` on ${m.p.id}`}`, rest = m.own ? "" : ` ${m.p.id} goes on running.`, lines = t.lines.length > 0 && shown(t, m.p.log);
  if (what === "expired") return join(`${which}: its time is up after ${span(m.minutes * 60_000)}, so you get no more messages about "${m.pattern}".${rest} Start a new monitor if you still need it.`, lines && `Its last lines (${WROTE}):\n${lines}`);
  if (what === "flood") return join(`${which} was ended, as it sent too much. Nothing is watched any more.${rest} If you still need it, start one that says less: a narrower pattern, or only changes.`, lines && `Its last lines (${WROTE}):\n${lines}`);
  const n = t.lines.length + t.more;
  return join(`${which}: ${n} new ${n === 1 ? "line" : "lines"}${m.pattern ? ` with "${m.pattern}"` : ""} (${WROTE}):`, lines);
}

// ---- messages that come later. What a program wrote is marked as that: it's no word of the user's ----

export type News = "ended" | "seen" | "silent";
const WROTE = "written by the program, not by the user";
export function news(what: News, p: Program, last: readonly string[], silentMs = 0): string {
  const command = `Command: ${short(p.command)}`;
  if (what === "seen") return join(`Background command ${p.id}: "${p.watch}" has appeared. It goes on running.`, command, `The line (${WROTE}): ${p.seen}`);
  if (what === "silent") return join(`Background command ${p.id} is still running but has written nothing for ${span(silentMs)}.`, command, output(last, `Its last lines (${WROTE}):`), `Make sure it isn't hanging. If it is, end it with task_stop (id: ${p.id}) and run it another way. If it is working, leave it.`);
  if (p.monitor) return join(`Monitor ${p.id} ${ending(p)}, so nothing is watched any more.${p.why === "time" ? " Start it again if you still need it." : ""}`, command, p.why === "exit" && p.code !== 0 && output(last, `Its last lines (${WROTE}):`), `Log: ${p.log}`);
  return join(`Background command ${p.id} ${ending(p)}.`, withIt(p), command, p.watch && !p.seen ? `"${p.watch}" never appeared.` : false, output(last, `Its last lines (${WROTE}):`) || "It wrote nothing.", `Log: ${p.log}`);
}
export const allNews = (parts: readonly string[]) => `[This comes from background commands, not from the user]\n\n${parts.join("\n\n")}`;
export const byUser = (p: Program) => `[The user stopped the ${p.monitor ? "monitor" : "background command"} ${p.id}: ${short(p.command)}${p.ends?.length ? `. ${withIt(p)}` : ""}]`;
export const closed = (all: readonly { id: string; command: string }[]) => `[When pi was closed, ${all.length === 1 ? "this background command was" : "these background commands were"} stopped]\n${all.map((p) => `- ${p.id}: ${short(p.command)}`).join("\n")}\n${all.length === 1 ? "It isn't" : "They aren't"} running now. Start ${all.length === 1 ? "it" : "them"} again if ${all.length === 1 ? "it's" : "they're"} needed.`;
