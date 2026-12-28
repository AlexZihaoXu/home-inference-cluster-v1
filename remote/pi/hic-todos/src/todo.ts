// The model's to-do list for work with several steps: the tool that writes it, and the reminders to keep it current. The list is in the
// session's file, with each result of the tool, so it's right again after /reload, /tree and pi -r, and stays when the conversation is
// summarized. The reminders are messages that only the model sees; they come after what is there, so what the server has read stays valid.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { joinHic, versionOf } from "../../hic-core/src/hub.ts";
import type { Entry } from "../../hic-core/src/items.ts";
import * as look from "./look.ts";
import { oneLine, type Todo } from "../../hic-core/src/protocol.ts";
import * as tell from "./tell.ts";
import { blockView, linesView, type Theme } from "../../hic-core/src/view.ts";

export const TODO = "todo_write";
/** The reminders in the session's file. */
export const REMINDER = "hic-todo";
/** After so many steps without a word about the list. */
export const EVERY = 10;
const MOST = 50, LONG = 200;
/** So many finished ones are several. */
const OLD = 3;

type Json = Record<string, unknown>;
const record = (v: unknown): Json => (v !== null && typeof v === "object" ? (v as Json) : {});
const STATES: Record<string, Todo["state"]> = { pending: "open", in_progress: "now", blocked: "blocked", completed: "done" };

const VERSION = versionOf(import.meta.url);
/** (Not for a command that runs: it can be a server that runs all day.) */
export default (pi: ExtensionAPI): (() => boolean) => joinHic(pi, "todos", VERSION, (base) => new TodoList(pi, { waits: () => base.parts.agents?.busy === true, changed: base.listed }));

/** The list as the model wrote it, or why it's none. */
export function listOf(v: unknown): Todo[] | string {
  if (!Array.isArray(v)) return "todos has to be the whole list.";
  if (v.length > MOST) return `At most ${MOST} items: put small steps together.`;
  const out: Todo[] = [];
  for (const [i, x] of v.entries()) {
    const { content, activeForm, status, reason } = record(x), text = oneLine(content, LONG), state = typeof status === "string" && Object.hasOwn(STATES, status) ? STATES[status] : undefined;
    if (!text) return `Item ${i + 1} has no content.`;
    if (!state) return `Item ${i + 1}: status has to be "pending", "in_progress", "blocked" or "completed".`;
    const now = oneLine(activeForm, LONG), why = state === "blocked" ? oneLine(reason, LONG) : "";
    if (state === "blocked" && !why) return `Item ${i + 1} is blocked: say in reason what it waits for.`;
    out.push({ text, ...(now && now !== text ? { now } : {}), state, ...(why ? { why } : {}) });
  }
  return out;
}
const isOpen = (l: readonly Todo[]) => l.some((t) => t.state !== "done"), isBlocked = (l: readonly Todo[]) => l.some((t) => t.state === "blocked");

/** What is different, in a few words for people. */
export function changeOf(before: readonly Todo[], now: readonly Todo[]): string {
  if (now.length === 0) return "Cleared the to-do list";
  const was = new Set(before.filter((t) => t.state === "done").map((t) => t.text)), fresh = now.filter((t) => t.state === "done" && !was.has(t.text));
  // One that begins anew has nothing in common with the old one.
  if (!before.some((t) => now.some((n) => n.text === t.text))) return "Wrote a to-do list";
  if (fresh.length > 0) return `Done: ${fresh.map((t) => t.text).join(", ")}`;
  const stuck = now.find((t) => t.state === "blocked" && !before.some((b) => b.text === t.text && b.why === t.why));
  return stuck ? `Blocked: ${stuck.why}` : "Updated the to-do list";
}

/** Whether it only gets longer: something new, and still there are several that were done before. */
export function grew(before: readonly Todo[], now: readonly Todo[]): boolean {
  const was = new Set(before.map((t) => t.text)), done = new Set(before.filter((t) => t.state === "done").map((t) => t.text));
  return now.some((t) => !was.has(t.text) && t.state !== "done") && now.filter((t) => t.state === "done" && done.has(t.text)).length >= OLD;
}

/** The list that a session's branch ends with. */
export function lastList(branch: readonly Entry[]): Todo[] {
  for (let i = branch.length - 1; i >= 0; i--) {
    const m = branch[i]!.message as Json | undefined;
    if (m?.role !== "toolResult" || m.toolName !== TODO || m.isError) continue;
    const list = listOf(record(m.details).todos);
    return typeof list === "string" ? [] : list;
  }
  return [];
}

export interface TodoOptions {
  /** The list is different. */
  changed: () => void;
  /** Helpers still work, and will wake the model. */
  waits: () => boolean;
}
interface Boundary { outcome?: string; entries?: unknown[]; toolResults?: { toolName?: string; isError?: boolean }[] }

