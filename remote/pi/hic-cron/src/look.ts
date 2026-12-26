// What people see in the terminal of scheduled jobs. The words that all parts share: hic/src/look.ts.

import { dim, many, muted, part, row, text, type Block, type Part } from "../../hic/src/look.ts";
import { oneLine } from "../../hic/src/protocol.ts";
import { short, span } from "../../hic/src/tell.ts";
import type { End, Job } from "./jobs.ts";
import { clock, words } from "./times.ts";

export * from "../../hic/src/look.ts";

export const needsHelpers = (): string => "hic-cron is off: it needs the package hic-agents in the same version. Run HIC's setup command again and choose Helpers too";
export const goOn = (n: number): string => `${many(n, "scheduled job goes", "scheduled jobs go")} on in this session (/ps)`;
/** Renewed by each run that found nothing: the only thing that is seen of it. */
export const quiet = (j: Job, at: number): Part[] => [part("dim", `${oneLine(j.name, 40)}: nothing new at ${clock(at)}`)];
export const jobSaid = (j: Job, end: End, line: string): string => `${end === "failed" ? "✗" : "✓"} ${j.id}, ${oneLine(j.name, 60)}: ${end === "failed" ? "failed, " : end === "merge" ? "its steps were added, " : ""}${oneLine(line, 200)}`;

const mark = (j: Job, running: boolean): Part => (running ? part("success", "●") : j.last?.end === "failed" ? part("error", "✗") : j.over ? part("success", "✓") : part("muted", "○"));
const now = (j: Job, helper: string | undefined, running: boolean, at: number) => (running ? (helper ? `Runs now as ${helper}` : "Runs now") : j.over ? "Over" : `Next run in ${span(j.next! - at)}`);
const counted = (j: Job) => (j.most === undefined ? many(j.runs, "run") : `${j.runs} of ${many(j.most, "run")}`);
/** Two rows in /ps, as the others have them. */
export const jobRow = (j: Job, o: { helper: string | undefined; running: boolean; at: number }, chosen: boolean, room: number): Part[][] => [
  [part("accent", chosen ? "→ " : "  "), mark(j, o.running), part("muted", ` ${j.id.padEnd(5)} `), part(chosen ? "accent" : "text", oneLine(j.name, room))],
  [part("muted", `${" ".repeat(10)}${short([now(j, o.helper, o.running, o.at), words(j.when), ...(j.last ? [`last: ${j.last.line}`] : [])].join(", "), room)}`)],
];
export const oneJob = (j: Job, o: { helper: string | undefined; running: boolean; at: number }): Block => [{ mark: mark(j, o.running), parts: [part("muted", `${j.id}  `), part("text", j.name, true)] }, muted(`${now(j, o.helper, o.running, o.at)}, ${words(j.when)}, ${counted(j)}`)];
export const jobText = (j: Job): string => [
  ...(j.last ? [`Last run ${clock(j.last.at)}: ${j.last.line}`, ""] : []), `Prompt: ${j.prompt}`, "", `Runs ${j.where === "branch" ? "in a branch of the conversation" : "with a new agent"}`,
  ...(j.script ? ["", `Script first: ${j.script}`] : []), ...(j.note ? ["", `Note for the next run: ${j.note}`] : []),
].join("\n");

// ---- the steps of the three tools ----

export function call(name: string, a: Record<string, unknown>): Block {
  const said = name === "schedule" ? `${oneLine(a.action, 20)} ${oneLine(a.name, 60) || oneLine(a.id, 20)}`.trim() : name === "job_decide" ? oneLine(a.end, 20) : "";
  return [row(part("text", name, true), ...(said ? [part("text", ` ${said}`)] : []))];
}
export const result = (said: string, open: boolean): Block => { const all = said.split("\n"); return (open ? all : all.slice(0, 2)).map((l) => (open ? (l ? text(l) : null) : dim(oneLine(l, 200)))); };
