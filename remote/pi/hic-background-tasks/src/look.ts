// What people see in the terminal of commands in the background. The words that all parts share: hic-core/src/look.ts.

import type { Ran } from "../../hic-core/src/hub.ts";
import { dim, muted, notNow, part, type Block, type Part } from "../../hic-core/src/look.ts";
import type { Monitor, Told } from "./monitor.ts";
import type { Program } from "./programs.ts";
import { clock, lookedAt, short, span, type MonitorNews, type News } from "./tell.ts";

export * from "../../hic-core/src/look.ts";

const markOf = (p: Program): Part => (p.ended === undefined ? part("success", "●") : p.why === "stopped" || p.why === "closed" ? part("muted", "○") : p.why === "exit" && p.code === 0 ? part("success", "✓") : part("error", "✗"));
/** How it is or how it ended, for people. */
export function stateOf(p: Program, now = Date.now()): string {
  const after = span((p.ended ?? now) - p.started);
  if (p.stopping) return "Stopping…";
  if (p.ended === undefined) return `Running for ${after}, ${p.wrote ? `last output ${span(now - p.wrote)} ago` : "no output yet"}${p.how === "left" ? ", left behind by a command" : ""}${p.watched ? ", pi watches it" : ""}`;
  switch (p.why) {
    case "stopped": case "closed": return `Stopped after ${after}`;
    case "time": return `Ended after ${after}, its time was up`;
    case "failed": return "Couldn't be started";
    default: return p.code === 0 ? `Done after ${after}` : `Failed after ${after}, exit code ${p.code}`;
  }
}
/** Two rows of the list: the arrow in the first column, the mark in the third. */
export const programRow = (p: Program, chosen: boolean, room: number, more = ""): Part[][] => [
  [part("accent", chosen ? "→ " : "  "), markOf(p), part("muted", ` ${p.id.padEnd(5)} `), part(chosen ? "accent" : "text", short(p.command, room))],
  [part("muted", `${" ".repeat(10)}${more ? short(`${stateOf(p)}, ${more}`, Math.max(room, 40)) : stateOf(p)}`)],
];
/** How its looks go: "looks at it now as a3", "last look 12:10: nothing new". */
export const looksOf = (m: Monitor, helper: string | undefined): string => (helper ? `looks at it now as ${helper}` : m.looked ? `last look ${clock(m.looked.at)}: ${m.looked.line}` : "");
export const lookEnd = (r: Ran): string => (r.end === "nothing" ? "nothing new" : short(r.end === "failed" ? `failed, ${r.report}` : r.report.replace(/\s+/g, " "), 200));
/** A monitor on a command that has a row of its own. */
export const monitorRow = (m: Monitor, helper: string | undefined, chosen: boolean, room: number, now = Date.now()): Part[][] => [
  [part("accent", chosen ? "→ " : "  "), part("success", "●"), part("muted", ` ${m.id.padEnd(5)} `), part(chosen ? "accent" : "text", short(`monitor of ${m.p.id}: "${m.pattern}"`, room))],
  [part("muted", `${" ".repeat(10)}${short([monitorNow(m, now), looksOf(m, helper)].filter(Boolean).join(", "), room)}`)],
];
const monitorNow = (m: Monitor, now: number) => `${m.total.toLocaleString("en-US")} ${m.total === 1 ? "line" : "lines"}, ${m.until ? `${span(m.until - now)} left` : "no end"}`;
export const oneMonitor = (m: Monitor, helper: string | undefined): Block => [{ mark: part("success", "●"), parts: [part("muted", `${m.id}  `), part("text", short(lookedAt(m)), true)] }, muted([monitorNow(m, Date.now()), looksOf(m, helper)].filter(Boolean).join(", ")), dim(m.file)];
export const monitorText = (m: Monitor): string => [
  `Watches ${m.p.id}: ${m.p.command}`, `For: ${m.pattern}`, "", m.where === "branch" ? "A branch of the conversation looks at new lines first" : m.where === "fresh" ? "A new agent looks at new lines first" : "pi gets each new line",
  ...(m.looks ? [`${m.looks} ${m.looks === 1 ? "look" : "looks"} so far`] : []), ...(m.prompt ? ["", `What counts: ${m.prompt}`] : []), ...(m.looked ? ["", `Last look ${clock(m.looked.at)}: ${m.looked.line}`] : []), ...(m.note ? ["", `Note for the next look: ${m.note}`] : []),
].join("\n");
/** Renewed by each look that found nothing: the only thing that is seen of it. */
export const quiet = (m: Monitor, at: number): Part[] => [part("dim", `${m.id}: nothing new at ${clock(at)}`)];
export const lookSaid = (m: Monitor, end: "report" | "merge", report: string): string => `✓ ${m.id}, monitor${m.own ? "" : ` of ${m.p.id}`}: ${end === "merge" ? "its steps were added, " : ""}${short(report.replace(/\s+/g, " "))}`;
export const monitorStopped = (m: Monitor): string => `○ ${m.id}, monitor of ${m.p.id}: stopped`;
export const oneProgram = (p: Program, up: number, room = 60): Block => [{ mark: markOf(p), parts: [part("muted", `${p.id}  `), part("text", short(p.command, Math.max(8, room - 8)), true)] }, muted(up > 0 ? `${up} lines before the end` : stateOf(p)), dim(p.log)];
/** In the result of bash, while it's folded: what the model reads there is long. */
export function movedLine(p: Program): string {
  if (p.how === "late") return `○ Still running after ${span(p.moved! - p.started)}, so it goes on in the background as ${p.id} (/ps)`;
  if (p.how === "message") return `○ Goes on in the background as ${p.id}, so that pi reads your message (/ps)`;
  return p.seen ? `● Runs in the background as ${p.id} (/ps): ${p.seen}` : `● Runs in the background as ${p.id} (/ps)`;
}
/** In the conversation, one line for each. */
export function newsLine(what: News, p: Program): string {
  const which = `${p.id}, ${short(p.command, 60)}`;
  if (what === "seen") return `● ${which}: ${p.seen}`;
  if (what === "silent") return `○ ${which}: running, but silent`;
  if (what === "slow") return `○ ${which}: "${short(p.watch!, 40)}" isn't looked for any more, it takes too long`;
  return `${markOf(p).text} ${which}: ${stateOf(p).replace(/^./, (l) => l.toLowerCase())}`;
}
/** What a monitor has: the last of its lines, as each may be long. */
export function monitorLines(what: MonitorNews, m: Monitor, t: Told): string[] {
  if (what === "expired") return [`○ ${m.id}, monitor of ${m.p.id}: its time is up`];
  if (what !== "lines") return [`○ ${m.id}, monitor${m.own ? "" : ` of ${m.p.id}`}: ended, as ${what === "slow" ? "its pattern takes too long" : "it sent too much"}`];
  const more = t.n - Math.min(t.lines.length, 3);
  return [...(more > 0 ? [`● ${m.id}: ${more.toLocaleString("en-US")} more ${more === 1 ? "line" : "lines"} and`] : []), ...t.lines.slice(-3).map((l) => `● ${m.id}: ${short(l)}`)];
}
export const watchingLine = (m: Monitor): string => `● ${m.id} watches ${m.own ? "" : `${m.p.id} `}for ${m.pattern ? `"${short(m.pattern, 60)}"` : "each line"} (/ps)`;
export const closedLines = (all: readonly { id: string; command: string }[]): string[] => all.map((p) => `○ ${p.id}, ${short(p.command, 60)}: stopped when pi closed`);
export const otherBash = (): Block => [notNow("Commands in the background are off"), muted("Another package has brought its own bash. HIC leaves it as it is")];
