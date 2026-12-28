// What the server tells a page about remote sessions (docs/remote-sessions.md).

export type SessionState = "working" | "question" | "idle";
export type Ended = "done" | "stopped" | "error";
export interface Context { used: number | null; size: number | null }

/** A shared session in the list. What it's doing is only known while it's live. */
export interface Row {
  id: string;
  name: string;
  folder: string;
  /** `new`: seen for the first time, for a day. */
  device: { id: string; name: string; os?: string; new?: boolean };
  live: boolean;
  seenAt: number;
  state: SessionState | null;
  since: number | null;
  ended: Ended | null;
  model: string | null;
  level: string | null;
  context: Context | null;
  replies: boolean | null;
  /** Commands in the background; null: pi's package doesn't tell. */
  running?: number | null;
  /** The session that this one was begun from, with /new here. */
  after?: string;
}

/** A command in the background. `ms`: how long it runs, or ran. */
export interface Program { id: string; command: string; state: "running" | "stopping" | "done" | "failed" | "stopped" | "time"; ms: number; code?: number; left?: boolean; /** pi has a monitor on it. */ watched?: boolean; /** It is one itself (since 1.25.0): a command of its own, or `monitor "PATTERN": COMMAND` on another one. */ monitor?: boolean }
/** `began`: by the clock here. */
export interface Placed extends Program { began: number }
/** A helper: another agent that pi gave a task of its own. `name`: which kind. `waiting`: for its turn, as only a few work at once. `now`: its
 * step at the moment. `ms`: how long it works, or worked. `call`: the step in the conversation that started it.
 * `model`, `level`: what thinks in it, and how much. `speed`: tokens a second that it writes, of HIC's own models. */
export interface Helper { id: string; name?: string; task: string; state: "waiting" | "running" | "stopping" | "done" | "failed" | "stopped"; ms: number; steps: number; tokens: number; model?: string; level?: string; speed?: number; now?: { tool: Tool; what: string }; /** What its model writes right now, if it doesn't think: a call that isn't whole yet, or true for text. */ writes?: { tool: Tool; what: string } | true; background?: boolean; /** It's done, and stays there for messages. */ ready?: boolean; /** It can be written to now. */ tells?: boolean; /** It waits for a reply, from these: "main" or a helper's id. */ awaits?: string[]; call?: string; /** The workflow that it belongs to. */ workflow?: string; /** It's a workflow itself: a script that has helpers work in steps. `task` is what it's about. */ flow?: FlowCount }
/** The phase it's in, and how many of its helpers are how far. `failed`: also those that were stopped. */
export interface FlowCount { phase?: string; total: number; done: number; failed: number; running: number; waiting: number }
export interface PlacedHelper extends Helper { began: number }
/** A piece of a workflow's tree. `parallel`: all of its items at once. `pipeline`: each item goes through the steps on its own; `steps` is how many
 * there are, and `step` which one something belongs to, or an item is at. `helper`: its id, once it has begun.
 * `count`: the helpers below a branch, also those that were left out; `n`: how many parts a group was given, also those that needed no helper. */
export interface FlowNode { id: string; parent?: string; kind: "phase" | "parallel" | "pipeline" | "item" | "helper"; title: string; state: Helper["state"]; helper?: string; step?: number; ms?: number; steps?: number; tokens?: number; model?: string; level?: string; speed?: number; now?: Helper["now"]; writes?: Helper["writes"]; awaits?: string[]; error?: string; count?: Omit<FlowCount, "phase">; n?: number }
export interface PlacedNode extends FlowNode { ms: number; began: number }
/** Whatever is at work beside the conversation. */
export type Entry = Placed | PlacedHelper;

/** A scheduled job: what pi looks at now and then. `when`: in words. `next`: ms until its next run, only while it waits. `runs`: how many are over,
 * of `most` (without it: no end). `where`: in a branch of the conversation, or by a new agent. `helper`: the one at work on it, while it runs.
 * `last`: how its last run ended, in one line, and how many ms ago. */
export interface Job { id: string; name: string; when: string; where: "branch" | "fresh"; state: "waiting" | "running" | "over"; next?: number; runs: number; most?: number; helper?: string; last?: { ago: number; end: "nothing" | "report" | "merge" | "failed"; line: string } }
/** With both times by the clock here. */
export interface PlacedJob extends Job { nextAt?: number; lastAt?: number }

