// The person's answer to a question of the model (tools.ts). It's a message like any other: its text is all that the model gets,
// so it can be edited, branched off and deleted like the others. `messages.answer` only says how to show it, and what it answers.
//
// Where someone is stands in that text and nowhere else: not in a log, an error or a number that is kept. It goes with the chat.

import { HttpError } from "../http.ts";
import type { MessageRow } from "../db.ts";
import { nameOf, nearestTown } from "../places/places.ts";
import { type AskView, parseSteps } from "../steps.ts";

export interface Answer {
  /** The call that asked. */
  step: string;
  /** A choice, own words; the location, a town instead of it, or No. */
  kind: "choice" | "words" | "place" | "town" | "no";
  /** Which one, from 0. */
  choice?: number;
  /** place: the town it's near. */
  near?: string;
  /** place: not rounded. */
  exact?: true;
  /** place: allowed for all of this chat, and so maybe given without a question. */
  always?: true;
}
/** What a chat may be told without asking. */
export type Allowed = "near" | "exact";

/** The question of a finished reply, if it ended with one. */
export function questionOf(m: Pick<MessageRow, "role" | "steps">): { step: string; view: AskView } | null {
  const last = m.role === "assistant" ? parseSteps(m.steps)?.turns.at(-1)?.results.find((r) => r.view?.kind === "ask") : undefined;
  return last ? { step: last.id, view: last.view as AskView } : null;
}
/** For a chat's title. */
export const askedIn = (m: Pick<MessageRow, "role" | "steps">) => {
  const v = questionOf(m)?.view;
  return v?.question ?? v?.reason ?? "";
};

export function parseAnswer(json: string | null): Answer | null {
  return json ? (JSON.parse(json) as Answer) : null;
}
/** Whether the message says where someone is. */
export const saysWhere = (m: Pick<MessageRow, "answer">) => ["place", "town"].includes(parseAnswer(m.answer)?.kind ?? "");

const NO = "I don't want to share my location.";
const round = (v: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
/** "20 m", "3 km": no more digits than it's worth. */
const far = (m: number) => (m < 950 ? `${Math.max(1, Number(m.toPrecision(1)))} m` : `${Number((m / 1000).toPrecision(m < 9500 ? 1 : 2))} km`);

/** Coordinates as the model gets them. The page rounds before it sends them; here once more, whatever came. */
export function placeText(at: { lat: number; lon: number; accuracy: number }, exact: boolean): { text: string; near: string } {
  const digits = exact ? 5 : 2;
  const [lat, lon] = [round(at.lat, digits), round(at.lon, digits)];
  const { town, km } = nearestTown({ lat, lon });
  const off = km > 40;
  return {
    near: off ? `${far(km * 1000)} from ${town.name}` : `near ${town.name}`,
    text: `My location: ${off ? `about ${far(km * 1000)} from` : "near"} ${nameOf(town)}. Coordinates: ${lat.toFixed(digits)}, ${lon.toFixed(digits)} (${exact ? "" : "rounded, "}accurate to about ${far(exact ? at.accuracy : Math.max(1000, at.accuracy))}).`,
  };
}

const OLD = "This question isn't open any more.";

/** The answer in a request to send a message, checked against the reply before it. `allowed`: what the chat may be told by now;
 * `allow`: what it may be told from now on, if that changes. */
export function readAnswer(raw: unknown, words: string, before: MessageRow | null, allowed: Allowed | null): { text: string; answer: Answer; allow?: Allowed | null } {
  const a = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const q = before && questionOf(before);
  if (!q || q.step !== a.step) throw new HttpError(409, OLD);
  const step = q.step;
  if (q.view.about === "choice") {
    if (a.choice === undefined) return { text: words, answer: { step, kind: "words" } };
    const choice = typeof a.choice === "number" ? q.view.choices?.[a.choice] : undefined;
    if (choice === undefined) throw new HttpError(400, "There is no such choice.");
    return { text: choice, answer: { step, kind: "choice", choice: Number(a.choice) } };
  }
  if (a.no === true) return { text: NO, answer: { step, kind: "no" }, allow: null };
  if (a.location === undefined) return { text: words, answer: { step, kind: "town" } };
  const l = (typeof a.location === "object" && a.location !== null ? a.location : {}) as Record<string, unknown>;
  const [lat, lon, accuracy] = [l.lat, l.lon, l.accuracy].map((v) => (typeof v === "number" && Number.isFinite(v) ? v : NaN)) as [number, number, number];
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) throw new HttpError(400, "That isn't a place on the map.");
  // Without a tap: only while the chat has the permission, and only as exact as that is.
  if (a.by === "chat" && !allowed) throw new HttpError(409, "Your location isn't shared by itself in this chat any more.");
  const exact = l.exact === true && (a.by !== "chat" || allowed === "exact");
  const { text, near } = placeText({ lat, lon, accuracy: accuracy >= 0 ? accuracy : 1000 }, exact);
  const always = a.by === "chat" || a.by === "always";
  return { text, answer: { step, kind: "place", near, ...(exact ? { exact: true } : {}), ...(always ? { always: true } : {}) }, ...(a.by === "always" ? { allow: exact ? "exact" : "near" } : {}) };
}
