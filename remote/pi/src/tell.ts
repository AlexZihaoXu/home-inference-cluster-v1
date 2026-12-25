// What the model reads about commands in the background: the tools' descriptions, their results, and the messages that come later.
// For small models too: what happened comes first, then what to do, in short sentences that leave nothing to guess.

import type { Monitor, Told } from "./monitor.ts";
import type { Program } from "./programs.ts";
import { tokensOf, workedFor, type Helper } from "./helpers.ts";
import { oneLine } from "./protocol.ts";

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
    description: 'Only with run_in_background: a text or regular expression in the output to wait for, for example "Local:" or "ready|error". You get a message when it appears.',
  },
} as const;
export const STOP = {
  name: "task_stop", label: "task_stop",
  description: "Stop a command that runs in the background, with everything it started. Also ends a monitor.",
  promptSnippet: "Stop a background command or a monitor",
  parameters: { type: "object", properties: { id: { type: "string", description: 'The id of the background command or the monitor, for example "bg-1"' } }, required: ["id"] },
} as const;
/** With helpers. */
export const STOP_ANY = {
  ...STOP, description: "Stop a command that runs in the background, with everything it started. Also ends a monitor or a helper.", promptSnippet: "Stop a background command, a monitor or a helper",
  parameters: { ...STOP.parameters, properties: { id: { type: "string", description: 'The id of the background command, monitor or helper, for example "bg-1" or "a1"' } } },
} as const;

export const MONITOR = {
  name: "monitor", label: "monitor",
  description: "Get a message each time something happens, for example each error of a dev server. Either give task and pattern: each new line of that background command that matches is sent to you. Or give command: it runs in the background, and each line it writes is sent to you. If there are too many, you get summaries, and a file has all lines. Ends with the command, when its time is up, or with task_stop. To wait for one thing only, use bash with notify_on instead.",
  promptSnippet: "Get a message each time something happens",
  parameters: {
    type: "object",
    properties: {
      task: { type: "string", description: 'The id of a running background command, for example "bg-1". Needs pattern.' },
      pattern: { type: "string", description: 'A regular expression to look for in each line, upper and lower case ignored, for example "error|failed". Put \\ before signs meant as text. Include what a failure looks like, not only success.' },
      command: { type: "string", description: "Instead of task: a command that writes a line only when something happens, for example a loop with sleep that checks and prints changes." },
      minutes: { type: "number", description: "How long to watch. Default: 30" },
      every: { type: "number", description: "At most one message in this many seconds, 60 or more, for lines that come often. Default: each line at once while there are few." },
    },
  },
} as const;

// ---- results ----

const output = (l: readonly string[], what: string) => (l.length > 0 ? `${what}\n${l.map((x) => `  ${x}`).join("\n")}` : false);
const join = (...parts: (string | false | undefined)[]) => parts.filter((p) => typeof p === "string").join("\n");
const COMES = "You get a message when it ends.";

