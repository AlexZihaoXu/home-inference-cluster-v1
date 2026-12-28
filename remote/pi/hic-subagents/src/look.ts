// What people see in the terminal of helpers and workflows. The words that all parts share: hic-core/src/look.ts.

import { dim, many, muted, newsBlock, notNow, part, row, text, type Block, type Part } from "../../hic-core/src/look.ts";
import { oneLine, type Item, type TreeNode } from "../../hic-core/src/protocol.ts";
import { countOf, flowOver, partNow, type Flow, type FlowCopy, type Part as FlowPart } from "./flows.ts";
import { stepOf } from "../../hic-core/src/items.ts";
import { drafts, isOver, paceOf, type Helper, type HelperState } from "./helpers.ts";
import { effort, flowCount, flowEffort, short, span, taskOf, tokens } from "./tell.ts";

export * from "../../hic-core/src/look.ts";

// ---- helpers ----

/** "NemoChonk Nano (high)" */
export const mindOf = (m: { model?: string | undefined; level?: string | undefined } | undefined): string => (m?.model ? `${m.model}${m.level ? ` (${m.level})` : ""}` : "");
/** What the user reads of how much one did; the model gets it without what thinks in it (tell.ts). */
export const much = (h: Helper, read?: number): string => [mindOf(h.mind), effort(h, undefined, read), paceOf(h) && `${paceOf(h)} tok/s`].filter(Boolean).join(", ");
/** One as it's kept in the result of its step: what is drawn of it, also when the session is opened again. */
export interface Drawn { id: string; name?: string; state: HelperState; ready?: true; effort: string; now?: string; awaits?: string[]; trail: { step: string; failed?: true }[]; error?: string; line?: string }
export const drawn = (h: Helper, line?: string): Drawn => ({
  id: h.id, ...(h.name ? { name: h.name } : {}), state: h.state, ...(h.ready ? { ready: true as const } : {}), effort: h.state === "waiting" ? mindOf(h.mind) : much(h), ...(h.now ? { now: stepLine(h.now) } : drafts(h) ? { now: draftLine(drafts(h)!) } : {}), ...(h.awaits ? { awaits: h.awaits } : {}), trail: h.trail.map((t) => ({ step: stepLine(t), ...(t.failed ? { failed: true as const } : {}) })), ...(h.error ? { error: h.error } : {}), ...(line ? { line } : {}),
});
/** What the model still writes. */
const draftLine = (w: NonNullable<ReturnType<typeof drafts>>): string => (w === true ? "Writing" : w.tool === "run" ? "Writing a command" : stepLine(w));
const stepLine = (s: { name: string; what: string }) => (s.name === "message" ? messageWords(s.what, 200) : oneLine(`${s.name} ${s.what}`, 200));
const helperMark = (state: HelperState, ready?: true): Part => (ready ? part("accent", "●") : state === "done" ? part("success", "✓") : state === "failed" ? part("error", "✗") : state === "running" ? part("success", "●") : part("muted", "○"));
/** "Waits for a reply from a2" */
export const awaited = (all: readonly string[]): string => `Waits for a reply${all.length > 0 ? ` from ${all.map((x) => (x === "main" ? "the main agent" : x)).join(" and ")}` : ""}`;
/** One line, however long the step is. */
const helperNow = (h: Pick<Drawn, "state" | "now" | "awaits">, room = 68) => short(h.awaits ? awaited(h.awaits) : h.state === "waiting" ? "Waits for its turn" : h.state === "stopping" ? "Stopping…" : (h.now ?? "Thinking"), room);
const helperEnd = (h: Pick<Drawn, "state" | "ready" | "effort" | "error">) => (h.ready ? `Ready for messages: ${h.effort}` : h.state === "done" ? `Done: ${h.effort}` : h.state === "failed" ? `Failed: ${short(h.error ?? "", 200)} (${h.effort})` : `Stopped: ${h.effort}`);
/** The call: which kind, and its task, whole when it's opened. */
export const agentCall = (a: { prompt?: unknown; agent?: unknown; id?: unknown; fork?: unknown }, open: boolean): Block => {
  const who = oneLine(a.id, 20) || oneLine(a.agent, 40) || (a.fork === true ? "branch" : ""), prompt = typeof a.prompt === "string" ? a.prompt : "";
  return [row(part("text", "agent", true), ...(who ? [part("accent", ` ${who}`)] : []), ...(open ? [] : [part("text", ` ${oneLine(prompt, 120)}`)])), ...(open ? prompt.trim().split("\n").map((l) => (l.trim() ? text(l) : null)) : [])];
};
/** Its result: a line or two; opened, its last steps and what it gave back. */
export function agentResult(d: Drawn, open: boolean, answer: string): Block {
  const said = answer.replace(/\n\n\[(?:Helper|Subagent) a\d+: [^\n]*\]$/, "").trim(); // the last line is for the model, and above in short. (Helpers was their name before 1.25.0: sessions have it.)
  const steps: Block = d.trail.map((t) => ({ mark: part(t.failed ? "error" : "dim", t.failed ? "✗" : "-"), parts: [part("dim", t.step)] }));
  const over = isOver(d), head: Block = d.line ? newsBlock([d.line]) : over ? [{ mark: helperMark(d.state, d.ready), parts: [part("muted", `${helperEnd(d)} (${d.id})`)] }] : [{ mark: helperMark(d.state), parts: [part("muted", helperNow(d))] }, dim(d.state === "waiting" && !d.effort ? d.id : `${d.id}: ${d.effort}`)];
  if (!open) return head;
  return [...(over && steps.length > 0 ? [...steps, null] : steps), ...head, ...(over && said ? [null, ...said.split("\n").map((l) => (l.trim() ? text(l) : null))] : [])];
}
export const helperLine = (h: Helper): string => (h.state === "waiting" ? `○ Waits for its turn, in the background as ${h.id} (/ps)` : `● Works in the background as ${h.id} (/ps)`);
export const helperTold = (h: Helper, cut = false): string => cut ? `○ Interrupted ${h.id}: it reads the message now (/ps)` : `○ Steered ${h.id}: ${h.state === "waiting" ? "it reads it when its turn comes" : "it reads it after this step"} (/ps)`;
export const helperMoved = (h: Helper, late?: Helper, asks?: Helper): string => `○ Goes on in the background as ${h.id}, so that pi ${asks ? `can answer ${asks === h ? "it" : asks.id}` : late ? `can look at ${late === h ? "it" : late.id}, which hasn't read a message` : "reads your message"} (/ps)`;
export const helperLate = (h: Helper): string => `○ ${h.id}, ${taskOf(h, 60)}: hasn't read a message for a minute, pi decides what to do (/ps)`;
export const helperAsked = (h: Helper): string => `${helperMark(h.state).text} ${h.id}, ${taskOf(h, 60)}: ${h.state === "done" ? "answered you" : h.state === "failed" ? `couldn't answer you, ${short(h.error ?? "", 200)}` : "was stopped before it answered you"} (/ps)`;
export const helperEnded = (h: Helper): string => `✓ ${h.id}, ${taskOf(h, 60)}: isn't kept ready any more`;
export const helperSaid = (h: Helper): string => `${helperMark(h.state).text} ${h.id}, ${taskOf(h, 60)}: ${helperEnd(drawn(h)).replace(/^./, (l) => l.toLowerCase())}`;
export const helpersClosedLines = (all: readonly { id: string; task: string }[]): string[] => all.map((h) => `○ ${h.id}, ${oneLine(h.task, 60)}: stopped when pi closed`);
/** Two rows in /ps, as a command has them. */
export const helperRow = (h: Helper, chosen: boolean, room: number, did = much(h)): Part[][] => [
  [part("accent", chosen ? "→ " : "  "), helperMark(h.state, h.ready), part("muted", ` ${h.id.padEnd(5)} `), part(chosen ? "accent" : "text", taskOf(h, room))],
  [part("muted", `${" ".repeat(10)}${isOver(h) ? short(helperEnd(drawn(h)), room) : h.state === "waiting" ? short([helperNow(drawn(h)), mindOf(h.mind)].filter(Boolean).join(": "), room) : short(`${did}: ${helperNow(drawn(h))}`, room)}`)],
];
export const oneHelper = (h: Helper, up: number, room = 60, did = much(h)): Block => [{ mark: helperMark(h.state, h.ready), parts: [part("muted", `${h.id}  `), part("text", taskOf(h, Math.max(8, room - 8)), true)] }, muted(up > 0 ? `${up} lines before the end` : isOver(h) ? helperEnd(drawn(h)) : h.state === "waiting" ? [helperNow(drawn(h)), mindOf(h.mind)].filter(Boolean).join(": ") : `Works: ${did}`), ...(h.name ? [dim(h.name)] : [])];
/** When it reads what one writes to it now, in words. */
export const helperReads = (h: Helper): string => (h.awaits ? "It reads it now, and goes on" : h.state === "waiting" ? "It reads it when its turn comes" : h.room ? "It reads it once it has made room" : !isOver(h) ? "It reads it after the step it's at" : "It still knows its work, and answers here");
/** What it did, as text: for /ps. */
export function stepsText(items: readonly Item[]): string {
  return items.flatMap((i, n) => {
    switch (i.kind) {
      case "user": return [...(n > 0 ? [""] : []), `${n > 0 || !i.by ? `${i.who ?? (i.by ? "The main agent" : "You")}${i.asks ? " asks" : ""}${i.waits ? ", not read yet" : ""}` : "Task"}: ${i.text}`, ""];
      case "text": return [i.text.trim(), ""];
      case "note": return [i.text, ""];
      case "tool": return [`${i.state === "error" ? "✗" : i.state === "ok" ? "✓" : "●"} ${stepLine(i)}${i.waits ? " (waits for a reply)" : ""}`];
      default: return [];
    }
  }).join("\n");
}
export const otherAgent = (): Block => [notNow("Subagents of HIC are off"), muted("Another package has its own tool named agent, which stays as it is")];
export const askKinds = (folder: string, names: readonly string[]): { title: string; text: string } => ({
  title: "Use this project's own kinds of subagents?",
  text: `The files in ${folder} say what these subagents are told and which tools they have: ${names.map((n) => oneLine(n, 40)).slice(0, 12).join(", ")}${names.length > 12 ? `, and ${names.length - 12} more` : ""}. Whoever wrote the project wrote them. You're asked again when one of them changes.`,
});

