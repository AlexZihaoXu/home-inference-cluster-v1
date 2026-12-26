// The model asks the person something (INF-38): a question with choices, or where they are. Either one ends the reply: the page
// shows the question from the step, and the answer is the next message (answers.ts). So nothing waits here, no reply is open
// meanwhile, and a restart loses nothing. Only for the web chat: elsewhere nobody would see the card.

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { AskView } from "../steps.ts";

export const ASK_TOOL = "ask_user";
export const LOCATION_TOOL = "ask_location";
export const ASK_LIMITS = { question: 300, choices: 4, choice: 80, reason: 120 };

/** What a call after the question gets (llm.ts). */
export const AFTER_QUESTION = "Not run: your question to the user ended the reply. One question at a time, and nothing after it.";
const SHOWN = "The user sees it now, and your reply ends here. What they write next is the answer, or something else if they'd rather not answer.";

/** One line, without what can't be seen. */
const line = (v: unknown) => (typeof v === "string" ? v.replace(/[\p{C}\s]+/gu, " ").trim() : "");

function read(name: string, params: Record<string, unknown>): AskView {
  if (name === LOCATION_TOOL) {
    const reason = line(params.reason);
    if (!reason) throw new Error("reason is required: a few words on what you need it for.");
    if (reason.length > ASK_LIMITS.reason) throw new Error(`reason is too long: a few words, at most ${ASK_LIMITS.reason} characters.`);
    return { kind: "ask", about: "location", reason };
  }
  const question = line(params.question);
  if (!question) throw new Error("question is required.");
  if (question.length > ASK_LIMITS.question) throw new Error(`question is too long: at most ${ASK_LIMITS.question} characters.`);
  const choices = [...new Set((Array.isArray(params.choices) ? params.choices : []).map(line).filter(Boolean))];
  if (choices.length < 2 || choices.length > ASK_LIMITS.choices) throw new Error(`choices: 2 to ${ASK_LIMITS.choices} different ones. For a question without choices, ask in your text instead.`);
  if (choices.some((c) => c.length > ASK_LIMITS.choice)) throw new Error(`A choice is too long: a few words, at most ${ASK_LIMITS.choice} characters.`);
  return { kind: "ask", about: "choice", question, choices };
}

export function makeAskTools(): AgentTool[] {
  /** `ends`: the reply is over with this (llm.ts). */
  type Details = { view?: AskView; ends?: true };
  const run = (name: string) => async (_id: string, params: unknown): Promise<AgentToolResult<Details>> => {
    try {
      return { content: [{ type: "text", text: SHOWN }], details: { view: read(name, params as Record<string, unknown>), ends: true } };
    } catch (err) {
      return { content: [{ type: "text", text: (err as Error).message }], details: {}, isError: true } as AgentToolResult<Details>;
    }
  };
  return [
    {
      name: ASK_TOOL, label: "Ask the user", executionMode: "sequential",
      description: "Ask the user one question, with 2 to 4 choices to tap. They can always write their own answer instead, so no choice like \"Other\". Only when your answer really depends on something only they know. Not to confirm what they said, and not for what you can look up or sensibly assume. It ends your reply; their answer is the next message.",
      parameters: { type: "object", required: ["question", "choices"], properties: {
        question: { type: "string", description: "One short question" },
        choices: { type: "array", items: { type: "string" }, description: "2 to 4 answers of a few words each, clearly different" },
      } },
      execute: run(ASK_TOOL),
    },
    {
      name: LOCATION_TOOL, label: "Ask for the location", executionMode: "sequential",
      description: "Ask the user where they are. They see your reason and choose; most share only the area (about 1 km). You get the nearest town and the coordinates as the next message. Only when the answer depends on where they are now and this chat doesn't say it. It ends your reply.",
      parameters: { type: "object", required: ["reason"], properties: { reason: { type: "string", description: "What for, in a few words, such as \"To find pharmacies near you\"" } } },
      execute: run(LOCATION_TOOL),
    },
  ];
}
