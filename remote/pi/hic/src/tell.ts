// What the model reads about commands in the background: the tools' descriptions, their results, and the messages that come later.
// For small models too: what happened comes first, then what to do, in short sentences that leave nothing to guess.

import type { Monitor, Told } from "./monitor.ts";
import type { Program } from "./programs.ts";
import { countOf, flowTokens, type Flow, type FlowCopy } from "./flows.ts";
import { MOST_AT_ONCE, tokensOf, workedFor, type Helper } from "./helpers.ts";
import { oneLine, type FlowNow, type Todo } from "./protocol.ts";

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
  ...STOP, description: "Stop a command that runs in the background, with everything it started. Also ends a monitor, a helper or a workflow.", promptSnippet: "Stop a background command, a monitor, a helper or a workflow",
  parameters: { ...STOP.parameters, properties: { id: { type: "string", description: 'The id of what to stop, for example "bg-1", "a1" or "w1"' } } },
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
  description: "Give a piece of work to a helper (subagent): another agent that works on its own and gives back only its answer. It starts fresh and knows only its task, or with `fork` as a branch of you that knows this whole conversation. Use it for wide searches through many files, and for independent pieces of work, which can run at the same time (call it several times at once; a few work, the rest wait). Not for what you can do in a few calls. Never let two helpers, or a helper and you, change the same files. Before you use it the first time, read the skill `helpers`: when it's worth it, fresh or branch, and how to write the task.",
  promptSnippet: "Give a wide search or an independent piece of work to a helper",
  parameters: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "The whole task. Without `fork` the helper knows nothing of this conversation: say what it's about, which folders or files, and what its answer must have in it." },
      fork: { type: "boolean", description: "Set to true to branch off: the helper knows all of this conversation. For work that depends on much of it. Not with `system` or `agent`." },
      system: { type: "string", description: "For a fresh helper: a system prompt that says who it is and how it works, such as a strict judge or a new user. Leave it out for ordinary work on files." },
      agent: { type: "string", description: kinds.length > 0 ? `Which kind of helper, if one fits. ${kinds.join(". ")}` : "Which kind of helper, only if the user names one" },
      model: { type: "string", description: "Another model, only if the user asks for it" },
      run_in_background: { type: "boolean", description: "Set to true to go on with something else meanwhile. You get a message with its answer." },
      id: { type: "string", description: 'To ask an earlier helper more, or to correct one that is still at work, for example "a1". It still knows its work.' },
    },
    required: ["prompt"],
  },
}) as const;

/** What a helper is told besides pi's own prompt. */
export const HELPER = `You are a helper. Another agent gave you one task and waits for your answer. It sees only your last message, nothing else of what you do or write.
- Do what the task says and no more. Nobody can answer questions: if something is unclear, choose what fits best and say so.
- If you get another message while you work, it adds to your task or corrects it. Follow it and go on; don't begin again. Your answer is still one, for all of it.
- Your last message is the answer. Put in all that was asked for: what you found with file paths and line numbers, what you changed, and what you couldn't do or aren't sure of. No introduction.`;

/** What a branch is told after the conversation that it shares, instead: its prompt stays the main session's. */
export const BRANCH = `[You are now a helper: a branch of the agent in the conversation above. That agent goes on by itself. It gives you one task, which comes next, and sees only your last message.
- The conversation is what you know, not what you have to do. Don't go on with it, and don't answer the user: do only the task.
- Nobody can answer questions: if something is unclear, choose what fits best and say so. Another message while you work adds to the task or corrects it.
- You can't start helpers, workflows or commands in the background, keep a to-do list, or notify or ask the user.
- Your last message is the answer. Put in all that was asked for, with file paths and line numbers where they help. No introduction.]`;
export const FORK_ALONE = "A branch (fork) keeps your own system prompt and tools. Leave out `system` and `agent`, or leave out `fork` for a fresh helper.";
export const notInBranch = (name: string, never: boolean) => (never ? `You are a helper, so ${name} isn't for you. Do the task without it.` : "You are a helper, so nothing can run in the background. Run it without run_in_background.");

