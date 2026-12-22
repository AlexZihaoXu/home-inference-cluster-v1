// The order of the people in the admin's ranking.

import type { PersonUsage } from "@/lib/api";

export const SORTS = ["tokens", "name", "value", "last"] as const;
export type Sort = (typeof SORTS)[number];
export interface Order { by: Sort; reversed: boolean }

/** In the address: "tokens", or "-tokens" the other way round. */
export function orderIn(raw: string | null): Order {
  const by = SORTS.find((s) => s === raw?.replace(/^-/, ""));
  return by ? { by, reversed: raw!.startsWith("-") } : { by: "tokens", reversed: false };
}
export const orderText = (o: Order) => (o.by === "tokens" && !o.reversed ? undefined : `${o.reversed ? "-" : ""}${o.by}`);

type Row = Pick<PersonUsage, "name" | "email" | "tokens" | "value" | "lastUse">;
const byName = (a: Row, b: Row) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || (a.email < b.email ? -1 : 1);
/** The most, the newest or the first letter first. */
const FIRST: Record<Sort, (a: Row, b: Row) => number> = {
  tokens: (a, b) => b.tokens - a.tokens,
  name: byName,
  value: (a, b) => (b.value.usd ?? -1) - (a.value.usd ?? -1),
  last: (a, b) => (b.lastUse ?? 0) - (a.lastUse ?? 0),
};

/** Who has used something in the period, in order, and apart from them who hasn't, by name. */
export function ranked<T extends Row>(people: readonly T[], o: Order, search = ""): { used: T[]; unused: T[] } {
  const q = search.trim().toLowerCase();
  const found = people.filter((p) => !q || p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q));
  const compare = (a: T, b: T) => (o.reversed ? -1 : 1) * FIRST[o.by](a, b) || byName(a, b);
  return { used: found.filter((p) => p.tokens > 0).sort(compare), unused: found.filter((p) => p.tokens === 0).sort(byName) };
}
