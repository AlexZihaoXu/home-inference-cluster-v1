// What pi and the server say to each other: docs/remote-sessions.md.

export type ToolKind = "run" | "read" | "edit" | "write" | "list" | "find" | "search" | "page" | "other";
export interface Source { title: string; url: string; text?: string; date?: string }

export type Item = { id: string; at: number; cut?: boolean } & (
  | { kind: "user"; text: string; images: number; from: "pi" | "hic"; /** What was typed in HIC, if pi made more of it: a skill or a prompt template. */ typed?: string; /** Names of files that were sent along, besides the images. */ files?: string[]; /** To a helper, and it hasn't read it yet. */ waits?: true; /** To a helper, from the agent that gave it its task, and not from the user. */ by?: "agent"; /** Which helper, if it's from another one. */ who?: string; /** It needs a reply. */ asks?: true }
  | { kind: "text"; text: string; open?: boolean }
  | { kind: "thinking"; text: string; open?: boolean; ms?: number }
  | {
    kind: "tool"; tool: ToolKind; name: string; what: string; state: "running" | "ok" | "error"; ms?: number;
    /** The model still writes the call; `out` is the end of what it has of the file, the change or the command. */ writing?: true;
    /** A message to another agent, whose reply hasn't come. */ waits?: true;
    add?: number; del?: number; lines?: number; out?: string; /** So many pictures the model got from it. */ images?: number; results?: Source[]; page?: { url: string; title: string };
  }
  | { kind: "question"; title: string; text: string; options: string[]; input: boolean; answer?: string; by?: "pi" | "hic"; /** Can't be answered in HIC: not all of it is shown there. */ there?: boolean }
  | { kind: "note"; text: string; sort: "error" | "compacted" | "model" | "thinking" | "command" | "other" }
);
export type ItemOf<K extends Item["kind"]> = Extract<Item, { kind: K }>;

/** A command in the background. `ms`: how long it runs, or ran. `time`: its time was up. `left`: another command left it behind. `watched`: pi has a monitor on it. `monitor`: it is one itself,
 * a command of its own or `monitor "PATTERN": COMMAND` for one on another command. */
export interface Listed { id: string; command: string; state: "running" | "stopping" | "done" | "failed" | "stopped" | "time"; ms: number; code?: number; left?: boolean; watched?: boolean; monitor?: true }

/** A helper: another agent with a context of its own, at work on one task. `name`: which kind, from an agent file. `waiting`: for its turn, as only a few run at once. `now`: its step at the moment. `ms`: how long it works, or worked. `tokens`: all it read and wrote. `model`, `level`: what thinks in it, and how much. `speed`: tokens a second that it writes, of HIC's models. `call`: the item of the step that started it. `ready`: it's done and stays ready for messages. `tells`: it can be written to now, also when it's done. */
export interface Helper { id: string; name?: string; task: string; state: "waiting" | "running" | "stopping" | "done" | "failed" | "stopped"; ms: number; steps: number; tokens: number; model?: string; level?: string; speed?: number; now?: { tool: ToolKind; what: string }; /** What its model writes right now, if it doesn't think: a call that isn't whole yet, or true for text. */ writes?: { tool: ToolKind; what: string } | true; background?: true; ready?: true; tells?: true; /** Whose reply it waits for: "main", or ids. */ awaits?: string[]; call?: string; /** The workflow that it belongs to. */ workflow?: string; /** This is a workflow itself, "w1", in the same list: `task` is what it's about, `steps` how many of its helpers are over. */ flow?: FlowNow }
/** How far a workflow is: its phase, and its helpers so far. `failed`: also those that were stopped. */
export interface FlowNow { phase?: string; total: number; done: number; failed: number; running: number; waiting: number }

/** A part of a workflow's tree: parents come before their children. `helper`: its id, once it has one. `count`: of a branch, how its helpers are. `n`: how many
 * parts a `parallel` or `pipeline` was given. `steps`: what a helper did, or how many steps a pipeline has; `step`: the one that an item is at, or that something
 * below it belongs to, from 1. */
export interface TreeNode {
  id: string; parent?: string; kind: "phase" | "parallel" | "pipeline" | "item" | "helper"; title: string; state: Helper["state"];
  helper?: string; step?: number; ms?: number; steps?: number; tokens?: number; model?: string; level?: string; speed?: number; now?: { tool: ToolKind; what: string }; writes?: Helper["writes"]; error?: string; awaits?: string[]; count?: FlowCount; n?: number;
}
export type FlowCount = Omit<FlowNow, "phase">;

/** A scheduled job. `when`: in words ("every 10 minutes"). `next`: ms until its next run, not while it runs or once it's over. `runs`: how many there
 * were, of `most` (without it: no end). `where`: in a branch of the conversation, or a new agent. `last`: how its last run ended, in one line. */
export interface Job {
  id: string; name: string; when: string; where: "branch" | "fresh"; state: "waiting" | "running" | "over"; next?: number; runs: number; most?: number;
  helper?: string; last?: { ago: number; end: "nothing" | "report" | "merge" | "failed"; line: string };
}

