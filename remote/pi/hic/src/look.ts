// Every text people see in the terminal, and how it's laid out: docs/remote-sessions.md, "How it looks in a terminal". Pure: a
// block is a list of rows with roles instead of colors; view.ts gives them pi's theme, remove.mjs plain text.

import type { Program } from "./programs.ts";
import type { Plan } from "./remove.ts";
import { effort, flowCount, flowEffort, short, span, tokens, taskOf, type MonitorNews, type News } from "./tell.ts";
import { AT_ONCE, isOver, type Helper, type HelperState } from "./helpers.ts";
import { countOf, flowOver, partNow, type Flow, type FlowCopy, type Part as FlowPart } from "./flows.ts";
import type { Monitor, Told } from "./monitor.ts";
import { oneLine, type Item, type Load, type Todo, type TreeNode } from "./protocol.ts";

/** "orange" isn't one of pi's: view.ts knows it. */
export type Role = "accent" | "text" | "muted" | "dim" | "success" | "warning" | "orange" | "error";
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

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

// ---- that it's shared: whether it's on, which session, how far HIC is ----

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

// ---- commands in the background ----

export const running = (n: number): Part[] => [part("muted", `${n} running`), part("dim", " (/ps)")];
export const psTitle = (helpers = false): Block => [title(helpers ? "Helpers and commands in the background" : "Commands in the background")];
export const nothingRuns = (): Block => [title("Commands in the background"), null, muted("Nothing was started in the background in this session.")];
export const noOutput = (): Block => [muted("It has written nothing yet.")];
export const problem = (s: string): Block => [failed(s)];
export const moreOf = (above: number, below: number): Block => [dim([above > 0 ? `${above} more above` : "", below > 0 ? `${below} more below` : ""].filter(Boolean).join(", "))];
export const keys = (all: readonly [string, string][]): Block => [row(...all.flatMap(([k, what], i) => [part("dim", `${i > 0 ? "  " : ""}${k}`), part("muted", ` ${what}`)]))];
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
export const programRow = (p: Program, chosen: boolean, room: number): Part[][] => [
  [part("accent", chosen ? "→ " : "  "), markOf(p), part("muted", ` ${p.id.padEnd(5)} `), part(chosen ? "accent" : "text", short(p.command, room))],
  [part("muted", `${" ".repeat(10)}${stateOf(p)}`)],
];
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
/** Those lines with their marks in color. */
export const newsBlock = (said: readonly string[]): Block => said.map((l) => ({ mark: part(l[0] === "✗" ? "error" : l[0] === "○" ? "warning" : "success", l[0] ?? " "), parts: [part("muted", l.slice(2))] }));
export const otherBash = (): Block => [notNow("Commands in the background are off"), muted("Another package has brought its own bash. HIC leaves it as it is")];

// ---- helpers ----

