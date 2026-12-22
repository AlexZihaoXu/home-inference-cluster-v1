// What a category is called, its colour and its place in the stacks.

import type { UsageCategory } from "@/lib/api";

export const nameOf = (c: Pick<UsageCategory, "kind" | "name" | "id">) => (c.kind === "chat" ? "Chat" : c.kind === "title" ? "Chat titles" : (c.name ?? "API keys"));

// The widgets' series colours, whose order was checked for colour-blind readers (widgets/widgets.css).
const CHAT = "var(--wg-s1)";
const TITLE = "var(--wg-s2)";
const KEYS = ["var(--wg-s3)", "var(--wg-s4)", "var(--wg-s5)", "var(--wg-s6)"];
/** Further keys share one: a made-up colour couldn't be told from the others. */
const MORE_KEYS = "var(--wg-quiet)";

/** A key keeps its colour while the page is open, whatever the period shows. */
const colourOfKey = new Map<string, string>();
export function colourOf(c: Pick<UsageCategory, "kind" | "id">): string {
  if (c.kind !== "key") return c.kind === "chat" ? CHAT : TITLE;
  let colour = colourOfKey.get(c.id);
  if (!colour) colourOfKey.set(c.id, (colour = KEYS[colourOfKey.size] ?? MORE_KEYS));
  return colour;
}

const ORDER = { chat: 0, title: 1, key: 2 };
/** From the bottom of a column to its top: always the same, whichever is larger. */
export const stacked = <T extends Pick<UsageCategory, "kind" | "id">>(list: readonly T[]): T[] =>
  [...list].sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (a.id < b.id ? -1 : 1));
