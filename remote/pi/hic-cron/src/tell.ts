// What the model reads about scheduled jobs: the tool, its results and errors, and what a run is told. How a run ends: hic-subagents/src/tell.ts.
// For small models too: what happened comes first, then what to do.

import { oneLine } from "../../hic-core/src/protocol.ts";
import { backAgain, join, number } from "../../hic-core/src/tell.ts";
import type { Job } from "./jobs.ts";
import { clock, nextRuns, stamp, words } from "./times.ts";

export { long, NOTE, PROMPT } from "../../hic-core/src/tell.ts";
/** Characters. */
export const NAME = 60, SCRIPT = 2000, OUTPUT = 8000;
/** Below so many minutes a branch is a lot. */
export const SHORT = 5;

const text = (description: string) => ({ type: "string", description });
export const SCHEDULE = {
  name: "schedule", label: "schedule",
  description: "Scheduled jobs: a prompt that is run at set times while this session is open, beside the conversation. Each run is a branch of you or a new agent, and decides at its end whether anything comes back to you. For what nobody tells you: a page, another system, a time of the day. Not to wait for a command (run_in_background tells you) or a line in a log (monitor). Before you create or change one, read the skill `scheduled-jobs`, and look at the list: change a job rather than make a second one.",
  promptSnippet: "Check something at set times, beside the conversation",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["create", "list", "change", "remove"] },
      id: text('For change and remove: the id of the job, like "j1"'),
      name: text('A few words that the user knows it by: "CI of PR 42"'),
      prompt: text("What each run does, for somebody who comes later: what to look at with exact commands and paths, what counts as news, what to do then, and when the job is over"),
      at: { type: "array", items: { type: "string" }, description: 'Times of the day, on the user\'s computer: ["08:30", "17:00"]. Either this or every' },
      days: { type: "array", items: { type: "string", enum: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] }, description: "Only with at: on these days. Without it, every day" },
      every: text('"45s", "10m" or "2h". At least 45 seconds. As seldom as is useful'),
      repeat: { anyOf: [{ type: "integer", minimum: 1 }, { type: "string", enum: ["forever"] }], description: 'How many runs, or "forever". Needed for create' },
      where: { type: "string", enum: ["branch", "fresh"], description: "branch (default): a copy of you that knows this conversation. fresh: a new agent that knows only the prompt and the note; smaller and quicker, so take it for short intervals" },
      script: text("A command that is run first. If it writes nothing, that's the end of the run and no model is asked; what it writes, the run gets"),
      note: text("What the first run needs to know what is new. Each run replaces it for the next one"),
    },
    required: ["action"],
  },
};

// ---- schedule ----

const often = (j: Job) => (j.most === undefined ? "with no end" : j.most === 1 ? "once" : `${number(j.most)} times`);
const where = (j: Job) => (j.where === "branch" ? "in a branch of you" : "by a new agent");
const what = (j: Job) => `${j.id} "${j.name}"`;
/** `from`: its next run. */
export function saved(j: Job, changed: boolean, asked: number): string {
  const left = j.most === undefined ? 3 : j.most - j.runs, costly = j.where === "branch" && !j.script && "every" in j.when && j.when.every < SHORT * 60_000;
  return join(
    `Job ${what(j)} is ${changed ? "changed" : "set"}: ${words(j.when)}, ${often(j)}, ${where(j)}${j.script ? ", after its script" : ""}.`,
    j.next !== undefined && `Next: ${nextRuns(j.when, j.next, Math.min(3, left))}. (Now it's ${stamp(asked)}.) If the user meant other times, change it now.`,
    costly && `Each run in a branch carries this whole conversation, and it runs more often than every ${SHORT} minutes. Take "where": "fresh" if the prompt and the note are enough, give it a script, or use monitor for the output of a command.`,
    !changed && "Tell the user in one or two sentences what it looks at, when, how often, and that /ps stops it. It only runs while pi is open.",
  );
}
const lastOf = (j: Job) => (j.last ? `Last run ${stamp(j.last.at)}: ${j.last.end === "nothing" || j.last.end === "failed" ? j.last.line : `${j.last.end}, ${j.last.line}`}` : "Not run yet");
export function listed(all: readonly Job[], running: (j: Job) => boolean): string {
  if (all.length === 0) return "There are no scheduled jobs in this session.";
  return all.map((j) => join(
    `${what(j)}: ${j.over ? "over" : running(j) ? "runs now" : `next ${stamp(j.next!)}`}. ${words(j.when)}, ${where(j)}, ${j.runs} of ${j.most ?? "endless"} runs done. ${lastOf(j)}.`,
    `  Prompt: ${oneLine(j.prompt, 300)}`, j.script && `  Script: ${oneLine(j.script, 200)}`, j.note && `  Note: ${oneLine(j.note, 300)}`,
  )).join("\n");
}
export const removed = (j: Job) => `Job ${what(j)} is removed. It won't run again.`;
export const noJob = (id: unknown, all: readonly Job[]) => `There is no job "${String(id ?? "").slice(0, 40)}". ${all.length > 0 ? `There are: ${all.map(what).join(", ")}.` : "There are none in this session."}`;
export const needs = (field: string, like: string) => `\`${field}\` is missing. ${like}`;
export const NEEDS_REPEAT = '`repeat` is missing: say how many runs, like 12, or "forever" only if the user wants it for good.';
export const NO_REPEAT = '`repeat` is a whole number from 1, or "forever".';
export const tooMany = (most: number) => `There are ${most} jobs already, which is the most. Remove one that nobody needs, or change one.`;
export const isOver = (j: Job) => `Job ${what(j)} is over. To let it run again give \`repeat\` too: it counts from the beginning.`;
export const NOTHING_TO_CHANGE = "Nothing to change was given. Give the fields that should be different, like \"every\": \"30m\".";
export const NOT_IN_RUN = "You are a run of a scheduled job, so schedule isn't for you. To end the job for good, call run_context, then run_decide with \"done\": true. If something else about it should change, say so in a report.";

// ---- a run ----

export function task(j: Job, now: number, out: string | undefined): string {
  return join(
    `[Scheduled job "${oneLine(j.name, NAME)}", run ${j.runs + 1}${j.most === undefined ? "" : ` of ${j.most}`}, ${stamp(now)}. This is not from the user.]`, "", j.prompt.trim(), "",
    j.note ? `Note from the run before:\n${j.note}` : "There is no note from a run before.",
    out !== undefined && `\nThe job's script wrote:\n${out}`,
  );
}

// ---- what comes to the main agent ----

const head = (j: Job, began: number) => `Job ${what(j)}, run of ${clock(began)}${j.over ? `. The job is over now` : j.next === undefined ? "" : `. Next run ${stamp(j.next)}`}`;
export const reported = (j: Job, began: number, report: string, merged = false) => join(`${head(j, began)}. ${merged ? "Its steps are above. Its report" : "Its report"} (written by the run, not by the user):`, report);
export const after = (j: Job, began: number, report: string) => backAgain(reported(j, began, report, true), began);
export const failed = (j: Job, began: number, why: string) => join(`${head(j, began)}. It failed${j.failures > 1 ? ` ${j.failures} times in a row` : ""}: ${why}`, j.over ? undefined : "It goes on trying, and you won't be told again until it has worked once. Find out what is wrong, then change the job or remove it.");
export const cutOutput = (s: string) => (s.length > OUTPUT ? `[Only the end: ${number(s.length - OUTPUT)} characters before it are left out]\n${s.slice(-OUTPUT)}` : s);