const ANSWER = 16_000;
export const tokens = (n: number) => (n < 1000 ? `${n}` : n < 1e6 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`);
/** "14 steps, 2 min, 45k tokens" */
export const effort = (h: Helper, now = Date.now(), read = tokensOf(h)) => [`${h.steps} ${h.steps === 1 ? "step" : "steps"}`, span(workedFor(h, now)), ...(read > 0 ? [`${tokens(read)} tokens`] : [])].join(", ");
const cut = (h: Helper) => (h.answer!.length > ANSWER ? `${h.answer!.slice(0, ANSWER)}\n[Cut here: ${number(h.answer!.length - ANSWER)} more characters. Ask ${h.id} for the part that you need.]` : h.answer!);
const more = (h: Helper) => `To ask it more, call agent with id "${h.id}".`;
const words = (h: Helper) => h.answer !== undefined && `The last that it wrote:\n${cut(h)}`;
export const taskOf = (h: Pick<Helper, "prompt" | "label">, most = 200) => oneLine(h.label ?? h.prompt, most);

/** What the user wrote to it on the way: whoever gave it its task doesn't know. */
const meanwhile = (h: Helper) => { const all = (h.told ?? []).filter((t) => t.from !== "model").map((t) => `"${oneLine(t.text, 500)}"${h.unread?.includes(t) ? " (it ended before it read this)" : ""}`); return all.length > 0 && `While it worked, the user wrote to it: ${all.join(", ")}`; };

/** Of one that somebody waited for. */
export function result(h: Helper): string {
  const said = meanwhile(h);
  if (h.state === "done") return `${said ? `[${said}]\n\n` : ""}${cut(h)}\n\n[Helper ${h.id}: ${effort(h)}. ${more(h)}]`;
  if (h.state === "failed") return join(`Helper ${h.id} failed after ${effort(h)}: ${h.error}`, said, words(h), `${more(h)} Or do the work yourself.`);
  return join(`The user stopped helper ${h.id} after ${effort(h)}. Its task is NOT done.`, said, words(h));
}
const MESSAGE = "You get a message with its answer.";
export const working = (h: Helper) => join(
  h.state === "waiting" ? `Helper ${h.id} waits for its turn, as others are at work. It begins by itself, in the background. How many work at once is the user's setting: they can type /hic helpers 6, for example (at most ${MOST_AT_ONCE}).` : `Helper ${h.id} works in the background.`,
  `${MESSAGE} Do not wait for it, and do not do its work yourself. Go on with something else, or end your turn.`);
export const letGo = (h: Helper) => join(
  `The user wrote a message, so helper ${h.id} goes on in the background. It has NOT finished.`,
  `Read the user's message first. Do not give its task to another helper. If the message changes that task, tell the helper: call agent with id "${h.id}". ${MESSAGE}`);
/** Of one in the background, when it's over. */
export function helperNews(h: Helper): string {
  const said = meanwhile(h), task = join(`Task: ${taskOf(h)}`, said);
  if (h.state === "done") return join(`Helper ${h.id} is done (${effort(h)}). ${more(h)}`, task, `Its answer (written by the helper, not by the user):\n${cut(h)}`);
  if (h.by === "reload") return join(`Helper ${h.id} was stopped after ${effort(h)}, as pi loaded its packages again (/reload). Its task is NOT done.`, task, `It still knows its work: to let it go on, call agent with id "${h.id}".`);
  return join(`Helper ${h.id} failed after ${effort(h)}: ${h.error}`, task, words(h), more(h));
}
export const helperStopped = (h: Helper) => join(`Stopped helper ${h.id} after ${effort(h)}. Its task is not done: ${taskOf(h)}`, words(h));
export const helperOver = (h: Helper) => `Helper ${h.id} isn't at work any more: it ${h.state === "done" ? "is done" : h.state === "failed" ? "failed" : "was stopped"}.`;
export const helperByUser = (h: Helper) => `[The user stopped helper ${h.id}. Its task is not done: ${taskOf(h)}]`;
export const helpersClosed = (all: readonly { id: string; task: string }[]) => `[When pi was closed, ${all.length === 1 ? "this helper was" : "these helpers were"} stopped]\n${all.map((h) => `- ${h.id}: ${h.task}`).join("\n")}\nWhat ${all.length === 1 ? "it" : "they"} knew is gone. Start a new one if the work is still needed.`;
export const noHelper = (id: string, all: readonly Helper[]) => `There is no helper "${id.slice(0, 40)}" any more. ${all.length > 0 ? `There are: ${all.map((h) => `${h.id} (${taskOf(h, 60)})`).join(", ")}` : "Start a new one, without id"}`;
/** To one that is still at work. */
export const corrected = (h: Helper) => `Told helper ${h.id}. ${h.state === "waiting" ? "It reads it when its turn comes, together with its task." : "It reads it after the step it's at, and goes on with its task."} ${h.background ? MESSAGE : "Its answer comes from the call that gave it its task."}`;
export const isStopping = (h: Helper) => `Helper ${h.id} is being stopped, so it can't be told anything now. Call agent with its id again when it has ended.`;
export const unread = (h: Helper) => `Helper ${h.id} hasn't read your last messages yet. Wait until it has, or stop it with task_stop.`;
export const tooManyHelpers = (n: number) => `${n} helpers already work or wait for their turn, which is the most. Wait for their answers first.`;
export const noKind = (name: string, all: readonly string[]) => `There is no kind of helper "${name.slice(0, 60)}". ${all.length > 0 ? `There are: ${all.join(", ")}. ` : ""}Leave agent out for a normal helper.`;
export const notAgreed = (name: string) => `The user doesn't want to use this project's own kinds of helpers, so "${name.slice(0, 60)}" can't be used. Leave agent out for a normal helper.`;
export const noModel = (name: string, all: readonly string[]) => `There is no model "${name.slice(0, 80)}" here. There are: ${all.slice(0, 20).join(", ")}. Leave model out to use the same as you.`;

