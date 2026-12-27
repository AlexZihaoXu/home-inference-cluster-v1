// How long one reply may go on with tools: until the model's room for the chat gets short, not until a number of calls. A long
// piece of work (many pages to read, then a file to build) needs a hundred of them; what ends it is that everything read has to
// fit. The number is only there for a model that goes round in circles.

import { TOOL_LIMIT_TEXT } from "./steps.ts";

export const MAX_TOOL_CALLS = 200;
/** This much of the room is for work; the rest is for the answer, and for what the person writes next. */
const FOR_WORK = 0.8;
/** Turns after the first refused call, in case the model doesn't listen. */
const AFTER_END = 3;
/** Characters to a token, rather too few than too many: text of pages has about 4, code and other scripts have less. */
const CHARS = 3;

export class ToolBudget {
  private calls = 0;
  /** Tokens of the chat as the node counted them, and characters of results since then. */
  private tokens = 0;
  private added = 0;
  private late = 0;
  private over = false;

  /** `room`: the most tokens a chat with this model can have. */
  constructor(private readonly room: number, private readonly most = MAX_TOOL_CALLS) {}

  /** Before each call: null when it may run, else what the model is told. */
  refuse(): string | null {
    this.calls++;
    const full = this.tokens + this.added / CHARS > this.room * FOR_WORK;
    if (!full && this.calls <= this.most) return null;
    this.over = true;
    return `${TOOL_LIMIT_TEXT} (${full ? "this chat has little room left" : `${this.most} calls in one reply`}). Answer now with what you have, and say what is still missing.`;
  }
  result(characters: number) {
    this.added += characters;
  }
  /** A turn of the model has ended; `tokens`: what the chat had with it. True: the reply has to end here. */
  turn(tokens: number): boolean {
    if (tokens > 0) [this.tokens, this.added] = [tokens, 0];
    return this.over && ++this.late > AFTER_END;
  }
}
