// What the model reads about scheduled jobs: the three tools, their results and errors, and what a run is told.
// For small models too: what happened comes first, then what to do.

import { oneLine } from "../../hic/src/protocol.ts";
import { join, number, tokens } from "../../hic/src/tell.ts";
import type { Job } from "./jobs.ts";
import { clock, nextRuns, stamp, words } from "./times.ts";

/** Characters, but for the name's these are in the texts below. */
export const NAME = 60, PROMPT = 6000, NOTE = 1000, REPORT = 4000, SCRIPT = 2000, OUTPUT = 8000;
/** Minutes that a run may take, with waiting for its turn; and below so many a branch is a lot. */
export const RUN = 20, SHORT = 5;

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
export const CONTEXT = {
  name: "job_context", label: "job_context",
  description: "Only for a run of a scheduled job, as the step before job_decide: says how large the run's own steps are, how much room the main conversation has left, whether it has moved on, and whether a merge fits.",
  promptSnippet: "In a run of a scheduled job: what the decision needs",
  parameters: { type: "object", properties: {} },
};
export const DECIDE = {
  name: "job_decide", label: "job_decide",
  description: "Only for a run of a scheduled job: ends it, and decides what goes back to the main agent. Call job_context right before it, always: without that it's an error. nothing: all as before, the normal end. report: a few lines, when the result matters. merge: all steps of the run, only if the main agent needs the steps themselves.",
  promptSnippet: "In a run of a scheduled job: end it, and decide what goes back",
  parameters: {
    type: "object",
    properties: {
      end: { type: "string", enum: ["nothing", "report", "merge"] },
      report: text("For report and merge: what happened first, then what follows from it, in a few lines"),
      note: text("For the next run, which remembers nothing else: what was seen last, and when. Replaces the old note; without it the old one stays"),
      done: { type: "boolean", description: "true: the job is over for good" },
    },
    required: ["end"],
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
export const long = (field: string, is: number, most: number) => `\`${field}\` has ${number(is)} characters, and at most ${number(most)} are possible. Make it shorter${field === "prompt" ? ", or put the details into a file and name its path" : ""}.`;
export const tooMany = (most: number) => `There are ${most} jobs already, which is the most. Remove one that nobody needs, or change one.`;
export const isOver = (j: Job) => `Job ${what(j)} is over. To let it run again give \`repeat\` too: it counts from the beginning.`;
export const NOTHING_TO_CHANGE = "Nothing to change was given. Give the fields that should be different, like \"every\": \"30m\".";
export const NOT_HERE = "This is only for a run of a scheduled job. You're the main agent: what a job finds comes to you as a message. Jobs are made and changed with schedule.";
export const NOT_IN_RUN = "You are a run of a scheduled job, so schedule isn't for you. To end the job for good, call job_context, then job_decide with \"done\": true. If something else about it should change, say so in a report.";

// ---- a run ----

/** For a branch, between the conversation and the task. */
export const BRANCH = `[You are now a run of a scheduled job: a branch of the agent in the conversation above, which goes on by itself. The job comes next.
- The conversation is what you know, not what you have to do. Don't go on with it, and don't answer the user: do only the job.
- Nobody can answer questions: if something is unclear, choose what fits best and say so.
- You can't start helpers, workflows or commands in the background, keep a to-do list, or notify or ask the user.
- You end with job_context and then job_decide, not with a message.]`;
export function task(j: Job, now: number, out: string | undefined): string {
  return join(
    `[Scheduled job "${oneLine(j.name, NAME)}", run ${j.runs + 1}${j.most === undefined ? "" : ` of ${j.most}`}, ${stamp(now)}. This is not from the user.]`, "", j.prompt.trim(), "",
    j.note ? `Note from the run before:\n${j.note}` : "There is no note from a run before.",
    out !== undefined && `\nThe job's script wrote:\n${out}`,
    `\nWhen you're done, call job_context, and after it job_decide:
- end "nothing" if there is no news. That is the normal end, and nobody is disturbed.
- end "report" with a few lines if the result matters.${j.where === "branch" ? '\n- end "merge" only if the main agent needs your steps themselves, and with a report.' : ""}
- note: what the next run has to know to see what is new. It remembers nothing else.
- done: true if the job is over for good.`,
  );
}
/** `size`: the run's own steps, `room`: what the conversation can take, both in tokens. */
export function context(o: { branch: boolean; size: number; room: number; most: number; moved: boolean; fits: boolean; shortened: boolean }): string {
  return join(
    `Your own steps: about ${tokens(o.size)} tokens.`,
    `The main conversation has room for about ${tokens(o.room)} more. It ${o.moved ? "has moved on since you branched off" : "hasn't moved on since you began"}.`,
    !o.branch ? "You are a new agent, so merge isn't possible: nothing or report." : o.shortened ? "merge isn't possible: your first steps were summarized, as you had too many. nothing or report." : o.fits ? `A merge fits, and would fill about ${tokens(o.size)} tokens of the conversation for good. Take it only if a report isn't enough.` : `A merge doesn't fit${o.size > o.most ? `: at most ${tokens(o.most)} tokens can be merged` : ""}. nothing or report.`,
    "Now call job_decide. If you do anything else first, call job_context again.",
  );
}
export const CONTEXT_FIRST = "Call job_context first: it says how much a merge would add and whether it fits. Then call job_decide again.";
export const CONTEXT_AGAIN = "You did something else since job_context, so what it said isn't right any more. Call job_context again, by itself. Then call job_decide again.";
export const NO_MERGE = (why: "fresh" | "size") => (why === "fresh" ? "You are a new agent, and your steps don't belong to the main conversation, so there is no merge." : "A merge doesn't fit into the main conversation.") + ' Call job_decide with end "report", and put in what matters, with paths and line numbers.';
export const NO_REPORT = (end: string) => `\`report\` is missing: for ${end} write a few lines, what happened and what follows from it. If there is nothing to say, end with "nothing".`;
export const NO_END = '`end` is "nothing", "report" or "merge".';
export const DECIDED = "Decided. This run is over, write nothing more.";
export const REMIND = "This run hasn't ended yet. Call job_context, then job_decide: nothing if there's no news, report if the result matters. Without that your last message goes to the main agent as a report.";
export const ends = (end: string, report: string) => (end === "nothing" ? "Nothing to report." : report);

// ---- what comes to the main agent ----

const head = (j: Job, began: number) => `Job ${what(j)}, run of ${clock(began)}${j.over ? `. The job is over now` : j.next === undefined ? "" : `. Next run ${stamp(j.next)}`}`;
export const reported = (j: Job, began: number, report: string, merged = false) => join(`${head(j, began)}. ${merged ? "Its steps are above. Its report" : "Its report"} (written by the run, not by the user):`, report);
export const after = (j: Job, began: number, report: string) => `[The check is over, and you are the main agent again: what was said above about being a run of a job doesn't hold any more. The steps above are the run's. It added them because you need them; the user didn't write this.]\n\n${reported(j, began, report, true)}\n\nGo on from there. Files may have changed since ${clock(began)}: look again before you edit one.`;
export const failed = (j: Job, began: number, why: string) => join(`${head(j, began)}. It failed${j.failures > 1 ? ` ${j.failures} times in a row` : ""}: ${why}`, j.over ? undefined : "It goes on trying, and you won't be told again until it has worked once. Find out what is wrong, then change the job or remove it.");
export const LATE = `it took longer than ${RUN} minutes`;
export const cutOutput = (s: string) => (s.length > OUTPUT ? `[Only the end: ${number(s.length - OUTPUT)} characters before it are left out]\n${s.slice(-OUTPUT)}` : s);
