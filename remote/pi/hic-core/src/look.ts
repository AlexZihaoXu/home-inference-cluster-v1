// The texts people see in the terminal, and how they're laid out: docs/remote-sessions.md, "How it looks in a terminal". Pure: a
// block is a list of rows with roles instead of colors; view.ts gives them pi's theme, remove.mjs plain text. Those of a part are in its own look.ts.

import type { Plan } from "./remove.ts";
import { AT_ONCE } from "./computer.ts";
import type { Away } from "./outage.ts";
import { oneLine, type Load } from "./protocol.ts";
import { span } from "./tell.ts";

/** "orange" isn't one of pi's: view.ts knows it. */
export type Role = "accent" | "text" | "muted" | "dim" | "success" | "warning" | "orange" | "error";
export interface Part { text: string; role: Role; bold?: boolean }
/** A row: a mark in the first column or nothing, then its parts. With `name` it's a value in a table: names on the left. */
export interface Row { mark?: Part; name?: string; parts: Part[] }
/** null is an empty line. */
export type Block = (Row | null)[];

export const part = (role: Role, text: string, bold = false): Part => (bold ? { text, role, bold } : { text, role });
export const row = (...parts: Part[]): Row => ({ parts });
export const text = (s: string) => row(part("text", s)), muted = (s: string) => row(part("muted", s)), dim = (s: string) => row(part("dim", s));
export const title = (s: string) => row(part("text", s, true));
export const marked = (mark: Part, s: string): Row => ({ mark, parts: [part("text", s)] });
export const done = (s: string) => marked(part("success", "✓"), s);
export const failed = (s: string) => marked(part("error", "✗"), s);
export const notNow = (s: string) => marked(part("warning", "○"), s);
const named = (name: string, value: string, role: Role = "text"): Row => ({ name, parts: [part(role, value)] });

export const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

// ---- remote control: whether it's on, which session, how far HIC is ----

/** From here on a reply feels late. */
const FAR_MS = 300;
export interface Shared { up: boolean; gone: boolean; slow: boolean; ms: number | undefined; title: string; /** What is written, while it still moves to `ms`. */ shown?: number | undefined }
/** In pi's first line. Without a mark there, the words have the color. */
export function remote(s: Shared): { state: Part; title: string; behind: string } {
  const role: Role = s.up ? (s.slow || (s.ms ?? 0) >= FAR_MS ? "warning" : "success") : s.gone ? "error" : "warning";
  return { state: part(role, s.up ? "RC ON" : s.gone ? "RC OFFLINE" : "RC CONNECTING"), title: s.title, behind: !s.up ? "" : s.slow ? " (no answer)" : s.ms === undefined ? "" : ` (${Math.max(1, Math.round(s.shown ?? s.ms))}ms)` };
}
/** As a status like others. */
export function status(s: Shared): Part[] {
  const { state: { role, text }, title, behind } = remote(s);
  return [part(role, s.up ? "●" : "○"), part(role === "success" ? "muted" : role, ` ${text}`), part("dim", `: ${title}${behind}`)];
}

/** One for each slot of the server; more than so many are only counted. */
const SLOT = "▌", SLOTS = 8;
/** °C above which the heat is orange, and red. */
export const WARM = 85, HOT = 90;
/** Between two facts. */
const APART = part("dim", "  ");
/** Neighbours that look the same are one. */
const joined = (parts: readonly Part[]): Part[] => parts.reduce<Part[]>((all, p) => { const last = all.at(-1); if (last?.role === p.role) all[all.length - 1] = { ...last, text: last.text + p.text }; else all.push(p); return all; }, []);
/** At the right end of pi's first line: how the server is doing. Of the slots in use so many are red as requests take turns; the others are green, or yellow when no
 * slot is free. The first of these forms that has room is shown. */