// ---- messages between agents ----

const WORDS: Record<string, string> = { to: "Wrote to", ask: "Asked", interrupt: "Interrupted", reply: "Replied to", close: "Closed question" };
/** What a step of `message` did, from how items.ts puts it: "ask a2: which port?". */
export function messageWords(what: string, most = 120): string {
  const [, does, who, text = ""] = /^(to|ask|interrupt|reply|close) ([\w-]+)(?::\s*([^]*))?$/.exec(what) ?? [];
  return does ? oneLine(`${WORDS[does]} ${who === "main" ? "the main agent" : who}${text ? `: ${text}` : ""}`, most) : what === "list" ? "Looked who is there" : oneLine(`message ${what}`, most);
}
export const messageCall = (a: Record<string, unknown>, open: boolean): Block => {
  const { what } = stepOf("message", a), text = typeof a.text === "string" ? a.text.trim() : "";
  return [row(part("text", "message", true), part("text", ` ${open ? oneLine(what.split(":")[0], 60) : oneLine(what, 120)}`)), ...(open && text ? text.split("\n").map((l) => (l.trim() ? muted(l) : null)) : [])];
};
/** `said`: as above. Opened, what the model was told. */
export const messageResult = (said: string, open: boolean, told: string): Block => [muted(messageWords(said, 80)), ...(open ? told.split("\n").map((l) => dim(l)) : [])];
/** A line for people about a subagent and pi. `well`: a reply; false: none came. */
export const wrote = (h: Helper, does: string, text: string, well?: boolean): string => `${well ? "✓" : well === false ? "✗" : "○"} ${h.id}, ${taskOf(h, 60)}: ${does}: "${oneLine(text, 120)}"`;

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
export const flowClosed = (f: FlowCopy): string => `○ ${f.id}, ${oneLine(f.title, 60)}: stopped when pi closed, ${f.count.done} of ${f.count.total} subagents were done`;
export const flowStuck = (f: Flow): string => `○ The script of ${f.id} is still computing and can't be interrupted. It uses one processor core until it's finished, or until you close pi`;
export const flowRow = (f: Flow, chosen: boolean, room: number): Part[][] => [
  [part("accent", chosen ? "→ " : "  "), helperMark(f.state), part("muted", ` ${f.id.padEnd(5)} `), part(chosen ? "accent" : "text", short(f.title, room))],
  [part("muted", `${" ".repeat(10)}${short(flowOver(f) ? flowEnd(f) : flowNow(f), room)}`)],
];
export const oneFlow = (f: Flow, up: number, room = 60): Block => [{ mark: helperMark(f.state), parts: [part("muted", `${f.id}  `), part("text", short(f.title, Math.max(8, room - 8)), true)] }, muted(up > 0 ? `${up} lines before the end` : flowOver(f) ? flowEnd(f) : flowNow(f))];
/** One of its helpers in a line. */
export function partLine(x: FlowPart): string {
  const p = partNow(x), now = p.helper?.now, much = `${many(p.steps, "step")}, ${span(p.ms)}${p.speed ? `, ${p.speed} tok/s` : ""}`, mind = mindOf(p.mind);
  return `${helperMark(p.state).text} ${p.label}${mind && `, ${mind}`}${p.helper?.awaits ? `: ${awaited(p.helper.awaits).toLowerCase()}` : p.state === "waiting" ? "" : p.state === "running" ? `: ${now ? stepLine(now) : "thinking"} (${much})` : p.error ? `: ${short(p.error, 200)}` : `: ${much}`}`;
}
/** All that happened in it, as text: for /ps. */
/** A helper of a workflow, opened: also one that this pi only knows from its tree. */
export const oneNode = (n: TreeNode, up: number, room = 60): Block => [{ mark: helperMark(n.state), parts: [part("muted", n.helper ? `${n.helper}  ` : ""), part("text", short(n.title, Math.max(8, room - 8)), true)] }, muted(up > 0 ? `${up} lines before the end` : `${n.awaits ? awaited(n.awaits) : n.state === "waiting" ? "Waits for its turn" : n.state === "running" ? "Works" : n.state === "stopping" ? "Stopping…" : n.state === "done" ? "Done" : n.state === "failed" ? "Failed" : "Stopped"}${n.steps === undefined ? "" : `: ${n.steps} ${n.steps === 1 ? "step" : "steps"}, ${span(n.ms ?? 0)}${n.tokens ? `, ${tokens(n.tokens)} tokens` : ""}${n.speed ? `, ${n.speed} tok/s` : ""}`}`), ...(n.model ? [dim(mindOf(n))] : []), ...(n.error && n.error !== "stopped" ? [muted(n.error)] : [])];
export const notBegun = (): Block => [muted("It has done nothing yet: it waits for its turn."), muted("/hic subagents changes how many work at once.")];
export const stepsGone = (): Block => [muted("Its steps aren't kept any more.")];
export const flowText = (f: Flow): string => [
  ...f.events.flatMap((e, i) => ("phase" in e ? [...(i > 0 ? [""] : []), e.phase] : "log" in e ? [`- ${e.log}`] : [partLine(e.part)])),
  ...(f.failures.length > 0 ? ["", "Without a result:", ...f.failures.map((x) => `✗ ${x}`)] : []), ...(f.result !== undefined ? ["", "Result:", f.result] : f.error ? ["", f.error] : []),
].join("\n");
export const otherWorkflow = (): Block => [notNow("Workflows of HIC are off"), muted("Another package has its own tool named workflow, which stays as it is")];
export const noWorkflow = (): Block => [notNow("Workflows are off: they don't work with this version of pi. All else of HIC does")];
