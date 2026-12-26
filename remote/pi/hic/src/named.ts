// The mark of a session that was shared, in its name: "Shop (remote 01234567-89ab)". pi's list of sessions (pi -r, /resume) is drawn before packages are
// loaded and shows only the name, so that's where it has to be. `pi --session` takes the id. Everywhere else, HIC too, the name is shown without it.

import { oneLine } from "./protocol.ts";

const MARK = / ?\(remote [0-9a-f]{8}(?:-[0-9a-f]{4})?\)$/;
/** One without a name gets its first words, as in pi's list. This behind them says that they aren't a name; a name that was cut is longer. */
const WORDS = "\u2026", MOST = 60;

/** The name that a person gave it, or "". */
export function cleanName(name: string | undefined): string {
  const bare = (name ?? "").replace(MARK, "");
  return bare === name || !bare.endsWith(WORDS) || bare.length > MOST + 1 ? bare : "";
}
/** The name with the mark. `first`: what the session began with; without that and a name there is nothing to call it yet. */
export function remoteName(name: string | undefined, id: string, first: () => string): string | undefined {
  const words = cleanName(name) || (() => { const w = oneLine(first(), MOST).replace(/\u2026$/, ""); return w && `${w}${WORDS}`; })();
  return words ? `${words} (remote ${id.slice(0, 13)})` : undefined;
}
/** The first message of the person. */
export function firstWords(entries: readonly unknown[]): string {
  for (const e of entries as { message?: { role?: string; content?: string | { type: string; text?: string }[] } }[]) {
    if (e.message?.role !== "user") continue;
    const { content } = e.message;
    return typeof content === "string" ? content : (content ?? []).map((c) => (c.type === "text" ? c.text ?? "" : "")).join(" ");
  }
  return "";
}
