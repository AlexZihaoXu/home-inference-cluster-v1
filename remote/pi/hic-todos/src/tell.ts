// What the model reads about its to-do list: the tool's description, its results, and the reminders.

import type { Todo } from "../../hic-core/src/protocol.ts";

export const TODO = {
  description: "Your to-do list for work with three or more steps. The user sees it, in pi and on HIC's page. Each call gives the whole list, which replaces the one before.\n\n"
    + "- Write it before you begin with such work, or when the user asks for several things. Not for a question or one small change.\n"
    + "- Mark an item in_progress before you begin with it, only one at a time, and completed as soon as it's done, not several at the end.\n"
    + "- completed means really done: with failing tests or an open error it stays in_progress. Add what you find on the way, and leave out what is no longer needed.\n"
    + "- blocked means that it can't go on until something happens that isn't up to you, such as an answer from the user. Say in reason what it waits for: the user sees it. When you need the user, first mark the item so, then ask and end your turn: an item that waits for them is never in_progress. Once it can go on, set it to in_progress again.\n"
    + "- The list is for the work you're at, not a record of all that was done. Finished items stay while that piece of work goes on. When the next one begins, write a new list without them, and take along only what is still open. An empty list clears it.\n"
    + "- That is how it's usually best. If the user wants it otherwise, such as one long list that keeps what is done, do it their way.",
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
            status: { type: "string", enum: ["pending", "in_progress", "blocked", "completed"] },
            reason: { type: "string", description: 'Only for blocked: what it waits for, in a few words: "Waiting for your choice of the font"' },
          },
          required: ["content", "status"],
        },
      },
    },
    required: ["todos"],
  },
};
const TODO_MARKS = { open: "[ ]", now: "[in progress]", blocked: "[blocked]", done: "[x]" };
const todoLines = (l: readonly Todo[]) => l.map((t) => `${TODO_MARKS[t.state]} ${t.text}${t.why ? ` (${t.why})` : ""}`).join("\n");
/** `grew`: new items came to several that were done before. */
export function todoSaved(l: readonly Todo[], grew = false): string {
  if (l.length === 0) return "The list is empty now.";
  const s = saved(l);
  return grew ? `${s} New items came to finished ones: if those belong to earlier work, leave them out with the next update, unless the user wants to keep them.` : s;
}
function saved(l: readonly Todo[]): string {
  const done = l.filter((t) => t.state === "done").length, now = l.filter((t) => t.state === "now"), head = `Saved: ${done} of ${l.length} done.`;
  if (done === l.length) return `${head} All of it is done.`;
  if (now.length > 1) return `${head} ${now.length} items are in progress: work on one at a time.`;
  if (now.length === 0 && l.some((t) => t.state === "blocked")) return `${head} What is blocked waits. If another item doesn't depend on it, go on with that one.`;
  return `${head} ${now.length === 0 ? "Mark the item that you begin with as in_progress." : "Go on with the item in progress, and update the list as soon as it's done, or blocked because it needs the user."}`;
}
const aside = (s: string) => `<system-reminder>\n${s}\n</system-reminder>`;
/** `steps`: since the list was written; none after the conversation was summarized. */
export const todoReminder = (l: readonly Todo[], steps?: number): string => aside(`${steps === undefined ? "The conversation was summarized. This is your to-do list as it stands." : `Your to-do list hasn't changed for ${steps} steps.`} If it's out of date, update it now with todo_write: mark what is done and what you're working on. If it's no longer about what you do, replace it or clear it. If it's right, just go on. Don't mention this reminder to the user, who doesn't see it.\n\n${todoLines(l)}`);
export const todoOpen = (l: readonly Todo[]): string => aside(`You're about to finish, but your to-do list has open items. If they are done, update the list with todo_write. If there is work left that you can do, go on with it. If an item waits for the user or for something else, mark it blocked with the reason. If you wait for something in the background, or they wanted you to stop here, leave the list as it is. Don't repeat what you just told the user, and don't mention this reminder, which they don't see.\n\n${todoLines(l)}`);
/** With the first step after something new came. */
export const todoBlocked = (l: readonly Todo[]): string => aside(`Your to-do list has a blocked item. If it can go on now, set it to in_progress with todo_write; if it waits for something else now, change its reason. If nothing has changed, just go on. Don't mention this reminder to the user, who doesn't see it.\n\n${todoLines(l)}`);