export function server({ state, slots, requests, waiting = 0, speed, watts, temp }: Load): Part[][] {
  if (state) return [[part(state === "starting" ? "warning" : "error", `model ${state}`)]];
  // As wide from 1 to 999, so that nothing beside it moves.
  const pace = speed === undefined ? [] : [part("dim", `${String(speed).padStart(3)} tok/s`)], power = watts === undefined ? [] : [part("dim", `${String(watts).padStart(3)} W`)];
  const heat = temp === undefined ? [] : [part(temp > HOT ? "error" : temp > WARM ? "orange" : "dim", `${String(temp).padStart(2)}°C`)];
  const line = (facts: Part[], marks: Part[] = [], words = ""): Part[] => [...joined([...facts.flatMap((f, i) => (i > 0 ? [APART, f] : [f])), ...(facts.length > 0 && words ? [APART] : [])]), ...marks, ...(words ? [part("muted", `${marks.length > 0 ? " " : ""}${words}`)] : [])];
  // With less room first the speed goes, then the heat, then the power.
  const facts = [[...pace, ...power, ...heat], [...power, ...heat], power, []].filter((f, i, all) => i === 0 || f.length < all[i - 1]!.length);
  if (slots === undefined || requests === undefined) return facts.filter((f) => f.length > 0).map((f) => line(f));
  const used = Math.min(slots, requests), turns = Math.min(used, waiting), count = `${requests}/${slots}`;
  const row: [Role, number][] = [["error", turns], [requests < slots ? "success" : "warning", used - turns], ["dim", slots - used]];
  const marks = slots <= SLOTS ? row.filter(([, n]) => n > 0).map(([role, n]) => part(role, SLOT.repeat(n))) : [], all = facts[0]!;
  return [...(waiting > 0 ? [line(all, marks, `${count} slots (time slicing)`)] : []), line(all, marks, `${count} slots`), ...facts.map((f) => line(f, marks, count))];
}

// ---- /ps, and what runs ----

export const running = (n: number): Part[] => [part("muted", `${n} running`), part("dim", " (/ps)")];
/** Which there are, or can be here. */
export interface Can { commands: boolean; helpers: boolean; jobs?: boolean }
export const psTitle = ({ commands, helpers, jobs }: Can): Block => [title(jobs ? "Scheduled jobs, and what runs in the background" : !commands ? "Subagents in the background" : helpers ? "Subagents and commands in the background" : "Commands in the background")];
export const nothingRuns = ({ commands }: Can): Block => [...psTitle({ commands, helpers: false }), null, muted("Nothing was started in the background in this session.")];
/** What the two commands say about themselves. */
export const aboutPs = ({ commands, helpers, jobs }: Can): string => (jobs ? `${commands ? "Commands in the background, subagents" : "Subagents"}, workflows and scheduled jobs: see what they do, write to a subagent, stop them` : !helpers ? "Commands in the background: see what they write, stop them" : `${commands ? "Commands in the background, subagents" : "Subagents"} and workflows: see what they do, write to a subagent, stop them`);
export const aboutHic = (helpers: boolean): string => `HIC on this computer: remote control, ${helpers ? "how many subagents work at once, " : ""}remove`;
export const noOutput = (): Block => [muted("It has written nothing yet.")];
export const problem = (s: string): Block => [failed(s)];
/** A step of a tool that only the model reads: its name with a word or two, and what it gave. */
export const toolStep = (name: string, said: string): Block => [row(part("text", name, true), ...(said ? [part("text", ` ${said}`)] : []))];
export const toolResult = (said: string, open: boolean): Block => { const all = said.split("\n"); return (open ? all : all.slice(0, 2)).map((l) => (open ? (l ? text(l) : null) : dim(oneLine(l, 200)))); };
export const moreOf = (above: number, below: number): Block => [dim([above > 0 ? `${above} more above` : "", below > 0 ? `${below} more below` : ""].filter(Boolean).join(", "))];
export const keys = (all: readonly [string, string][]): Block => [row(...all.flatMap(([k, what], i) => [part("dim", `${i > 0 ? "  " : ""}${k}`), part("muted", ` ${what}`)]))];
export const writeTo = (id: string, when = "It reads it after the step it's at"): Block => [muted(`Message to ${id}. ${when}.`)];
export const notWritten = (id: string, why: string): string => (why === "many" ? `${id} hasn't read your last messages yet` : why === "full" ? "Too many subagents work or wait already, so nothing was sent" : `${id} isn't at work any more, so nothing was sent`);
/** Those lines with their marks in color. */
export const newsBlock = (said: readonly string[]): Block => said.map((l) => ({ mark: part(l[0] === "✗" ? "error" : l[0] === "○" ? "warning" : "success", l[0] ?? " "), parts: [part("muted", l.slice(2))] }));

// ---- above the editor, until the next message ----

