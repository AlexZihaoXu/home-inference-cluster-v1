// What the model reads about its to-do list: the tool's description, its results, and the reminders.

import type { Todo } from "../../hic-core/src/protocol.ts";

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
