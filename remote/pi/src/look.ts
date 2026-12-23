// Every text people see in the terminal, and how it's laid out: docs/remote-sessions.md, "How it looks in a terminal". Pure: a
// block is a list of rows with roles instead of colors; view.ts gives them pi's theme, remove.mjs plain text.

import { shown, type Code } from "./permission.ts";
import type { Plan } from "./remove.ts";

export type Role = "accent" | "text" | "muted" | "dim" | "success" | "warning" | "error";
export interface Part { text: string; role: Role; bold?: boolean }
/** A row: a mark in the first column or nothing, then its parts. With `name` it's a value in a table: names on the left. */
export interface Row { mark?: Part; name?: string; parts: Part[] }
/** null is an empty line. */
export type Block = (Row | null)[];

const part = (role: Role, text: string, bold = false): Part => (bold ? { text, role, bold } : { text, role });
const row = (...parts: Part[]): Row => ({ parts });
const text = (s: string) => row(part("text", s)), muted = (s: string) => row(part("muted", s)), dim = (s: string) => row(part("dim", s));
const title = (s: string) => row(part("text", s, true));
const marked = (mark: Part, s: string): Row => ({ mark, parts: [part("text", s)] });
const done = (s: string) => marked(part("success", "✓"), s);
const failed = (s: string) => marked(part("error", "✗"), s);
const notNow = (s: string) => marked(part("warning", "○"), s);
const named = (name: string, value: string, role: Role = "text"): Row => ({ name, parts: [part(role, value)] });

const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

// ---- the status line: the mark and the first words never move, the rest is added behind them ----

export function status(s: { up: boolean; tried: boolean; replies: boolean; pages: number }): Part[] {
  if (!s.up) return [part("warning", "○"), part("dim", ` Shared with HIC, ${s.tried ? "not connected" : "connecting"}`)];
  return [part("accent", "●"), part("dim", ` Shared with HIC${s.replies ? ", replies on" : ""}${s.pages > 0 ? `, ${many(s.pages, "viewer")}` : ""}`)];
}

// ---- above the editor, until the next message ----

const codeRow = (c: Code, wrong: boolean, what = ""): Row => row(part("accent", shown(c.code), true), ...(wrong ? [part("error", "   ✗"), part("muted", ` wrong, ${many(c.left, "try", "tries")} left`)] : [part("dim", `   ${what}until ${clock(c.until)}`)]));

/** What a permission means, wherever one is given or shown. */
const WHO = "Whoever is signed in to HIC as you can then use pi here";
/** `name`: whose key it is, so that a wrong one is noticed at once. */
export function sharing(address: string, name: string, code?: Code, wrong = false): Block {
  const top: Block = [done(`This session is on HIC now${name ? `, for ${name}` : ""}`), ...(address ? [dim(address)] : [])];
  return code ? [...top, null, muted("To reply from there, type this code on the page"), codeRow(code, wrong), muted(WHO)] : top;
}
/** The same after the next message: only what is still needed, and the code stays where it was. */
export const codeOnly = (code: Code, wrong = false): Block => [codeRow(code, wrong, "for replies ")];
export const showCode = (code: Code): Block => [muted("To reply from HIC, type this code on the page"), codeRow(code, false), muted(WHO)];
export const codeRight = (): Block => [done("Replies from HIC are on for this computer"), muted("They go off after 30 days without one, or with /hic")];
export const codeUsedUp = (): Block => [failed("The code was typed wrong too often"), muted("Get a new one with /remote")];
export const codeOver = (): Block => [muted("The code for replies has run out. Get a new one with /remote")];
export const notReached = (): Block => [notNow("HIC can't be reached right now"), muted("The session shows there as soon as it can. Stop with /remote")];
export const stopped = (): Block => [done("This session isn't shared any more")];
export const stoppedThere = (): Block => [done("Sharing was stopped from HIC"), muted("Share it again with /remote")];
export const repliesOff = (): Block => [done("Replies from HIC are off for this computer"), muted("Turn them on again with a new code from /remote")];
export const removedElsewhere = (): Block => [done("HIC was removed from pi"), muted("Finish with /reload")];

// ---- what didn't work ----