// ---- workflows ----

export const WORKFLOW = {
  name: "workflow", label: "workflow",
  description: `Run a JavaScript script that hands work to helpers (subagents) in steps and combines their answers. For work with several parts or steps; for a single piece of work use \`agent\`. Before you use it the first time, read the skill \`helpers\`: when it's worth it, fresh or branch, and scripts that work well. It runs in the background: you get a message with what it returns.

The script is the body of an async function. It can't read files, run commands, import or wait: only helpers can. Return the result, not everything.

- \`agent(prompt, { label, schema, agent, system, fork })\`: a helper does the task and answers with text. It knows nothing of this conversation or of other helpers: put all it needs into \`prompt\`. \`system\`: a system prompt that says who it is, for roles. \`fork: true\`: a branch of you that knows this whole conversation; not with \`system\` or \`agent\`. \`agent\`: a kind of helper, such as "scout" to search or "reviewer" to check. With \`schema\` (JSON Schema, type object) the answer is such an object. Throws if the helper fails.
- \`parallel([() => agent(...), ...])\`: together; answers in order, null for a failed one.
- \`pipeline(items, step1, step2, ...)\`: each item goes through the steps on its own; a step gets (previous answer, item, index). null for a failed item.
- \`phase(title)\`, \`log(text)\`: tell the user where it is.

A few helpers work at a time (3, unless the user changed it), the rest wait. If the user wants more at once, or all of them in parallel, set \`at_once\`. \`await\` every call. Never let two helpers change the same file. Prefer \`pipeline\`, and keep an answer together with its item, as here:

// Bugs in two files, each checked
const bugs = { type: "object", properties: { bugs: { type: "array", items: { type: "string" } } }, required: ["bugs"] };
const real = { type: "object", properties: { real: { type: "boolean" } }, required: ["real"] };
return await pipeline(["src/a.ts", "src/b.ts"],
  (file) => agent(\`Look for bugs in \${file}.\`, { label: file, schema: bugs }),
  (r, file) => parallel(r.bugs.map((bug) => async () => ({ file, bug, ...await agent(\`Is this bug in \${file} real? \${bug}\`, { schema: real }) }))));`,
  promptSnippet: "Run a script that gives work to several helpers in steps",
  parameters: {
    type: "object",
    properties: {
      script: { type: "string", description: "The JavaScript. Its first line is a comment that says in a few words what it does" },
      args: { description: "Data for the script, which has it as `args`" },
      at_once: { type: "integer", minimum: 1, maximum: 8, description: "How many helpers work at a time, 1 to 8. Only if the user asks for more or fewer, such as \"at least 6 in parallel\" or \"all in parallel\" (then as many as there are). Otherwise their setting counts, which is 3 at first; they change it with /hic helpers" },
    },
    required: ["script"],
  },
} as const;
/** The tool of a helper that is asked for more than text. */
export const ANSWER_TOOL = "Give your result. Call it once, when you're done, instead of writing an answer.";
export const USE_ANSWER = "When you're done, give your result by calling the tool `answer`, not as text.";
export const NO_ANSWER = "You ended without calling the tool `answer`, so your result didn't arrive. Call it now with the result.";