export function started(p: Program, last: readonly string[], note?: string): string {
  return join(
    `Started in the background (id: ${p.id}). It is running.`,
    p.seen ? `"${p.watch}" has already appeared: ${p.seen}` : false,
    output(last, "Output so far:"),
    `Log: ${p.log}`,
    p.slow ? `${slowPattern(p.watch!)} It isn't looked for any more.` : note,
    p.watch && !p.seen && !p.slow ? `You get a message when "${p.watch}" appears, and when it ends.` : COMES,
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
const withIt = (p: Program) => (p.monitor ? false : p.ends?.length ? `The ${p.ends.length === 1 ? "monitor" : "monitors"} ${p.ends.join(", ")} on it ended with it.` : false);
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
export const slowPattern = (pattern: string) => `The pattern "${short(pattern, 80)}" takes too long to search for, so it was given up. A simpler one works: a few plain words with "|" between them, and no + or * inside of brackets that have one too.`;
export const notWatched = (p: Program) => `${over(p)} So there is nothing to watch. Its output is in ${p.log}`;
export const tooManyMonitors = (all: readonly Monitor[]) => `${all.length} monitors already run, which is the most. End one with task_stop first: ${all.map((m) => m.id).join(", ")}`;
/** As one would call it: 'bg-1: "error"' */
export const monitorOf = (m: Monitor) => (m.own ? short(m.p.command) : `monitor of ${m.p.id}: "${short(m.pattern!, 80)}"`);
const number = (n: number) => n.toLocaleString("en-US");
const count = (n: number) => `${number(n)} ${n === 1 ? "line" : "lines"}`;
const all = (m: Monitor) => (m.total > 0 ? `${m.total === 1 ? "The one line is" : `All ${count(m.total)} are`} in ${m.file}` : "There was no such line.");
/** At its end: "bg-2 (1,234 lines in all: FILE)" */
export const had = (m: Monitor) => (m.own ? (m.pattern ? all(m) : `${count(m.total)} in all.`) : `${m.id} (${m.total === 0 ? "no lines" : `${count(m.total)} in all: ${m.file}`})`);
const comes = (m: Monitor) => (m.own ? `each new line it writes${m.pattern ? ` that matches "${m.pattern}"` : ""}` : `each new line of ${m.p.id} that matches "${m.pattern}"`);
/** The lines, or what kinds there are and how to look into them. */
function shown(m: Monitor, t: Told): string {
  if (!t.kinds) return t.lines.map((l) => `  ${l}`).join("\n");
  return join(
    ...t.kinds.map((k) => `  ${k.fresh ? "NEW, " : ""}${k.n === 1 ? "once" : `${number(k.n)} times`}: ${k.example}`),
    t.rest > 0 ? `  and ${number(t.rest)} more` : false,
    `Each is one example of lines that differ only in numbers and ids. All lines: ${m.file}`,
    `Look into it as you like, for example: grep -n -i "WORD" "${m.file}" | tail -n 20`,
  );
}
/** Which way it goes on. */
const way = (t: Told) => (t.wait ? `There is a lot, so you now get summaries, less and less often while it goes on. The next one comes in ${span(t.wait)} or later.` : t.calm ? "It is calm again: from now on you get each line at once." : false);
export function monitoring(m: Monitor, t: Told, note?: string): string {
  return join(
    `Monitor started (id: ${m.id}). You get a message for ${comes(m)}, ${m.every ? `at most every ${span(m.every)}, ` : ""}for ${span(m.minutes * 60_000)} at most.`,
    note,
    t.n > 0 && (m.own ? `It has already written${t.kinds ? ` ${count(t.n)}` : ""}:` : `Already in its output before this${t.n > t.lines.length ? `, the last of ${count(t.n)}` : ""}:`),
    t.n > 0 && shown(m, t),
    way(t),
    m.pattern ? `File with all matching lines from now on: ${m.file}` : false,
    `Log: ${m.p.log}`,
    "Do not wait for it or check it. Go on with something else, or end your turn. End it with task_stop when it isn't needed any more.",
  );
}
export const monitorOver = (p: Program, last: readonly string[]) => join(`The command has already ended, with exit code ${p.code}, so nothing is watched. A command for a monitor has to go on running, for example: while true; do ...; sleep 30; done`, last.length > 0 ? `\n${last.join("\n")}` : "(no output)");
export const monitorStopped = (m: Monitor) => `Ended the monitor ${m.id}. ${m.p.id} goes on running. ${all(m)}`;
/** "flood" is from before 1.11.0. */
export type MonitorNews = "lines" | "expired" | "slow" | "flood";
export function monitorNews(what: MonitorNews, m: Monitor, t: Told): string {
  const which = `Monitor ${m.id}${m.own ? "" : ` on ${m.p.id}`}`, rest = m.own ? "" : ` ${m.p.id} goes on running.`;
  const lines = t.n > 0 && `${t.kinds ? `${count(t.n)} since the last message` : "Its last lines"} (${WROTE}):\n${shown(m, t)}`;
  if (what === "expired") return join(`${which}: its time is up after ${span(m.minutes * 60_000)}, so you get no more messages about "${m.pattern}".${rest} Start a new monitor if you still need it.`, lines, all(m));
  if (what !== "lines") return join(`${which} was ended, so nothing is watched any more.${rest}`, what === "slow" ? `${slowPattern(m.pattern!)} Start a new monitor with it if you still need it.` : "It sent too much.", lines, m.total > 0 && all(m));
  return join(`${which}: ${number(t.n)} new ${t.n === 1 ? "line" : "lines"}${m.pattern ? ` with "${m.pattern}"` : ""}${t.kinds ? ` in ${span(t.ms)}` : ""} (${WROTE}):`, shown(m, t), way(t));
}

// ---- messages that come later. What a program wrote is marked as that: it's no word of the user's ----

export type News = "ended" | "seen" | "silent" | "slow";
const WROTE = "written by the program, not by the user";
export function news(what: News, p: Program, last: readonly string[], silentMs = 0): string {
  const command = `Command: ${short(p.command)}`;
  if (what === "seen") return join(`Background command ${p.id}: "${p.watch}" has appeared.${p.ended === undefined ? " It goes on running." : ""}`, command, `The line (${WROTE}): ${p.seen}`);
  if (what === "slow") return join(`Background command ${p.id}: "${p.watch}" isn't looked for any more.${p.ended === undefined ? ` The command goes on running. ${COMES}` : ""}`, command, slowPattern(p.watch!), `Log: ${p.log}`);
  if (what === "silent") return join(`Background command ${p.id} is still running but has written nothing for ${span(silentMs)}.`, command, output(last, `Its last lines (${WROTE}):`), `Make sure it isn't hanging. If it is, end it with task_stop (id: ${p.id}) and run it another way. If it is working, leave it.`);
  if (p.monitor) return join(`Monitor ${p.id} ${ending(p)}, so nothing is watched any more.${p.why === "time" ? " Start it again if you still need it." : ""}`, command, p.why === "exit" && p.code !== 0 && output(last, `Its last lines (${WROTE}):`), p.ends?.[0], `Log: ${p.log}`);
  return join(`Background command ${p.id} ${ending(p)}.`, withIt(p), command, p.watch && !p.seen && !p.slow ? `"${p.watch}" never appeared.` : false, output(last, `Its last lines (${WROTE}):`) || "It wrote nothing.", `Log: ${p.log}`);
}
export const allNews = (parts: readonly string[], commands = true, helpers = false) => `[This comes from ${[commands && "background commands", helpers && "your helpers"].filter(Boolean).join(" and ")}, not from the user]\n\n${parts.join("\n\n")}`;
export const byUser = (p: Program) => `[The user stopped the ${p.monitor ? "monitor" : "background command"} ${p.id}: ${short(p.command)}${withIt(p) ? `. ${withIt(p)}` : ""}]`;
export const closed = (all: readonly { id: string; command: string }[]) => `[When pi was closed, ${all.length === 1 ? "this background command was" : "these background commands were"} stopped]\n${all.map((p) => `- ${p.id}: ${short(p.command)}`).join("\n")}\n${all.length === 1 ? "It isn't" : "They aren't"} running now. Start ${all.length === 1 ? "it" : "them"} again if ${all.length === 1 ? "it's" : "they're"} needed.`;

// ---- helpers ----

/** `kinds`: "name: what it's for", for each. */
export const agent = (kinds: readonly string[]) => ({
  name: "agent", label: "agent",
  description: "Give a piece of work to a helper (subagent): another agent with a fresh context that works on its own and gives back only its answer. Use it for wide searches through many files, and for independent pieces of work, which can run at the same time (call it several times at once; 3 work, the rest wait). Not for what you can do in a few calls. Never let two helpers, or a helper and you, change the same files.",
  promptSnippet: "Give a wide search or an independent piece of work to a helper",
  parameters: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "The whole task. The helper knows nothing of this conversation: say what it's about, which folders or files, and what its answer must have in it." },
      agent: { type: "string", description: kinds.length > 0 ? `Which kind of helper, if one fits. ${kinds.join(". ")}` : "Which kind of helper, only if the user names one" },
      model: { type: "string", description: "Another model, only if the user asks for it" },
      run_in_background: { type: "boolean", description: "Set to true to go on with something else meanwhile. You get a message with its answer." },
      id: { type: "string", description: 'To ask an earlier helper more, for example "a1". It still knows its work.' },
    },
    required: ["prompt"],
  },
}) as const;

