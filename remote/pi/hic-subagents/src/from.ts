// Who wrote a message to a subagent: the first line of each says so, which only we write. What stands below it is the message, and can't pass for such a line.

import type { Told } from "./helpers.ts";

const LINE = /^\[(?:Message from the (user|main agent)|Go on)\b[^\n]*\](?:\n|$)/;
/** What looks like our line, in any way that a model could take for it. */
const LIKE = /^(?=[^\S\n]*[[［【(][^\S\n]*(?:message\s+from\s+the\s+(?:user|main\s+agent)|go\s+on)\b)/gimu;
/** Behind a step that was ended for it. */
const CUT = " Your last step was cut off, so that you read this now. What it did until then stays done: look at that before you do it again.";

/** `cut`: its step was ended for this one. */
export const signed = (t: Pick<Told, "text" | "from">, cut = false): string => `[Message from the ${t.from === "model" ? "main agent" : "user"}${cut ? `.${CUT}` : ""}]\n${t.text.replace(LIKE, "> ")}`;
/** It had read the message in the same moment, but not answered it. */
export const goOn = (): string => `[Go on.${CUT}]`;
/** A message without that line, and who wrote it. `by` is undefined if it's not from anybody. */
export function unsigned(text: string): { text: string; by?: "user" | "agent" } {
  const m = LINE.exec(text);
  return m ? { text: text.slice(m[0].length), ...(m[1] ? { by: m[1] === "user" ? "user" as const : "agent" as const } : {}) } : { text, by: "agent" };
}