/** To a branch, which has no such tool. */
export const writeJson = (schema: unknown) => `When you're done, your last message is only a JSON object, with nothing before or after it. It fits this JSON Schema:\n${JSON.stringify(schema)}`;
export const notJson = (why: string) => `Your last message isn't the JSON object that was asked for: ${why}. Write only that object now.`;

/** "12 helpers, 3 min, 450k tokens" */
export const flowEffort = (f: Flow, now = Date.now()) => [`${countOf(f).total} ${countOf(f).total === 1 ? "helper" : "helpers"}`, span((f.ended ?? now) - f.started), ...(flowTokens(f) > 0 ? [`${tokens(flowTokens(f))} tokens`] : [])].join(", ");
/** "4 done, 1 failed, 3 running, 2 waiting" */
export const flowCount = (n: FlowNow) => [n.done && `${n.done} done`, n.failed && `${n.failed} failed`, n.running && `${n.running} running`, n.waiting && `${n.waiting} waiting`].filter(Boolean).join(", ") || "no helper yet";

export const PART_STOPPED = "the user stopped this helper";
export const STOPPED = {
  user: "it was stopped",
  computes: "the script computed for 30 seconds without waiting for a helper, so it was ended. Look for a loop that never ends",
  logs: "the script wrote too many lines with log(), so it was ended. The most is 1000",
  agents: "the script went on asking for more helpers than there may be, so it was ended. The most is 200",
} as const;
export const notAwaited = (n: number) => `${n} ${n === 1 ? "call of agent() wasn't" : "calls of agent() weren't"} awaited, so ${n === 1 ? "this helper was" : "these helpers were"} stopped when the script ended`;
export const refused = (n: number) => `${n} more ${n === 1 ? "helper was" : "helpers were"} asked for than the 200 that a script can have`;
export const cutHere = (n: number, file: string | undefined) => `[Cut here: ${number(n)} more characters.${file ? ` All of it: ${file}` : ""}]`;
/** `most`: so many work at once. `asked`: the model set that itself. */
export const flowWorks = (f: Flow, most: number, asked: boolean) => join(`Workflow ${f.id} runs in the background. At most ${most} of its helpers work at once, the rest wait for their turn.${asked ? "" : ` That is the user's setting (/hic helpers). If they asked for more in parallel, stop it with task_stop now and run it again with at_once, up to ${MOST_AT_ONCE}.`}`, "You get a message with its result. Do not wait for it, do not start it again, and do not do its work yourself. If there is nothing else to do, tell the user in one line that it runs, and end your turn.");
/** When it's over. `result`: as much of it as the model reads. */
export function flowNews(f: Flow, result: string): string {
  const { done, total } = countOf(f), what = `Task: ${f.title}`, more = f.failures.length > 0 && join(`Not all of it worked (null in the result):`, ...f.failures.slice(0, 8).map((x) => `- ${x}`), f.failures.length > 8 && `- and ${f.failures.length - 8} more`);
  if (f.state === "done") return join(`Workflow ${f.id} is done (${flowEffort(f)}).`, what, more, `Its result (made by the script and its helpers, not by the user):\n${result}`);
  if (f.by === "reload") return join(`Workflow ${f.id} was stopped after ${flowEffort(f)}, as pi loaded its packages again (/reload). ${done} of ${total} helpers were done, and their answers are gone.`, what, "Run it again if the work is still needed.");
  if (f.state === "stopped") return join(`Workflow ${f.id} was stopped after ${flowEffort(f)}. Its task is NOT done.`, what);
  return join(`Workflow ${f.id} failed after ${flowEffort(f)}: ${f.error}`, what, more, "Correct the script and run it again, or do the work another way. What its helpers changed in files is still there.");
}
export const oneFlow = (f: Flow) => `Workflow ${f.id} (${f.title}) still runs: ${flowCount(countOf(f))}. Only one can run at a time. Wait for its message, or stop it with task_stop (id: ${f.id}).`;
export const flowStopped = (f: Flow) => `Stopped workflow ${f.id} and all its helpers after ${flowEffort(f)}. Its task is not done: ${f.title}`;
export const flowIsOver = (f: Flow) => `Workflow ${f.id} doesn't run any more: it ${f.state === "done" ? "is done" : f.state === "failed" ? "failed" : "was stopped"}.`;
export const flowByUser = (f: Flow) => `[The user stopped workflow ${f.id} and all its helpers. Its task is not done: ${f.title}]`;
export const noFlow = (id: string, now: Flow | undefined) => `There is no workflow "${id.slice(0, 40)}".${now ? ` ${now.id} runs: ${now.title}` : " None is running."}`;
export const flowClosed = (f: FlowCopy) => `[When pi was closed, this workflow was stopped]\n- ${f.id}: ${f.title} (${f.count.done} of ${f.count.total} helpers were done)\nIts answers are gone. Run it again if the work is still needed.`;
export const flowStuck = (f: Flow) => `[The script of workflow ${f.id} is over for pi, but one long calculation in it can't be interrupted and goes on until it's finished. There can't be another workflow until then.]`;
export const stuckFlow = (f: Flow) => `The script of workflow ${f.id} still computes, and nothing can interrupt that in this pi. There can be another workflow when it's finished, or when the user has closed and opened pi. Use agent instead.`;

// ---- the to-do list ----

export const TODO = {
  description: "Your to-do list for work with three or more steps. The user sees it, in pi and on HIC's page. Each call gives the whole list, which replaces the one before.\n\n"
    + "- Write it before you begin with such work, or when the user asks for several things. Not for a question or one small change.\n"
    + "- Mark an item in_progress before you begin with it, only one at a time, and completed as soon as it's done, not several at the end.\n"
    + "- completed means really done: with failing tests or an open error it stays in_progress. Add what you find on the way, and leave out what is no longer needed.\n"
    + "- An empty list clears it.",
  promptSnippet: "Keep a to-do list for work with three or more steps",
  parameters: {
    type: "object",
    properties: {
      todos: {
        type: "array", description: "The whole list, in the order of the work",
        items: {
          type: "object",
          properties: {
            content: { type: "string", description: 'What is to do, in a few words: "Add a test for the login"' },
            activeForm: { type: "string", description: 'The same for while you\'re at it: "Adding a test for the login"' },
            status: { type: "string", enum: ["pending", "in_progress", "completed"] },
          },
          required: ["content", "status"],
        },
      },
    },
    required: ["todos"],
  },
};
const TODO_MARKS = { open: "[ ]", now: "[in progress]", done: "[x]" };
const todoLines = (l: readonly Todo[]) => l.map((t) => `${TODO_MARKS[t.state]} ${t.text}`).join("\n");
export function todoSaved(l: readonly Todo[]): string {
  if (l.length === 0) return "The list is empty now.";
  const done = l.filter((t) => t.state === "done").length, now = l.filter((t) => t.state === "now"), head = `Saved: ${done} of ${l.length} done.`;
  if (done === l.length) return `${head} All of it is done.`;
  if (now.length > 1) return `${head} ${now.length} items are in progress: work on one at a time.`;
  return `${head} ${now.length === 0 ? "Mark the item that you begin with as in_progress." : "Go on with the item in progress, and update the list as soon as it's done."}`;
}
const aside = (s: string) => `<system-reminder>\n${s}\n</system-reminder>`;
/** `steps`: since the list was written; none after the conversation was summarized. */
export const todoReminder = (l: readonly Todo[], steps?: number): string => aside(`${steps === undefined ? "The conversation was summarized. This is your to-do list as it stands." : `Your to-do list hasn't changed for ${steps} steps.`} If it's out of date, update it now with todo_write: mark what is done and what you're working on. If it's no longer about what you do, replace it or clear it. If it's right, just go on. Don't mention this reminder to the user, who doesn't see it.\n\n${todoLines(l)}`);
export const todoOpen = (l: readonly Todo[]): string => aside(`You're about to finish, but your to-do list has open items. If they are done, update the list with todo_write. If there is work left that you can do, go on with it. If you wait for something in the background, need the user first, or they wanted you to stop here, leave the list as it is. Don't repeat what you just told the user, and don't mention this reminder, which they don't see.\n\n${todoLines(l)}`);
