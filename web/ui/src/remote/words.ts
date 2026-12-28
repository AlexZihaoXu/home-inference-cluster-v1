// The words of the Code page. No React here, so it can be tested with bun test.

import type { Placed, PlacedHelper, PlacedJob, Row, ToolItem } from "./types";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const startOfDay = (ts: number) => {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const dayOf = (ts: number, now: number) => {
  const d = new Date(ts);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
};

/** "4 min", "3 h"; null from a day on. */
function short(ms: number): string | null {
  if (ms < HOUR) return `${Math.max(1, Math.floor(ms / MIN))} min`;
  return ms < DAY ? `${Math.floor(ms / HOUR)} h` : null;
}
const daysBetween = (ts: number, now: number) => Math.round((startOfDay(now) - startOfDay(ts)) / DAY);

/** "just now", "8 min ago", "yesterday", "on Dec 19". */
export function ago(ts: number, now = Date.now()): string {
  const ms = now - ts;
  if (ms < MIN) return "just now";
  const near = short(ms);
  if (near) return `${near} ago`;
  return daysBetween(ts, now) === 1 ? "yesterday" : `on ${dayOf(ts, now)}`;
}

/** How long it has been offline: "Offline for 4 min", "Offline since yesterday". */
export function offline(ts: number, now = Date.now()): string {
  const ms = now - ts;
  if (ms < MIN) return "Offline";
  const near = short(ms);
  if (near) return `Offline for ${near}`;
  return `Offline since ${daysBetween(ts, now) === 1 ? "yesterday" : dayOf(ts, now)}`;
}

/** What a mark beside the words says too. */
export type Tone = "working" | "turn" | "done" | "stopped" | "failed" | "off";
export function stateOf(s: Pick<Row, "state" | "since" | "ended"> & { room?: boolean; live?: boolean; seenAt?: number }, now = Date.now()): { tone: Tone; words: string } {
  if (s.live === false) return { tone: "off", words: offline(s.seenAt ?? now, now) };
  if (s.state === "working") return { tone: "working", words: s.room ? "Summarizing to make room" : "Working" };
  if (s.state === "question") return { tone: "turn", words: "Your turn" };
  const when = s.since ? ` ${ago(s.since, now)}` : "";
  if (s.ended === "error") return { tone: "failed", words: `Failed${when}` };
  if (s.ended === "stopped") return { tone: "stopped", words: `Stopped${when}` };
  if (s.ended === "done") return { tone: "done", words: `Finished${when}` };
  return { tone: "turn", words: "Your turn" };
}

/** A bar for each slot of the server, from the left: those in use, of them so many red as requests take turns. `full`: none is free. More than eight aren't drawn. */
export function slotBars(slots: number, requests: number, waiting: number): Array<"turns" | "free" | "full" | "empty"> {
  const used = Math.min(slots, requests), turns = Math.min(used, waiting);
  return slots > 8 ? [] : Array.from({ length: slots }, (_, i) => (i < turns ? "turns" : i >= used ? "empty" : requests < slots ? "free" : "full"));
}
/** "1 of 4 slots in use", "6 requests take turns on 4 slots". */
export function slotWords(slots: number, requests: number, waiting: number): string {
  if (waiting < 1) return `${requests} of ${slots} slots in use`;
  // Fewer than slots, and yet some wait: they are too long for those that are free.
  return requests > slots ? `${requests} requests take turns on ${slots} slots` : `${requests} requests take turns: long conversations only fit some of the slots`;
}

/** "45 s", "12 min", "2 h 5 min". */
export function lasting(ms: number): string {
  if (ms < MIN) return `${Math.max(1, Math.floor(ms / 1000))} s`;
  const min = Math.floor(ms / MIN);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
}
/** With its seconds also after a minute: for what one waits for. */
export function lastingExact(ms: number): string {
  const s = Math.max(1, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${lasting(ms)} ${s % 60} s`;
}
/** How a command in the background is, or how it went. */
export function programWords(p: Placed, now = Date.now()): string {
  const after = `after ${lasting(p.ms)}`;
  switch (p.state) {
    case "running": return p.monitor ? `Watching for ${lasting(now - p.began)}` : `Running for ${lasting(now - p.began)}${p.left ? ", left behind by another command" : ""}${p.watched ? ", pi watches it" : ""}`;
    case "stopping": return "Stopping…";
    case "done": return `Finished ${after}`;
    case "stopped": return `Stopped ${after}`;
    case "time": return `Ended ${after}, its time was up`;
    default: return p.code === undefined ? "Couldn't be started" : `Failed ${after}, exit code ${p.code}`;
  }
}

/** How long something is away: "in 38 s", "in 4 min", "in 2 days". */
export function until(ms: number): string {
  const days = Math.round(ms / DAY);
  return `in ${ms < DAY ? lasting(ms) : days === 1 ? "1 day" : `${days} days`}`;
}
/** When a job runs, and when next: "Every 10 minutes, next in 4 min". */
export function jobWords(j: PlacedJob, now = Date.now()): string {
  const next = j.state === "over" ? "finished" : j.state === "running" ? "running now" : j.nextAt === undefined ? "" : j.nextAt <= now ? "due now" : `next ${until(j.nextAt - now)}`;
  return [j.when && j.when[0]!.toUpperCase() + j.when.slice(1), next].filter(Boolean).join(", ");
}
export const runsOf = ({ runs, most }: Pick<PlacedJob, "runs" | "most">): string => (most ? `${runs} of ${most} runs` : runs === 0 ? "No run yet" : runs === 1 ? "1 run" : `${runs} runs`);
const ENDED = { nothing: "nothing new", report: "reported", merge: "added to the conversation", failed: "failed" };
/** How its last run ended: "nothing new 6 min ago". */
export const lastWords = (j: PlacedJob, now = Date.now()): string => (j.last && j.lastAt !== undefined ? `${ENDED[j.last.end]} ${ago(j.lastAt, now)}` : "");

const stepsOf = (n: number) => (n === 1 ? "1 step" : `${n} steps`);
/** What thinks in a helper: "NemoChonk Nano (high)". */
export const mindOf = (h: Pick<PlacedHelper, "model" | "level">): string => (h.model ? `${h.model}${h.level ? ` (${h.level})` : ""}` : "");
/** Tokens a second, on average. Not beside a command that runs: then it writes nothing. */
export const paceOf = (h: { state?: PlacedHelper["state"]; speed?: number | undefined; now?: unknown }): number | undefined => (h.state === "waiting" || (h.state === "running" && h.now) ? undefined : h.speed);
/** How a helper is, or how it went: only that, with its steps, or also with how much it read and wrote. */
export type Detail = "state" | "steps" | "all";
export function helperWords(h: PlacedHelper, now = Date.now(), detail: Detail = "steps"): string {
  const more = `${h.steps && detail !== "state" ? `, ${stepsOf(h.steps)}` : ""}${detail === "all" && h.tokens ? `, ${size(h.tokens)} tokens` : ""}${paceOf(h) && detail !== "state" ? `, ${paceOf(h)} tok/s` : ""}${h.model && detail !== "state" ? `, ${mindOf(h)}` : ""}`;
  switch (h.state) {
    case "waiting": return `${h.awaits ? awaitWords(h.awaits) : "Waiting for its turn"}${h.model && detail !== "state" ? `, ${mindOf(h)}` : ""}`;
    case "running": return `Working for ${lasting(now - h.began)}${more}`;
    case "stopping": return "Stopping…";
    case "done": return h.ready ? `Ready for messages${more}` : `Finished after ${lasting(h.ms)}${more}`;
    case "stopped": return h.ms || h.steps ? `Stopped after ${lasting(h.ms)}${more}` : "Stopped before it began";
    default: return `Failed after ${lasting(h.ms)}${more}`;
  }
}
/** Beside its step in the conversation: "4 steps, 32 s, 62 tok/s". `ms`: null when that stands elsewhere. */
export const helperCount = (h: Pick<PlacedHelper, "steps" | "speed"> & Partial<Pick<PlacedHelper, "state" | "now">>, ms: number | null): string => [h.steps ? stepsOf(h.steps) : "", ms === null ? "" : lastingExact(ms), paceOf(h) ? `${paceOf(h)} tok/s` : ""].filter(Boolean).join(", ");

/** Tokens: "840", "3.4k", "34k", "1.2M". */
export function size(n: number): string {
  const one = (x: number, unit: string) => `${x < 9.95 ? x.toFixed(1).replace(/\.0$/, "") : Math.round(x)}${unit}`;
  return n < 1000 ? String(Math.round(n)) : n < 999_500 ? one(n / 1000, "k") : one(n / 1_000_000, "M");
}

/** The package's artifact tool: "publish docs/plan.md", "list plans", "get art…" or "get plan.md". The words for running, done and failed, and what it was about. */
export function artifactWords(what: string): { words: [string, string, string]; about: string; path: boolean } {
  const [, action = "", about = ""] = /^(\S*)\s*([^]*)$/.exec(what) ?? [];
  switch (action) {
    case "publish": return { words: ["Publishing", "Published", "Couldn't publish"], about: about || "an artifact", path: !!about };
    case "list": return { words: ["Looking through artifacts", "Looked through artifacts", "Couldn't look through artifacts"], about, path: false };
    case "get": { const id = !about || /(^|\/)art[\w-]{16}$/.test(about); return { words: ["Opening", "Opened", "Couldn't open"], about: id ? "an artifact" : about, path: !id }; }
    default: return { words: ["Using artifacts", "Used artifacts", "Couldn't use artifacts"], about: "", path: false };
  }
}

/** The package's `notify` went well as a step, but nothing went out: turned off, no device, or the session is open here. */
export const wasNotSent = (i: Pick<ToolItem, "state" | "out">) => i.state === "ok" && /^\s*Not sent\b/.test(i.out ?? "");
/** The package's tools for notifications: `notify`, and `notification_settings`. The words for running, done and failed. */
export function notifyWords(i: Pick<ToolItem, "name" | "state" | "out">): [string, string, string] {
  if (i.name !== "notify") return ["Checking your notification settings", "Checked your notification settings", "Couldn't check your notification settings"];
  const not = "Didn't notify you";
  return ["Notifying you", wasNotSent(i) ? not : "Notified you", not];
}

/** The package's tools for scheduled jobs: `schedule` ("create Watch the build", "list"), and the two at the end of a run or of a look at what a monitor
 * found, `run_context` and `run_decide` ("nothing", "report", "merge"; `job_…` until 1.23.1). The words for running, done and failed, and what it was about. Null: it's another tool. */
export function jobStep({ tool, name, what = "" }: Pick<ToolItem, "tool" | "name" | "what">): { words: [string, string, string]; about: string } | null {
  if (tool !== "other") return null;
  if (name === "run_context" || name === "job_context") return { words: ["Checking how much room there is", "Checked how much room there is", "Couldn't check how much room there is"], about: "" };
  if (name === "run_decide" || name === "job_decide") return { words: ["Deciding", "Decided", "Couldn't decide"], about: { nothing: "nothing new", report: "report it", merge: "add its steps to the conversation" }[what] ?? "" };
  if (name !== "schedule") return null;
  const [, action = "", about = ""] = /^(\S*)\s*([^]*)$/.exec(what) ?? [];
  // (An id says nothing to a person.)
  const named = /^j\d+$/.test(about) ? "" : about, job = named ? "" : " a scheduled job";
  switch (action) {
    case "create": return { words: [`Scheduling${named ? "" : " a job"}`, `Scheduled${named ? "" : " a job"}`, `Couldn't schedule${named ? "" : " a job"}`], about: named };
    case "change": return { words: [`Changing${job}`, `Changed${job}`, `Couldn't change${job}`], about: named };
    case "remove": return { words: [`Removing${job}`, `Removed${job}`, `Couldn't remove${job}`], about: named };
    case "list": return { words: ["Looking at the scheduled jobs", "Looked at the scheduled jobs", "Couldn't look at the scheduled jobs"], about: "" };
    default: return { words: ["Using the schedule", "Used the schedule", "Couldn't use the schedule"], about: "" };
  }
}

/** An agent in a sentence: "a2", "the main agent". */
const agentName = (id: string): string => (id === "main" ? "the main agent" : id);
/** Whose reply one waits for: "Waiting for a reply from a2". */
export const awaitWords = (from: readonly string[]): string => `Waiting for a reply${from.length > 0 ? ` from ${from.map(agentName).join(" and ")}` : ""}`;
/** The package's tool for messages between agents: "to a2: …", "ask main: …", "interrupt a2: …", "reply a2: …", "close q1: not needed", "list". The words for running, done
 * and failed, and what it was about. Null: it's another tool, also one of this name from another package. */
export function messageStep({ tool, name, what = "" }: Pick<ToolItem, "tool" | "name" | "what">): { does: string; words: [string, string, string]; about: string } | null {
  if (tool !== "other" || name !== "message") return null;
  if (what === "list") return { does: what, words: ["Looking who is there", "Looked who is there", "Couldn't look who is there"], about: "" };
  const [, does, id = "", about = ""] = /^(to|ask|interrupt|reply|close) (\S+?): ?([^]*)$/.exec(what) ?? [];
  // (Until it went, only the question is known, whose number says nothing to a person.)
  const who = /^q\d+$/i.test(id) ? "" : agentName(id);
  switch (does) {
    case "to": return { does, words: [`Writing to ${who}`, `Wrote to ${who}`, `Couldn't write to ${who}`], about };
    case "ask": return { does, words: [`Asking ${who}`, `Asked ${who}`, `Couldn't ask ${who}`], about };
    case "interrupt": return { does, words: [`Interrupting ${who}`, `Interrupted ${who}`, `Couldn't interrupt ${who}`], about };
    case "reply": return { does, words: ["Replying", who ? `Replied to ${who}` : "Replied", "Couldn't reply"], about };
    case "close": return { does, words: ["Closing a question", "Closed a question", "Couldn't close a question"], about };
    default: return null;
  }
}

/** The package's to-do list. `what` is what changed: "Wrote a to-do list", or "Done: Fix the form", "Blocked: Waiting for your choice", whose second part may be cut. */
export function todoWords({ state, what }: Pick<ToolItem, "state" | "what">): { verb: string; about: string } {
  if (state !== "ok") return { verb: state === "running" ? "Updating the to-do list" : "Couldn't update the to-do list", about: "" };
  const [, verb = "", about = ""] = /^(Done|Blocked): ([^]+)$/.exec(what ?? "") ?? [];
  return about ? { verb, about } : { verb: what || "Updated the to-do list", about: "" };
}

/** The skill that a file belongs to: `file` is null for the skill itself (SKILL.md), else one that comes with it. null: it's no skill's. */
export function skillOf(path: string): { name: string; file: string | null } | null {
  const parts = path.split(/[/\\]+/);
  if (parts.at(-1) === "SKILL.md") return parts.length > 1 ? { name: parts.at(-2)!, file: null } : null;
  // A project can have a folder `skills` of its own: only those where agents keep theirs.
  const at = parts.lastIndexOf("skills");
  const known = parts.slice(0, Math.max(at, 0)).some((p) => /^\.(?:pi|agents|claude|codex)$/.test(p));
  return known && parts.length > at + 2 ? { name: parts[at + 1]!, file: parts.slice(at + 2).join("/") } : null;
}
export const skillWords = ({ name, file }: { name: string; file: string | null }) => (file ? `${name}, ${file}` : name);

/** A path in the part that may be cut and the name that may not. */
export function pathParts(path: string): { dir: string; name: string } {
  const clean = path.replace(/[/\\]+$/, "") || path;
  const at = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return at <= 0 ? { dir: "", name: path } : { dir: path.slice(0, at), name: path.slice(at) };
}

// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)?|[P^_][^\x1b]*(?:\x1b\\)?|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])/g;
/** A terminal's output as text: without colours, and with only the last state of a line that was written over. */
export function plain(out: string): string {
  let s = out.replace(/\r\n/g, "\n");
  if (s.includes("\x1b")) s = s.replace(ESCAPES, "");
  if (s.includes("\r")) s = s.replace(/[^\n]*\r(?=[^\n])/g, "").replace(/\r/g, "");
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").replace(/[ \t]*\n+$/, "");
}