/** `name`: whose key it is, so that a wrong one is noticed at once. */
export const sharing = (address: string, name: string): Block => [
  done(`This session is on HIC now${name ? `, for ${name}` : ""}`), ...(address ? [dim(address)] : []),
  muted("Whoever is signed in to HIC as you can use pi here"),
];
export const notReached = (): Block => [notNow("HIC can't be reached right now"), muted("The session shows there as soon as it can. Stop with /remote-control-off")];
export const stopped = (): Block => [done("Remote control is off for this session")];
export const stoppedThere = (): Block => [done("Remote control was turned off from HIC"), muted("Turn it on again with /remote-control")];
export const notShared = (): Block => [muted("Remote control isn't on for this session. Turn it on with /remote-control")];
export const otherPerson = (name: string): Block => [notNow(`Remote control is off for this session: the key in pi is ${name ? `${name}'s` : "someone else's"} now`), muted("To turn it on there, use /remote-control")];
export const removedElsewhere = (): Block => [done("HIC was removed from pi"), muted("Finish with /reload")];

// ---- what didn't work ----

export const notSetUp = (): Block => [failed("HIC isn't set up in this pi"), muted("Run the setup script from HIC, under Settings > API keys")];
export const noKey = (provider: string): Block => [failed(`There is no API key for ${provider}`), muted("Make one in HIC under Settings > API keys, then run the script there")];
export const otherServer = (provider: string): Block => [failed(`The key in pi is for another address than ${provider}`), muted("Nothing was sent. The setup script from HIC repairs it")];
export const cantWrite = (file: string, what = "Remote control"): Block => [failed(`${what} needs to write a file and can't`), dim(file)];
export function refused(code: string): Block {
  switch (code) {
    case "key": return [failed("HIC doesn't take this API key any more"), muted("Make a new one under Settings > API keys, then run the script there")];
    case "version": return [failed("This package is too old for HIC"), muted("The setup script from HIC updates it")];
    case "limit": return [failed("Remote control is on for too many sessions already"), muted("Turn it off in another one, then use /remote-control here")];
    case "busy": return [failed("Another pi has this session open, with remote control"), muted("To take it over here again, use /remote-control")];
    case "off": return stoppedThere();
    default: return [failed("HIC has no remote control right now"), muted("Try again later with /remote-control")];
  }
}

// ---- in the conversation, above a message or where a question was: it's part of what happened. The colon says that it's about
// what follows: pi puts an empty line between the two ----

export const fromHic = (): Block => [muted("From HIC:")];
export const commandFromHic = (command: string | undefined): Block => [row(part("muted", "From HIC: "), part("text", oneLine(command)))];
export const answeredThere = (answer: string | undefined): Block => [row(part("muted", `Answered from HIC${answer ? ": " : ""}`), ...(answer ? [part("text", answer)] : []))];
export const stoppedByHic = (): Block => [muted("Stopped from HIC")];
/** The one line for each time that HIC or the model was away, here and on the page. */
export function away({ why, state, ms = 0 }: Pick<Away, "why" | "state" | "ms">): string {
  if (state === "back") return `${why === "offline" ? "The model" : "HIC"} was back after ${span(Math.max(1000, ms))}`;
  if (why === "offline") return state === "waiting" ? "The model is offline, waiting…" : state === "over" ? "The model is offline" : "The model was offline";
  const is = why === "restarting" ? "HIC is restarting" : "HIC can't be reached";
  return state === "waiting" ? `${is}, waiting…` : state === "over" ? is : why === "restarting" ? "HIC was restarting" : "HIC couldn't be reached";
}

// ---- dialogs ----

export interface Choice<T extends string = string> { value: T; label: string }
export interface Dialog<T extends string = string> { body: Block; choices: Choice<T>[] }

export function hicDialog(s: { provider: string; shared: boolean; up: boolean; pages: number; ms: number | undefined; helpers?: number | undefined }): Dialog<"share" | "stop" | "helpers" | "remove"> {
  return {
    body: [
      title("HIC on this computer"), null,
      named("Server", `${s.provider}${s.up && s.ms !== undefined ? `, ${Math.max(1, Math.round(s.ms))} ms away` : ""}`),
      named("Remote control", !s.shared ? "off" : !s.up ? "on, not connected" : s.pages > 0 ? `on, ${many(s.pages, "viewer")}` : "on"),
      ...(s.helpers ? [named("Subagents", `${s.helpers} work at once`)] : []),
      ...(s.shared ? [null, muted("Whoever is signed in to HIC as you can use pi here.")] : []),
    ],
    choices: [s.shared ? { value: "stop", label: "Turn off remote control" } : { value: "share", label: "Turn on remote control for this session" }, ...(s.helpers ? [{ value: "helpers" as const, label: "Change how many subagents work at once" }] : []), { value: "remove", label: "Remove HIC from pi" }],
  };
}

export const helpersDialog = (now: number, most: number): Dialog => ({
  body: [title("How many subagents work at once?"), null, muted("The rest wait for their turn. With more at once, each one is slower."), muted("It counts for all sessions on this computer, and from now on.")],
  choices: Array.from({ length: most }, (_, i) => ({ value: `${i + 1}`, label: `${i + 1}${i + 1 === now ? " (now)" : i + 1 === AT_ONCE ? " (usual)" : ""}` })),
});
export const helpersSet = (n: number): Block => [done(`${n === 1 ? "1 subagent works" : `${n} subagents work`} at once now`), muted("Change it with /hic subagents")];
export const helpersNumber = (most: number): Block => [failed(`Choose a number from 1 to ${most}, such as /hic subagents 6`)];

export type RemoveChoice = "all" | "keep-copies" | "plugin" | "no";
/** What goes, a row for each file. */
export function goes(plan: Plan, only: "all" | "plugin" = "all"): Block {
  const rows: Block = plan.files.filter((f) => only === "all" || f.plugin).map((f) => named(f.short, `${(only === "all" ? f.what : f.plugin!).join(", ")}${f.byHand ? ", by hand as it has comments" : ""}`));
  rows.push(named(plan.folder.short, plan.folder.stays ? "stays, it isn't in pi's folder" : "the package itself"));
  const extras = plan.extras.length, [, where, name] = /^(.*)[\\/](.*)$/.exec(plan.extras[0]?.short ?? "") ?? [];
  if (extras > 0) rows.push(named(`${many(extras, "folder")} in ${where}`, extras === 1 ? `its extra, ${name}` : "its extras, hic-*"));
  // Copies are named, up to a few: they may be somebody's only way back.
  if (only === "all") plan.copies.slice(-3).forEach((c, i) => rows.push(named(i === 0 ? many(plan.copies.length, "copy with a key", "copies with a key") : "", c.replace(/^.*[\\/]/, ""))));
  if (only === "all" && plan.copies.length > 3) rows.push(named("", `and ${plan.copies.length - 3} older`));
  return rows;
}
export function removeDialog(plan: Plan): Dialog<RemoveChoice> {
  const copies = plan.copies.length > 0;
  return {
    body: [title("Remove HIC from pi"), null, ...goes(plan), null, muted("All else in these files stays, and so do your sessions.")],
    choices: [
      { value: "all", label: copies ? "Remove HIC and the copies" : "Remove HIC" },
      ...(copies ? [{ value: "keep-copies" as const, label: "Remove HIC, keep the copies" }] : []),
      { value: "plugin", label: "Remove only the packages, keep the models" },
      { value: "no", label: "Keep everything" },
    ],
  };
}
/** After it: what there is left to do, most important first. */
export function removed(plan: Plan, only: "all" | "plugin", problems: readonly string[], keptCopies: boolean): Block {
  const out: Block = [problems.length > 0 ? failed("HIC is only partly removed from pi") : done(only === "all" ? "HIC is removed from pi" : "The packages are removed from pi, the models stay")];
  for (const p of problems) out.push(text(p));
  for (const f of plan.files) if (f.byHand && (only === "all" || f.plugin)) out.push(text(`${f.short} ${f.byHand}, so it was left as it is. Take out ${f.short.endsWith("settings.json") ? (only === "all" ? f.what : f.plugin!).join(", ") : `"${plan.setup?.provider}"`} there`));
  if (only === "all") {
    out.push(muted(plan.alsoIn ? `${plan.alsoIn} uses the same key. Without it, delete the key in HIC too` : "Now delete the key in HIC under Settings > API keys"));
    if (keptCopies && plan.copies.length > 0) out.push(muted(`${many(plan.copies.length, "copy", "copies")} of auth.json still ${plan.copies.length === 1 ? "has" : "have"} a key`));
  }
  if (plan.webAccess) out.push(muted(`pi-web-access stays. To remove it: pi remove ${plan.webAccess}`));
  return out;
}

/** Without colors, for remove.mjs and pi's other modes. `width` for the names in a table. */
export function plainText(block: Block): string {
  const wide = Math.max(0, ...block.map((r) => r?.name?.length ?? 0));
  const none = block.some((r) => r?.mark) ? "  " : "";
  return block.map((r) => (r ? `${r.mark ? `${r.mark.text} ` : none}${r.name === undefined ? "" : `${r.name.padEnd(wide)}  `}${r.parts.map((p) => p.text).join("")}` : "")).join("\n");
}