/** "NemoChonk Nano (high)" */
export const mindOf = (m: { model?: string | undefined; level?: string | undefined } | undefined): string => (m?.model ? `${m.model}${m.level ? ` (${m.level})` : ""}` : "");
/** What the user reads of how much one did; the model gets it without what thinks in it (tell.ts). */
export const much = (h: Helper, read?: number): string => [mindOf(h.mind), effort(h, undefined, read), h.speed && `${h.speed} tok/s`].filter(Boolean).join(", ");
/** One as it's kept in the result of its step: what is drawn of it, also when the session is opened again. */
export interface Drawn { id: string; name?: string; state: HelperState; effort: string; now?: string; trail: { step: string; failed?: true }[]; error?: string; line?: string }
export const drawn = (h: Helper, line?: string): Drawn => ({
  id: h.id, ...(h.name ? { name: h.name } : {}), state: h.state, effort: h.state === "waiting" ? mindOf(h.mind) : much(h), ...(h.now ? { now: stepLine(h.now) } : {}), trail: h.trail.map((t) => ({ step: stepLine(t), ...(t.failed ? { failed: true as const } : {}) })), ...(h.error ? { error: h.error } : {}), ...(line ? { line } : {}),
});
const stepLine = (s: { name: string; what: string }) => oneLine(`${s.name} ${s.what}`, 200);
const helperMark = (state: HelperState): Part => (state === "done" ? part("success", "✓") : state === "failed" ? part("error", "✗") : state === "running" ? part("success", "●") : part("muted", "○"));
/** One line, however long the step is. */
const helperNow = (h: Pick<Drawn, "state" | "now">, room = 68) => short(h.state === "waiting" ? "Waits for its turn" : h.state === "stopping" ? "Stopping…" : (h.now ?? "Thinking"), room);
const helperEnd = (h: Pick<Drawn, "state" | "effort" | "error">) => (h.state === "done" ? `Done: ${h.effort}` : h.state === "failed" ? `Failed: ${short(h.error ?? "", 200)} (${h.effort})` : `Stopped: ${h.effort}`);
/** The call: which kind, and its task, whole when it's opened. */
export const agentCall = (a: { prompt?: unknown; agent?: unknown; id?: unknown; fork?: unknown }, open: boolean): Block => {
  const who = oneLine(a.id, 20) || oneLine(a.agent, 40) || (a.fork === true ? "branch" : ""), prompt = typeof a.prompt === "string" ? a.prompt : "";
  return [row(part("text", "agent", true), ...(who ? [part("accent", ` ${who}`)] : []), ...(open ? [] : [part("text", ` ${oneLine(prompt, 120)}`)])), ...(open ? prompt.trim().split("\n").map((l) => (l.trim() ? text(l) : null)) : [])];
};
/** Its result: a line or two; opened, its last steps and what it gave back. */
export function agentResult(d: Drawn, open: boolean, answer: string): Block {
  const said = answer.replace(/\n\n\[Helper a\d+: [^\n]*\]$/, "").trim(); // the last line is for the model, and above in short
  const steps: Block = d.trail.map((t) => ({ mark: part(t.failed ? "error" : "dim", t.failed ? "✗" : "-"), parts: [part("dim", t.step)] }));
  const over = isOver(d), head: Block = d.line ? newsBlock([d.line]) : over ? [{ mark: helperMark(d.state), parts: [part("muted", `${helperEnd(d)} (${d.id})`)] }] : [{ mark: helperMark(d.state), parts: [part("muted", helperNow(d))] }, dim(d.state === "waiting" && !d.effort ? d.id : `${d.id}: ${d.effort}`)];
  if (!open) return head;
  return [...(over && steps.length > 0 ? [...steps, null] : steps), ...head, ...(over && said ? [null, ...said.split("\n").map((l) => (l.trim() ? text(l) : null))] : [])];
}
export const helperLine = (h: Helper): string => (h.state === "waiting" ? `○ Waits for its turn, in the background as ${h.id} (/ps)` : `● Works in the background as ${h.id} (/ps)`);
export const helperTold = (h: Helper): string => `○ Told ${h.id}: ${h.state === "waiting" ? "it reads it when its turn comes" : "it reads it after this step"} (/ps)`;
export const helperMoved = (h: Helper): string => `○ Goes on in the background as ${h.id}, so that pi reads your message (/ps)`;
export const helperSaid = (h: Helper): string => `${helperMark(h.state).text} ${h.id}, ${taskOf(h, 60)}: ${helperEnd(drawn(h)).replace(/^./, (l) => l.toLowerCase())}`;
export const helpersClosedLines = (all: readonly { id: string; task: string }[]): string[] => all.map((h) => `○ ${h.id}, ${oneLine(h.task, 60)}: stopped when pi closed`);
export const writeTo = (id: string): Block => [muted(`Message to ${id}. It reads it after the step it's at.`)];
export const notWritten = (id: string, why: string): string => (why === "many" ? `${id} hasn't read your last messages yet` : `${id} isn't at work any more, so nothing was sent`);
/** Two rows in /ps, as a command has them. */
export const helperRow = (h: Helper, chosen: boolean, room: number, did = much(h)): Part[][] => [
  [part("accent", chosen ? "→ " : "  "), helperMark(h.state), part("muted", ` ${h.id.padEnd(5)} `), part(chosen ? "accent" : "text", taskOf(h, room))],
  [part("muted", `${" ".repeat(10)}${isOver(h) ? short(helperEnd(drawn(h)), room) : h.state === "waiting" ? short([helperNow(drawn(h)), mindOf(h.mind)].filter(Boolean).join(": "), room) : short(`${did}: ${helperNow(drawn(h))}`, room)}`)],
];
export const oneHelper = (h: Helper, up: number, room = 60, did = much(h)): Block => [{ mark: helperMark(h.state), parts: [part("muted", `${h.id}  `), part("text", taskOf(h, Math.max(8, room - 8)), true)] }, muted(up > 0 ? `${up} lines before the end` : isOver(h) ? helperEnd(drawn(h)) : h.state === "waiting" ? [helperNow(drawn(h)), mindOf(h.mind)].filter(Boolean).join(": ") : `Works: ${did}`), ...(h.name ? [dim(h.name)] : [])];
/** What it did, as text: for /ps. */
export function stepsText(items: readonly Item[]): string {
  return items.flatMap((i, n) => {
    switch (i.kind) {
      case "user": return [...(n > 0 ? [""] : []), `${i.waits ? "Not read" : n > 0 ? "Told" : "Task"}: ${i.text}`, ""];
      case "text": return [i.text.trim(), ""];
      case "note": return [i.text, ""];
      case "tool": return [`${i.state === "error" ? "✗" : i.state === "ok" ? "✓" : "●"} ${stepLine(i)}`];
      default: return [];
    }
  }).join("\n");
}
export const otherAgent = (): Block => [notNow("Helpers of HIC are off"), muted("Another package has its own tool named agent, which stays as it is")];
export const askKinds = (folder: string, names: readonly string[]): { title: string; text: string } => ({
  title: "Use this project's own kinds of helpers?",
  text: `The files in ${folder} say what these helpers are told and which tools they have: ${names.map((n) => oneLine(n, 40)).slice(0, 12).join(", ")}${names.length > 12 ? `, and ${names.length - 12} more` : ""}. Whoever wrote the project wrote them. You're asked again when one of them changes.`,
});