export class TodoList {
  list: readonly Todo[] = [];
  private steps = 0;
  /** The model did something since the user's last word. */
  private worked = false;
  /** The list that it was asked about at the end. */
  private asked = "";
  /** The user said something, or something else came, since an item was blocked: it may be what it waited for. */
  private heard = false;
  private readonly o: TodoOptions;
  private ctx: ExtensionContext | undefined;
  /** Draws the list above the input again. */
  private widget: (() => void) | undefined;
  /** The tool is there at once: after /reload pi draws the steps, and puts the tools in order, before the session begins. */
  constructor(pi: ExtensionAPI, o: TodoOptions) {
    this.o = o;
    pi.registerTool({
      ...tell.TODO, name: TODO, label: TODO,
      renderCall: (_a: unknown, theme: Theme) => blockView(look.todoCall(), theme, 0, false),
      renderResult: (r: { content: { text?: string }[]; details?: unknown }, _o: unknown, theme: Theme, x: unknown) => {
        const said = record(r.details).said;
        return blockView(typeof said === "string" && !record(x).isError ? look.todoSaid(said) : look.problem(r.content[0]?.text ?? ""), theme, 0, false);
      },
      execute: async (_id: string, a: { todos?: unknown }) => this.write(a?.todos),
    } as never);
  }

  get open(): boolean { return isOpen(this.list); }

  /** When a session begins, and after pi went to another place of it. */
  begin(c: ExtensionContext, fresh = true): void {
    this.ctx = c;
    if (fresh) this.widget = undefined;
    this.list = lastList(c.sessionManager.getBranch() as unknown as Entry[]);
    [this.steps, this.worked, this.asked, this.heard] = [0, false, "", false];
    this.changed();
  }

  private changed(): void { this.o.changed(); try { this.show(); } catch { /* only the terminal */ } }
  /** Above the input. */
  private show(): void {
    const { ctx } = this;
    if (ctx?.mode !== "tui") return;
    if (this.list.length === 0) { if (this.widget) ctx.ui.setWidget("hic-todo", undefined); this.widget = undefined; return; }
    if (this.widget) { this.widget(); return; }
    this.widget = () => {};
    ctx.ui.setWidget("hic-todo", ((tui: { requestRender(): void }, theme: unknown) => { this.widget = () => tui.requestRender(); return linesView(() => look.todoLines(this.list), theme as Theme, 1); }) as never);
  }

  private write(todos: unknown) {
    const list = listOf(todos);
    if (typeof list === "string") throw new Error(`${list} The list stays as it was.`);
    const said = changeOf(this.list, list), longer = grew(this.list, list);
    this.list = list;
    this.steps = 0;
    this.changed();
    // As it was given: so it's read again.
    return { content: [{ type: "text", text: tell.todoSaved(list, longer) }], details: { todos: list.map((t) => ({ content: t.text, ...(t.now ? { activeForm: t.now } : {}), status: Object.keys(STATES).find((k) => STATES[k] === t.state), ...(t.why ? { reason: t.why } : {}) })), said } };
  }

  /** The user goes on after all was done: that list is over. */
  prompted(): void { this.heard = isBlocked(this.list); if (this.list.length > 0 && !this.open) { this.list = []; this.changed(); } }

  /** After each answer with its steps. What is given back goes to pi. */
  turn(e: Boundary): { entries: unknown[] } | undefined {
    const did = e.toolResults ?? [];
    if (did.length === 0) return undefined;
    this.worked = true;
    if (did.some((r) => r.toolName === TODO && !r.isError)) { this.steps = 0; this.heard = false; return undefined; }
    this.steps += did.length;
    if (this.heard && e.outcome === "completed" && Number.isFinite(this.steps)) {
      this.heard = false;
      return { entries: [...(e.entries ?? []), this.message(tell.todoBlocked(this.list))] };
    }
    if (!this.open || e.outcome !== "completed" || this.steps < EVERY) return undefined;
    const n = this.steps;
    this.steps = 0;
    return { entries: [...(e.entries ?? []), this.message(tell.todoReminder(this.list, Number.isFinite(n) ? n : undefined))] };
  }
  /** Of a summary the model may not know what is still to do: after the next step it's told. */
  shortened(): void { this.steps = Infinity; }

  /** Before it hands back to the user: asked once for each state of the list. Not when that says itself why it stops there. */
  settles(e: Boundary): { entries: unknown[]; continue: true } | undefined {
    const { worked } = this, now = JSON.stringify(this.list);
    this.worked = false;
    if (!worked || !this.open || e.outcome !== "completed" || now === this.asked || this.o.waits()) return undefined;
    if (isBlocked(this.list) && !this.list.some((t) => t.state === "now")) return undefined;
    this.asked = now;
    return { entries: [...(e.entries ?? []), this.message(tell.todoOpen(this.list))], continue: true };
  }
  private message(content: string) { return { type: "custom_message", customType: REMINDER, content, display: false }; }
}