/** What a helper is told besides pi's own prompt. */
export const HELPER = `You are a helper. Another agent gave you one task and waits for your answer. It sees only your last message, nothing else of what you do or write.
- Do what the task says and no more. Nobody can answer questions: if something is unclear, choose what fits best and say so.
- Your last message is the answer. Put in all that was asked for: what you found with file paths and line numbers, what you changed, and what you couldn't do or aren't sure of. No introduction.`;

const ANSWER = 16_000;
const tokens = (n: number) => (n < 1000 ? `${n}` : n < 1e6 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`);
/** "14 steps, 2 min, 45k tokens" */
export const effort = (h: Helper, now = Date.now()) => [`${h.steps} ${h.steps === 1 ? "step" : "steps"}`, span(workedFor(h, now)), ...(tokensOf(h) > 0 ? [`${tokens(tokensOf(h))} tokens`] : [])].join(", ");
const cut = (h: Helper) => (h.answer!.length > ANSWER ? `${h.answer!.slice(0, ANSWER)}\n[Cut here: ${number(h.answer!.length - ANSWER)} more characters. Ask ${h.id} for the part that you need.]` : h.answer!);
const more = (h: Helper) => `To ask it more, call agent with id "${h.id}".`;
const words = (h: Helper) => h.answer !== undefined && `The last that it wrote:\n${cut(h)}`;
export const taskOf = (h: Pick<Helper, "prompt" | "label">, most = 200) => oneLine(h.label ?? h.prompt, most);

/** Of one that somebody waited for. */
export function result(h: Helper): string {
  if (h.state === "done") return `${cut(h)}\n\n[Helper ${h.id}: ${effort(h)}. ${more(h)}]`;
  if (h.state === "failed") return join(`Helper ${h.id} failed after ${effort(h)}: ${h.error}`, words(h), `${more(h)} Or do the work yourself.`);
  return join(`The user stopped helper ${h.id} after ${effort(h)}. Its task is NOT done.`, words(h));
}
const MESSAGE = "You get a message with its answer.";
export const working = (h: Helper) => join(
  h.state === "waiting" ? `Helper ${h.id} waits for its turn, as others are at work. It begins by itself, in the background.` : `Helper ${h.id} works in the background.`,
  `${MESSAGE} Do not wait for it, and do not do its work yourself. Go on with something else, or end your turn.`);
export const letGo = (h: Helper) => join(
  `The user wrote a message, so helper ${h.id} goes on in the background. It has NOT finished.`,
  `Read the user's message first. Do not give its task to another helper. ${MESSAGE}`);
/** Of one in the background, when it's over. */
export function helperNews(h: Helper): string {
  const task = `Task: ${taskOf(h)}`;
  if (h.state === "done") return join(`Helper ${h.id} is done (${effort(h)}). ${more(h)}`, task, `Its answer (written by the helper, not by the user):\n${cut(h)}`);
  if (h.by === "reload") return join(`Helper ${h.id} was stopped after ${effort(h)}, as pi loaded its packages again (/reload). Its task is NOT done.`, task, `It still knows its work: to let it go on, call agent with id "${h.id}".`);
  return join(`Helper ${h.id} failed after ${effort(h)}: ${h.error}`, task, words(h), more(h));
}
export const helperStopped = (h: Helper) => join(`Stopped helper ${h.id} after ${effort(h)}. Its task is not done: ${taskOf(h)}`, words(h));
export const helperOver = (h: Helper) => `Helper ${h.id} isn't at work any more: it ${h.state === "done" ? "is done" : h.state === "failed" ? "failed" : "was stopped"}.`;
export const helperByUser = (h: Helper) => `[The user stopped helper ${h.id}. Its task is not done: ${taskOf(h)}]`;
export const helpersClosed = (all: readonly { id: string; task: string }[]) => `[When pi was closed, ${all.length === 1 ? "this helper was" : "these helpers were"} stopped]\n${all.map((h) => `- ${h.id}: ${h.task}`).join("\n")}\nWhat ${all.length === 1 ? "it" : "they"} knew is gone. Start a new one if the work is still needed.`;
export const noHelper = (id: string, all: readonly Helper[]) => `There is no helper "${id.slice(0, 40)}" any more. ${all.length > 0 ? `There are: ${all.map((h) => `${h.id} (${taskOf(h, 60)})`).join(", ")}` : "Start a new one, without id"}`;
export const stillWorks = (h: Helper) => `Helper ${h.id} ${h.state === "waiting" ? "still waits for its turn" : "is still at work"}. ${MESSAGE} Ask it more after that, or stop it with task_stop.`;
export const tooManyHelpers = (n: number) => `${n} helpers already work or wait for their turn, which is the most. Wait for their answers first.`;
export const noKind = (name: string, all: readonly string[]) => `There is no kind of helper "${name.slice(0, 60)}". ${all.length > 0 ? `There are: ${all.join(", ")}. ` : ""}Leave agent out for a normal helper.`;
export const notAgreed = (name: string) => `The user doesn't want to use this project's own kinds of helpers, so "${name.slice(0, 60)}" can't be used. Leave agent out for a normal helper.`;
export const noModel = (name: string, all: readonly string[]) => `There is no model "${name.slice(0, 80)}" here. There are: ${all.slice(0, 20).join(", ")}. Leave model out to use the same as you.`;