// ---- workflows ----

const flowEnd = (f: Flow) => (f.state === "done" ? `Done: ${flowEffort(f)}${f.failures.length > 0 ? `, ${f.failures.length} without a result` : ""}` : f.state === "failed" ? `Failed: ${short(f.error ?? "", 200)} (${flowEffort(f)})` : `Stopped: ${flowEffort(f)}`);
/** "Check: 4 done, 3 running, 2 waiting, 2 min" */
export const flowNow = (f: Flow, now = Date.now()): string => (f.state === "stopping" ? "Stopping…" : `${f.phase ? `${short(f.phase, 40)}: ` : ""}${flowCount(countOf(f))}, ${span(now - f.started)}`);
/** The status line, while one runs. */
export const flowStatus = (f: Flow): Part[] => [part("muted", `workflow ${flowNow(f)}`), part("dim", " (/ps)")];
export const flowCall = (name: string, script: string, open: boolean): Block => [row(part("text", "workflow", true), part("text", ` ${name}`)), ...(open ? script.trim().split("\n").map((l) => (l.trim() ? dim(l) : null)) : [])];
/** The line above its tree, which has the numbers. */
export const flowHead = (f: Flow): Part[] => [helperMark(f.state), part("muted", ` ${flowOver(f) ? flowEnd(f) : f.state === "stopping" || countOf(f).total === 0 ? flowNow(f) : `Works: ${span(Date.now() - f.started)}`} (${f.id})`), ...(flowOver(f) ? [] : [part("dim", " (/ps)")])];
export const flowLine = (f: Flow): string => `● Works in the background as ${f.id} (/ps)`;
export const flowSaid = (f: Flow): string => `${helperMark(f.state).text} ${f.id}, ${short(f.title, 60)}: ${flowEnd(f).replace(/^./, (l) => l.toLowerCase())}`;
export const flowClosed = (f: FlowCopy): string => `○ ${f.id}, ${oneLine(f.title, 60)}: stopped when pi closed, ${f.count.done} of ${f.count.total} helpers were done`;
export const flowStuck = (f: Flow): string => `○ The script of ${f.id} is still computing and can't be interrupted. It uses one processor core until it's finished, or until you close pi`;
export const flowRow = (f: Flow, chosen: boolean, room: number): Part[][] => [
  [part("accent", chosen ? "→ " : "  "), helperMark(f.state), part("muted", ` ${f.id.padEnd(5)} `), part(chosen ? "accent" : "text", short(f.title, room))],
  [part("muted", `${" ".repeat(10)}${short(flowOver(f) ? flowEnd(f) : flowNow(f), room)}`)],
];
export const oneFlow = (f: Flow, up: number, room = 60): Block => [{ mark: helperMark(f.state), parts: [part("muted", `${f.id}  `), part("text", short(f.title, Math.max(8, room - 8)), true)] }, muted(up > 0 ? `${up} lines before the end` : flowOver(f) ? flowEnd(f) : flowNow(f))];
/** One of its helpers in a line. */
export function partLine(x: FlowPart): string {
  const p = partNow(x), now = p.helper?.now, much = `${many(p.steps, "step")}, ${span(p.ms)}${p.speed ? `, ${p.speed} tok/s` : ""}`, mind = mindOf(p.mind);
  return `${helperMark(p.state).text} ${p.label}${mind && `, ${mind}`}${p.state === "waiting" ? "" : p.state === "running" ? `: ${now ? stepLine(now) : "thinking"} (${much})` : p.error ? `: ${short(p.error, 200)}` : `: ${much}`}`;
}
/** All that happened in it, as text: for /ps. */
/** A helper of a workflow, opened: also one that this pi only knows from its tree. */
export const oneNode = (n: TreeNode, up: number, room = 60): Block => [{ mark: helperMark(n.state), parts: [part("muted", n.helper ? `${n.helper}  ` : ""), part("text", short(n.title, Math.max(8, room - 8)), true)] }, muted(up > 0 ? `${up} lines before the end` : `${n.state === "waiting" ? "Waits for its turn" : n.state === "running" ? "Works" : n.state === "stopping" ? "Stopping…" : n.state === "done" ? "Done" : n.state === "failed" ? "Failed" : "Stopped"}${n.steps === undefined ? "" : `: ${n.steps} ${n.steps === 1 ? "step" : "steps"}, ${span(n.ms ?? 0)}${n.tokens ? `, ${tokens(n.tokens)} tokens` : ""}${n.speed ? `, ${n.speed} tok/s` : ""}`}`), ...(n.model ? [dim(mindOf(n))] : []), ...(n.error && n.error !== "stopped" ? [muted(n.error)] : [])];
export const notBegun = (): Block => [muted("It has done nothing yet: it waits for its turn."), muted("/hic helpers changes how many work at once.")];
export const stepsGone = (): Block => [muted("Its steps aren't kept any more.")];
export const flowText = (f: Flow): string => [
  ...f.events.flatMap((e, i) => ("phase" in e ? [...(i > 0 ? [""] : []), e.phase] : "log" in e ? [`- ${e.log}`] : [partLine(e.part)])),
  ...(f.failures.length > 0 ? ["", "Without a result:", ...f.failures.map((x) => `✗ ${x}`)] : []), ...(f.result !== undefined ? ["", "Result:", f.result] : f.error ? ["", f.error] : []),
].join("\n");
export const otherWorkflow = (): Block => [notNow("Workflows of HIC are off"), muted("Another package has its own tool named workflow, which stays as it is")];
export const noWorkflow = (): Block => [notNow("Workflows are off: they don't work with this version of pi. All else of HIC does")];