/** A slash command that can be given from HIC. `takes`: what can come after it, which it `needs`. `options`: what that can be, and which it is `now`. */
export interface Command { name: string; kind: "pi" | "extension" | "prompt" | "skill"; about: string; takes?: string; needs?: boolean; now?: string; options?: { value: string; label?: string }[] }

/** An item of the to-do list. `now`: the same in other words, for while it's at it. */
export interface Todo { text: string; now?: string; state: "open" | "now" | "blocked" | "done"; /** What a blocked one waits for. */ why?: string }

export type State = "working" | "question" | "idle";
export type Ended = "done" | "stopped" | "error";
export interface Facts { model: string; level: string; context: { used: number; size: number } | null; name: string; /** The model is one of HIC's. */ own?: boolean }

/** How the server is doing, as far as it's known. `state`: its model can't write now. `requests`: all that run or wait there. `waiting`: those of them
 * that take turns, which can be some while slots are free, as not every slot is large enough for every conversation. `temp`: °C, of the hottest part of its graphics cards. */
export interface Load { state?: "starting" | "offline"; slots?: number; requests?: number; waiting?: number; speed?: number | undefined; watts?: number | undefined; temp?: number | undefined }
/** From what the server says, only what makes sense. */
export function loadOf(m: Record<string, unknown>): Load | undefined {
  if (m.state === "starting" || m.state === "offline") return { state: m.state };
  const whole = (v: unknown, from: number, to: number) => (typeof v === "number" && Number.isInteger(v) && v >= from && v <= to ? v : undefined);
  const slots = whole(m.slots, 1, 999), requests = whole(m.requests, 0, 9999), waiting = whole(m.waiting, 1, 9999), speed = whole(m.speed, 0, 9999), watts = whole(m.watts, 0, 99_999), temp = whole(m.temp, 1, 199);
  const l: Load = { ...(slots !== undefined && requests !== undefined ? { slots, requests, ...(waiting !== undefined ? { waiting } : {}) } : {}), ...(speed !== undefined ? { speed } : {}), ...(watts !== undefined ? { watts } : {}), ...(temp !== undefined ? { temp } : {}) };
  return Object.keys(l).length > 0 ? l : undefined;
}

/** What pi says; each with `t`. */
export type Said = { t: string } & Record<string, unknown>;

/** Of one text, as it's sent; a message may have 256 KB. */
export const TEXT_BYTES = 120_000;
export const OUT_BYTES = 8_000;
export const PART_BYTES = 180_000;
export const SNAP_BYTES = 3_000_000;

const encoded = (s: string) => Buffer.byteLength(JSON.stringify(s)) - 2;
/** How many bytes something is on its way. */
export const sizeOf = (o: unknown): number => Buffer.byteLength(JSON.stringify(o));

/** At most so many bytes of a text as JSON, from its beginning or its end. Never half a character. */
export function fit(text: string, bytes: number, end = false): { text: string; cut: boolean } {
  if (text.length * 6 <= bytes || (text.length <= bytes && encoded(text) <= bytes)) return { text, cut: false };
  let low = 0, high = Math.min(text.length, bytes);
  const part = (n: number) => (end ? text.slice(text.length - n) : text.slice(0, n));
  while (low < high) { const n = (low + high + 1) >> 1; if (encoded(part(n)) <= bytes) low = n; else high = n - 1; }
  let out = part(low);
  if (end) { if (/^[\uDC00-\uDFFF]/.test(out)) out = out.slice(1); }
  else if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1);
  return { text: out, cut: true };
}

/** What isn't seen, or makes other text look different: direction marks, spaces without width, fillers, tags. */
const UNSEEN = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff0-\ufffb]|[\u{e0000}-\u{e0fff}]|(?<![\p{Extended_Pictographic}\ufe0f\u{1f3fb}-\u{1f3ff}])\u200d/u;
/** Whether a text shows everything that is in it. */
export const isPlain = (s: string): boolean => plain(s) === s && !UNSEEN.test(s);

const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const ESCAPES = /\u001b(?:\[[0-9;?<=>]{0,64}[ -/]{0,4}[@-~]|\][^\u0007\u001b]{0,2048}(?:\u0007|\u001b\\)?|[@-Z\\-_])/g;
/** What a program wrote for a terminal, as text. */
export const plain = (s: string) => s.replace(ESCAPES, "").replace(/\r\n?/g, "\n").replace(CONTROLS, "");
/** The same, with "\r" left in it. */
export const bare = (s: string) => s.replace(ESCAPES, "").replace(CONTROLS, "");
/** One line from somewhere else, for the terminal or a row: no colors, no line breaks, not long. */
export const oneLine = (s: unknown, most = 200): string => {
  const t = plain(typeof s === "string" ? s.slice(0, most * 8) : "").replace(/\s+/g, " ").trim();
  return t.length > most ? `${t.slice(0, most - 1)}…` : t;
};
/** An address of the web, or nothing. */
export function webAddress(s: unknown): string {
  if (typeof s !== "string" || s.length > 4000) return "";
  try { const u = new URL(s); return u.protocol === "https:" || u.protocol === "http:" ? s : ""; } catch { return ""; }
}
