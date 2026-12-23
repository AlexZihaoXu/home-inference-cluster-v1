// The list of sessions, put together from what the server tells. No React here, so it can be tested with bun test.

import type { Row } from "./types";

/** One without a name goes by its folder, as in pi's status line. */
const nameOf = (r: Row) => r.name || /[^\\/~]+(?=[\\/]*$)/.exec(r.folder ?? "")?.[0] || "Untitled session";
/** Only what is known is asked of a row; the rest of it may be missing. */
const sound = (r: Row): Row => ({ ...r, name: nameOf(r), folder: r.folder || "", device: { ...r.device, id: r.device?.id ?? "", name: r.device?.name || "Computer" } });

export function change(name: string, data: unknown, old: Row[] | null): Row[] | null {
  const d = data as { rows?: Row[]; row?: Row; id?: string };
  if (name === "rows") return (d.rows ?? []).map(sound);
  if (name === "removed") return old?.filter((r) => r.id !== d.id) ?? null;
  if (name !== "row" || !d.row) return old;
  const row = sound(d.row);
  return !old ? old : old.some((r) => r.id === row.id) ? old.map((r) => (r.id === row.id ? row : r)) : [...old, row];
}

export interface Computer { id: string; name: string; os: string; live: boolean; new: boolean; rows: Row[] }
/** By computer: those with live sessions first, then by name. In each, the live ones keep their order and the others follow, the last seen first. */
export function byComputer(list: readonly Row[]): Computer[] {
  const all = new Map<string, Computer>();
  for (const r of list) {
    const c = all.get(r.device.id) ?? { id: r.device.id, name: r.device.name, os: r.device.os ?? "", live: false, new: false, rows: [] };
    if (r.live) [c.live, c.name] = [true, r.device.name];
    c.new ||= r.device.new === true;
    c.rows.push(r);
    all.set(r.device.id, c);
  }
  for (const c of all.values()) c.rows.sort((a, b) => Number(b.live) - Number(a.live) || (a.live ? 0 : b.seenAt - a.seenAt));
  return [...all.values()].sort((a, b) => Number(b.live) - Number(a.live) || a.name.localeCompare(b.name));
}