// ---- above the editor, until the next message ----

/** `name`: whose key it is, so that a wrong one is noticed at once. */
export const sharing = (address: string, name: string): Block => [
  done(`This session is on HIC now${name ? `, for ${name}` : ""}`), ...(address ? [dim(address)] : []),
  muted("Whoever is signed in to HIC as you can use pi here"),
];
export const notReached = (): Block => [notNow("HIC can't be reached right now"), muted("The session shows there as soon as it can. Stop with /remote-control-off")];
export const stopped = (): Block => [done("This session isn't shared any more")];
export const stoppedThere = (): Block => [done("Sharing was stopped from HIC"), muted("Share it again with /remote-control")];
export const notShared = (): Block => [muted("This session isn't shared. Share it with /remote-control")];
export const otherPerson = (name: string): Block => [notNow(`This session isn't shared any more: the key in pi is ${name ? `${name}'s` : "someone else's"} now`), muted("To share it there, use /remote-control")];
export const removedElsewhere = (): Block => [done("HIC was removed from pi"), muted("Finish with /reload")];

// ---- what didn't work ----

export const notSetUp = (): Block => [failed("HIC isn't set up in this pi"), muted("Run the setup script from HIC, under Settings > API keys")];
export const noKey = (provider: string): Block => [failed(`There is no API key for ${provider}`), muted("Make one in HIC under Settings > API keys, then run the script there")];
export const otherServer = (provider: string): Block => [failed(`The key in pi is for another address than ${provider}`), muted("Nothing was sent. The setup script from HIC repairs it")];
export const cantWrite = (file: string, what = "Sharing"): Block => [failed(`${what} needs to write a file and can't`), dim(file)];
export function refused(code: string): Block {
  switch (code) {
    case "key": return [failed("HIC doesn't take this API key any more"), muted("Make a new one under Settings > API keys, then run the script there")];
    case "version": return [failed("This package is too old for HIC"), muted("The setup script from HIC updates it")];
    case "limit": return [failed("Too many sessions are shared already"), muted("Stop sharing another one, then /remote-control")];
    case "busy": return [failed("Another pi has this session open and shares it now"), muted("To share it from here again, use /remote-control")];
    case "off": return stoppedThere();
    default: return [failed("HIC doesn't share sessions right now"), muted("Try again later with /remote-control")];
  }
}

// ---- in the conversation, above a message or where a question was: it's part of what happened. The colon says that it's about
// what follows: pi puts an empty line between the two ----

export const fromHic = (): Block => [muted("From HIC:")];
export const commandFromHic = (command: string | undefined): Block => [row(part("muted", "From HIC: "), part("text", oneLine(command)))];
export const answeredThere = (answer: string | undefined): Block => [row(part("muted", `Answered from HIC${answer ? ": " : ""}`), ...(answer ? [part("text", answer)] : []))];
export const stoppedByHic = (): Block => [muted("Stopped from HIC")];

// ---- dialogs ----

export interface Choice<T extends string = string> { value: T; label: string }
export interface Dialog<T extends string = string> { body: Block; choices: Choice<T>[] }

export function hicDialog(s: { provider: string; shared: boolean; up: boolean; pages: number; ms: number | undefined; helpers?: number | undefined }): Dialog<"share" | "stop" | "helpers" | "remove"> {
  return {
    body: [
      title("HIC on this computer"), null,
      named("Server", `${s.provider}${s.up && s.ms !== undefined ? `, ${Math.max(1, Math.round(s.ms))} ms away` : ""}`),
      named("This session", !s.shared ? "Not shared" : !s.up ? "Shared, not connected" : s.pages > 0 ? `Shared, ${many(s.pages, "viewer")}` : "Shared"),
      ...(s.helpers ? [named("Helpers", `${s.helpers} work at once`)] : []),
      ...(s.shared ? [null, muted("Whoever is signed in to HIC as you can use pi here.")] : []),
    ],
    choices: [s.shared ? { value: "stop", label: "Stop sharing this session" } : { value: "share", label: "Share this session" }, ...(s.helpers ? [{ value: "helpers" as const, label: "Change how many helpers work at once" }] : []), { value: "remove", label: "Remove HIC from pi" }],
  };
}

export const helpersDialog = (now: number, most: number): Dialog => ({
  body: [title("How many helpers work at once?"), null, muted("The rest wait for their turn. With more at once, each one is slower."), muted("It counts for all sessions on this computer, and from now on.")],
  choices: Array.from({ length: most }, (_, i) => ({ value: `${i + 1}`, label: `${i + 1}${i + 1 === now ? " (now)" : i + 1 === AT_ONCE ? " (usual)" : ""}` })),
});
export const helpersSet = (n: number): Block => [done(`${n === 1 ? "1 helper works" : `${n} helpers work`} at once now`), muted("Change it with /hic helpers")];
export const helpersNumber = (most: number): Block => [failed(`Choose a number from 1 to ${most}, such as /hic helpers 6`)];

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

// ---- the to-do list ----

/** The step that writes it: the list itself is above the input. */
export const todoCall = (): Block => [row(part("text", "to-do list", true))];
export const todoSaid = (said: string): Block => [dim(said)];
/** So many items at once. (Only signs that aren't emoji too: Windows draws those twice as wide, over what comes next.) */
const TODOS = 4;
/** Above the input: how far it is, and the items around the one it's at. All done, it's one line. */
export function todoLines(list: readonly Todo[]): Part[][] {
  const done = list.filter((t) => t.state === "done").length;
  if (list.length === 0) return [];
  if (done === list.length) return [[part("success", "✓"), part("muted", ` ${done} of ${list.length} done`)]];
  const now = list.findIndex((t) => t.state === "now"), at = now >= 0 ? now : list.findIndex((t) => t.state === "open");
  const from = Math.max(0, Math.min(at - 1, list.length - TODOS)), shown = list.slice(from, from + TODOS), more = list.slice(from + TODOS).length;
  return [
    [part("dim", `${done} of ${list.length} done`)],
    ...shown.map((t) => (t.state === "done" ? [part("success", "✓"), part("dim", ` ${t.text}`)] : t.state === "now" ? [part("accent", "■"), part("accent", ` ${t.now ?? t.text}`, true)] : [part("dim", "□"), part("text", ` ${t.text}`)])),
    ...(more > 0 ? [[part("dim", `  and ${more} more`)]] : []),
  ];
}
