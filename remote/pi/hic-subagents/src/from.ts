// Who wrote a message to a subagent: the first line of each says so, which only we write. What stands below it is the message, and can't pass for such a line.

import { oneLine } from "../../hic-core/src/protocol.ts";
import type { Told } from "./helpers.ts";

const LINE = /^\[(?:Message from (?:the (user|main agent)|subagent (a\d+))|(Automatic notice)|Go on)\b[^\n]*\](?:\n|$)/;
/** What looks like our line, in any way that a model could take for it. */
const LIKE = /^(?=[^\S\n]*[[［【(][^\S\n]*(?:message\s+from\s+(?:the\s+)?(?:user|main\s+agent|sub-?agent)|automatic\s+notice|go\s+on)\b)/gimu;
/** Behind a step that was ended for it. */
const CUT = " Your last step was cut off, so that you read this now. What it did until then stays done: look at that before you do it again.";

const who = (t: Pick<Told, "from" | "by">): string => (t.from === "notice" ? "Automatic notice" : t.from === "helper" ? `Message from subagent ${t.by}` : `Message from the ${t.from === "model" ? "main agent" : "user"}`);
/** What it is to whoever reads it: a question, or the reply to one of theirs. */
const what = (t: Pick<Told, "asks" | "re">): string => (t.asks ? `Question ${t.asks}: it needs your reply. Give it with the tool message: reply_to "${t.asks}", and text.` : t.re ? `It's the reply to your question ${t.re.id}: "${oneLine(t.re.text, 100)}". Go on with your task. Your last message must have all of your answer.` : "");
/** `cut`: its step was ended for this one. */
export const signed = (t: Pick<Told, "text" | "from" | "by" | "asks" | "re">, cut = false): string => {
  const more = `${what(t) && ` ${what(t)}`}${cut ? CUT : ""}`;
  return `[${who(t)}${more && `.${more}`}]\n${t.text.replace(LIKE, "> ")}`;
};
/** It had read the message in the same moment, but not answered it. */
export const goOn = (): string => `[Go on.${CUT}]`;
/** A message without that line, and who wrote it. `by` is undefined if it's not from anybody. `who`: which subagent. `asks`: it needs a reply. */
export function unsigned(text: string): { text: string; by?: "user" | "agent"; who?: string; asks?: true; notice?: true } {
  const m = LINE.exec(text);
  if (!m) return { text, by: "agent" };
  return { text: text.slice(m[0].length), ...(m[1] === "user" ? { by: "user" as const } : m[1] || m[2] ? { by: "agent" as const } : {}), ...(m[2] ? { who: m[2] } : {}), ...(/^\[Message from [^.]*\. Question q\d+: /.test(m[0]) ? { asks: true as const } : {}), ...(m[3] ? { notice: true as const } : {}) };
}