/** A slash command that pi takes from here. */
export interface Command {
  name: string;
  /** pi's own, of an extension, or one that becomes a message: a prompt template or a skill. */
  kind: "pi" | "extension" | "prompt" | "skill";
  about: string;
  /** What can come after it, which it `needs`; what that can be, and which it is `now`. */
  takes?: string;
  needs?: boolean;
  now?: string;
  options?: Array<{ value: string; label?: string }>;
}

interface Of<K extends string> {
  kind: K;
  id: string;
  at: number;
  /** Something of it was left out: of a command's output the beginning. */
  cut?: boolean;
}
export interface UserItem extends Of<"user"> { text: string; images?: number; from?: "pi" | "hic"; /** What was typed here, if pi made more of it. */ typed?: string; /** Names of the files that came along, besides the images. */ files?: string[]; /** For a helper, which hasn't read it yet: it stays at the end until then. */ waits?: boolean; /** Also for one: the main agent wrote it, and not the user. */ by?: "agent"; /** Or another helper, by its id. */ who?: string; /** It needs a reply. */ asks?: boolean }
export interface TextItem extends Of<"text"> { text: string; open?: boolean }
export interface ThinkingItem extends Of<"thinking"> { text: string; open?: boolean; ms?: number | null }
export type Tool = "run" | "read" | "edit" | "write" | "list" | "find" | "search" | "page" | "other";
export interface ToolItem extends Of<"tool"> {
  tool: Tool;
  /** pi's name for it. */
  name?: string;
  /** The command, path, query or address. */
  what?: string;
  state: "running" | "ok" | "error";
  /** The call itself is still being written; `out` is the end of its text so far. */
  writing?: boolean;
  /** Of a helper: it asked another agent something, and there is no reply yet. Those of the conversation are in `asks`. */
  waits?: boolean;
  ms?: number | null;
  add?: number;
  del?: number;
  lines?: number;
  /** So many pictures it gave the model. */
  images?: number;
  /** The end of what it wrote. */
  out?: string;
  results?: Array<{ title?: string; url: string; text?: string; date?: string }>;
  page?: { url: string; title?: string };
}
export interface QuestionItem extends Of<"question"> {
  title?: string;
  text?: string;
  options?: string[];
  /** It takes a text. */
  input?: boolean;
  /** Part of it is only on the computer, so it's only answered there. */
  there?: boolean;
  answer?: string | null;
  by?: "pi" | "hic" | null;
}
export interface NoteItem extends Of<"note"> { text: string; sort?: "error" | "compacted" | "model" | "thinking" | "command" | "other" }
export type Item = UserItem | TextItem | ThinkingItem | ToolItem | QuestionItem | NoteItem;

/** How the server does that answers this session's requests, once it's known: `requests` run or wait there, and `waiting` of them take
 * turns; `speed`: tokens a second of one reply, the average of the last ones; `watts` it draws, `temp` °C at its hottest. */
export interface ServerLoad { state: "ready" | "starting" | "offline" | null; slots: number | null; requests: number | null; waiting: number | null; speed?: number | null; watts: number | null; temp: number | null }

/** `new`: another session began in its place (/new). */
export type Gone = "lost" | "off" | "closed" | "new" | "removed";

/** A message from HIC that pi hasn't read yet. `files`: names. */
export interface Waiting { text: string; cut?: boolean; files?: string[] }

/** An item of the to-do list that pi keeps. `now`: in other words, for while pi is at it. `why`: what a blocked one waits for. */
export interface Todo { text: string; now?: string; state: "open" | "now" | "blocked" | "done"; why?: string }

/** What a session's stream sends. */
export type SessionEvent =
  | { t: "snap"; n: number; items: Item[]; more?: boolean; last?: boolean }
  | { t: "item"; item: Item }
  | { t: "add"; id: string; text: string }
  | { t: "state"; state: SessionState; since?: number | null; ended?: Ended | null; room?: boolean; running?: number }
  | { t: "commands"; list: Command[] }
  | { t: "waits"; list: Waiting[] }
  | { t: "todos"; list: Todo[] }
  | { t: "programs"; list: Program[] }
  | { t: "agents"; list: Helper[]; /** Steps of the conversation that wait for a reply of a helper. */ asks?: string[] }
  | { t: "jobs"; list: Job[] }
  | { t: "facts"; model?: string | null; level?: string | null; context?: Context | null; name?: string; /** The model is one of HIC's. */ own?: boolean }
  | ({ t: "server" } & ServerLoad)
  | { t: "replies"; allowed: boolean; files?: boolean; browse?: boolean; parts?: boolean; interrupt?: boolean; agents?: boolean; steer?: boolean; ready?: boolean; jobs?: boolean }
  | { t: "gone"; why?: Gone };