export const notSetUp = (): Block => [failed("HIC isn't set up in this pi"), muted("Run the setup script from HIC, under Settings > API keys")];
export const noKey = (provider: string): Block => [failed(`There is no API key for ${provider}`), muted("Make one in HIC under Settings > API keys, then run the script there")];
export const otherServer = (provider: string): Block => [failed(`The key in pi is for another address than ${provider}`), muted("Nothing was sent. The setup script from HIC repairs it")];
export const cantWrite = (file: string): Block => [failed("Sharing needs to write a file and can't"), dim(file)];
export function refused(code: string): Block {
  switch (code) {
    case "key": return [failed("HIC doesn't take this API key any more"), muted("Make a new one under Settings > API keys, then run the script there")];
    case "version": return [failed("This package is too old for HIC"), muted("The setup script from HIC updates it")];
    case "limit": return [failed("Too many sessions are shared already"), muted("Stop sharing another one, then /remote")];
    case "busy": return [failed("Another pi has this session open and shares it now"), muted("To share it from here again, use /remote")];
    case "off": return stoppedThere();
    default: return [failed("HIC doesn't share sessions right now"), muted("Try again later with /remote")];
  }
}

// ---- in the conversation, above a message or where a question was: it's part of what happened. The colon says that it's about
// what follows: pi puts an empty line between the two ----

export const fromHic = (): Block => [muted("From HIC:")];
export const answeredThere = (answer: string | undefined): Block => [row(part("muted", `Answered from HIC${answer ? ": " : ""}`), ...(answer ? [part("text", answer)] : []))];
export const stoppedByHic = (): Block => [muted("Stopped from HIC")];

// ---- dialogs ----

export interface Choice<T extends string = string> { value: T; label: string }
export interface Dialog<T extends string = string> { body: Block; choices: Choice<T>[] }

export function remoteDialog(s: { address: string; up: boolean; replies: boolean; pages: number }): Dialog<"stop" | "code"> {
  return {
    body: [title("Shared with HIC"), dim(s.address || "Not connected right now"), null, muted(s.replies ? "Replies from there are on for this computer." : "It can be seen there. Replies need a code from here.")],
    choices: [...(s.replies || !s.up ? [] : [{ value: "code" as const, label: "Show a code for replies" }]), { value: "stop", label: "Stop sharing" }],
  };
}

export function hicDialog(s: { provider: string; shared: boolean; up: boolean; pages: number; allowed?: { name: string; since: string } }): Dialog<"share" | "stop" | "off" | "remove"> {
  const since = s.allowed ? new Date(s.allowed.since) : undefined;
  const day = since && !Number.isNaN(since.getTime()) ? ` since ${since.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(since.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) })}` : "";
  return {
    body: [
      title("HIC on this computer"), null,
      named("Server", s.provider),
      named("This session", !s.shared ? "Not shared" : !s.up ? "Shared, not connected" : s.pages > 0 ? `Shared, ${many(s.pages, "viewer")}` : "Shared"),
      named("Replies", s.allowed ? `On${s.allowed.name ? ` for ${s.allowed.name}` : ""}${day}` : "Off"),
      ...(s.allowed ? [null, muted("Whoever is signed in to HIC as you can use pi here.")] : []),
    ],
    choices: [
      s.shared ? { value: "stop", label: "Stop sharing this session" } : { value: "share", label: "Share this session" },
      ...(s.allowed ? [{ value: "off" as const, label: "Turn replies off" }] : []),
      { value: "remove", label: "Remove HIC from pi" },
    ],
  };
}

export type RemoveChoice = "all" | "keep-copies" | "plugin" | "no";
/** What goes, a row for each file. */
export function goes(plan: Plan, only: "all" | "plugin" = "all"): Block {
  const rows: Block = plan.files.filter((f) => only === "all" || f.plugin).map((f) => named(f.short, `${(only === "all" ? f.what : f.plugin!).join(", ")}${f.byHand ? ", by hand as it has comments" : ""}`));
  rows.push(named(plan.folder.short, plan.folder.stays ? "stays, it isn't in pi's folder" : "the package itself, permission for replies"));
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
      { value: "plugin", label: "Remove only sharing, keep the models" },
      { value: "no", label: "Keep everything" },
    ],
  };
}
/** After it: what there is left to do, most important first. */
export function removed(plan: Plan, only: "all" | "plugin", problems: readonly string[], keptCopies: boolean): Block {
  const out: Block = [problems.length > 0 ? failed("HIC is only partly removed from pi") : done(only === "all" ? "HIC is removed from pi" : "Sharing is removed from pi, the models stay")];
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
