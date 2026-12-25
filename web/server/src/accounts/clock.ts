// What time it is for the person, told to the model: in front of a message, where the last such note in the chat is a few minutes
// old. People never see it. It's kept with the reply that was asked for then (messages.clock), so that a chat reads the same
// each time it's sent, and a node still knows all that came before.

import type { MessageRow } from "../db.ts";
import { HttpError } from "../http.ts";

export interface Clock { at: number; tz: string }

/** A new note only when the last one is this old. */
export const CLOCK_EVERY_MS = 5 * 60_000;

const isZone = (v: unknown): v is string => {
  try {
    return typeof v === "string" && v.length > 0 && v.length <= 64 && !!new Intl.DateTimeFormat("en-US", { timeZone: v });
  } catch {
    return false;
  }
};

/** A time zone as someone set it; null, or nothing: their device's. */
export function readZone(v: unknown): string | null {
  const name = typeof v === "string" ? v.trim() : v;
  if (name === null || name === "") return null;
  if (!isZone(name)) throw new HttpError(400, "This time zone isn't known. Use one like America/New_York.", "timeZone");
  return name;
}

function parseClock(s: string | null): Clock | null {
  const c = s ? (JSON.parse(s) as Clock) : null;
  return c && isZone(c.tz) ? c : null;
}

/** The note for a new reply after `path`; null: the last one still does. `own`: the zone they set, `device`: what the browser says. */
export function clockFor(path: ReadonlyArray<Pick<MessageRow, "clock">>, own: string | null, device: unknown, now = Date.now()): string | null {
  const tz = isZone(own) ? own : isZone(device) ? device : "UTC";
  const last = parseClock(path.findLast((m) => m.clock)?.clock ?? null);
  // (Before the last one: this server's clock was set back.)
  return last && last.tz === tz && now >= last.at && now - last.at < CLOCK_EVERY_MS ? null : JSON.stringify({ at: now, tz } satisfies Clock);
}

/** In front of the message; "" without a note. */
export function clockNote(clock: string | null): string {
  const c = parseClock(clock);
  if (!c) return "";
  const text = new Intl.DateTimeFormat("en-US", { timeZone: c.tz, weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "longOffset" }).format(c.at);
  return `<system-note>\nThe user's local time: ${text.replace(/\s+/g, " ")}, time zone ${c.tz}.\n</system-note>\n\n`;
}

/** For the system prompt. */
export const CLOCK_PROMPT =
  "A <system-note> in front of a message comes from the app, not from the user, who can't see it. It gives the time for the user when they wrote; the last one counts. Use it for anything about dates and times, and don't bring it up otherwise.";
