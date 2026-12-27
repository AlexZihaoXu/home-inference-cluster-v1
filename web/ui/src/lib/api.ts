// Typed calls to the web server's API.

import type { Photo, PhotoSet } from "./photos";
import { timeZone } from "./time-zone";

export interface EffortLevel {
  id: string;
  label: string;
}

/** Someone's own account. */
export interface Account {
  id: string;
  name: string;
  email: string;
  role: "admin" | "user";
  /** Signed in with a temporary password: nothing else works until they have chosen their own. */
  mustChangePassword: boolean;
  /** Answers to their API keys come at an even pace, too. */
  evenApi: boolean;
  /** For the time the model is told; null: this device's. */
  timeZone: string | null;
}

/** Whether the first admin can be created. */
export type Setup = { state: "open"; secondsLeft: number } | { state: "closed" | "done" };

/** Where people sign in with Google: what the Firebase code needs. */
export interface FirebaseConfig { apiKey: string; authDomain: string; projectId: string; appId: string }

/** A model as a key opens it. `answer`: the most tokens of one answer that the setup scripts give an agent. */
export interface OfferedModel { id: string; name: string; context: number; answer: number; images: boolean }

/** An API key, without the key: that is shown once, when it's made. */
export interface ApiKey {
  id: string;
  name: string;
  /** Its last 4 characters. */
  tail: string;
  /** Switched off by an admin. */
  off: boolean;
  createdAt: number;
  lastUsedAt: number | null;
}

/** An account as admins see it. */
export interface Person extends Account {
  disabled: boolean;
  createdAt: number;
  lastUsedAt: number | null;
}

/** Someone who may sign in with Google. */
export interface Listed {
  /** Null: only the server's config names them, so they can't be taken off. */
  id: string | null;
  email: string;
  /** Who it is, as an admin wrote it. */
  note: string;
  addedAt: number | null;
  /** The admin's name, if they still have an account. */
  addedBy: string | null;
  fromServer: boolean;
  /** The first admin, whom nobody can change. */
  first: boolean;
  /** Null: hasn't signed in yet. */
  person: Person | null;
}
/** `former`: accounts that aren't on the list (any more). */
export interface AllowedList { people: Listed[]; former: Person[] }

/** `about`: such as "American, female". */
export interface Voice { id: string; name: string; about: string }

export interface Bootstrap {
  node: {
    model: string | null;
    /** Its name here: given by an admin, else its id. */
    modelName: string | null;
    maxContext: number | null;
    images: boolean;
    tools: boolean;
    effort: { levels: EffortLevel[]; default: string };
    /** A node can write replies with it now. */
    reachable: boolean;
    /** No node was added yet. */
    none: boolean;
  };
  incognitoTtlS: number;
  /** Those that can read an answer aloud, the default first; none: that isn't there. */
  voices: Voice[];
}

/** What tokens would have cost elsewhere, at today's prices. */
export interface UsageValue {
  /** Null: no model that was used has prices. */
  usd: number | null;
  /** Tokens of models without prices, which aren't in it. */
  unpriced: number;
}
/** One category of use: "chat", "title", or an API key ("key:<id>"). */
export interface UsageCategory {
  id: string;
  kind: "chat" | "title" | "key";
  /** An API key's name. */
  name: string | null;
  /** An API key that is no longer there. */
  deleted: boolean;
  tokens: number;
  requests: number;
  value: UsageValue;
}
export interface UsageSpan {
  start: number;
  end: number;
  /** By category id; one without use is missing. */
  tokens: Record<string, number>;
  /** What it would have cost; null without prices. */
  usd: number | null;
}
/** The average time to the first token over `n` requests, chat titles left out; null: none says. */
export type FirstToken = { ms: number; n: number } | null;
export interface UsageReport {
  /** The first and the last day ("2026-12-22"), in the time zone `tz`. */
  from: string;
  to: string;
  days: number;
  unit: "hour" | "day" | "week" | "month";
  tz: string;
  /** `tokens`: input and output. `cached` is part of the input, `disk` the part of it that came from the node's disk. `estimated`: requests counted without the node's numbers. */
  total: { tokens: number; input: number; cached: number; disk: number; output: number; requests: number; estimated: number; first: FirstToken; value: UsageValue };
  /** Tokens in the period before; null: nothing to compare with. */
  before: number | null;
  categories: UsageCategory[];
  series: UsageSpan[];
  everUsed: boolean;
  anyPrices: boolean;
}
interface PersonFacts { id: string; name: string; email: string; role: Account["role"]; disabled: boolean; createdAt: number; lastUse: number | null }
export interface PersonUsage extends PersonFacts { tokens: number; input: number; cached: number; disk: number; output: number; requests: number; first: FirstToken; value: UsageValue }
/** `removed`: what accounts that are gone have used. */
export type AllUsageReport = UsageReport & { people: PersonUsage[]; removed: Pick<PersonUsage, "tokens" | "input" | "cached" | "disk" | "output" | "requests" | "first" | "value" | "lastUse"> | null };
export type PersonReport = UsageReport & { person: PersonFacts | null };

/** An amount of electricity. `cost` in whole units of the report's currency; null: nothing of it has a price. */
export interface Energy { wh: number; cost: number | null }
/** What the nodes used, for admins. For one person: `total` is theirs, and the parts are empty. */
/** For a million tokens. `most`: it's less than this; how much exactly can't be told. */
export interface TokenRate extends Energy { most?: true }
/** Null: not known (yet). */
export interface ModelRates { id: string; name: string; input: TokenRate | null; cached: TokenRate | null; output: TokenRate | null }
export interface ElectricityReport extends Pick<UsageReport, "from" | "to" | "days" | "unit" | "tz"> {
  /** When measuring began; null: nothing was measured yet. */
  since: number | null;
  /** Null: no price is set. */
  currency: string | null;
  total: Energy;
  /** The part from times without a price. */
  unpricedWh: number;
  idle: Energy | null;
  /** Used by others than this app. */
  other: Energy | null;
  /** Only those with some, the most first. */
  people: Array<Energy & { id: string; name: string }>;
  removed: Energy | null;
  /** What each node drew, the most first; for one person: empty. */
  nodes: Array<Energy & { id: string; name: string }>;
  /** Tokens written since measuring began. */
  output: number;
  /** How many of them a kWh wrote, and what a million of them cost; null where that isn't known. Idle is in everyone's. */
  tokensPerKwh: number | null;
  perMillion: number | null;
  /** What a token of each kind needs, from everyone's replies: the same on each person's page. */
  models: ModelRates[];
  /** `parts`: by account id, "idle", "other" and "removed". */
  series: Array<{ start: number; end: number; total: Energy; parts: Record<string, Energy> }>;
}
/** A price from a time of day ("07:00") until the next piece, in hundredths of the currency for a kWh. */
export interface PricePiece { from: string; price: number }
export interface PriceSheet {
  /** Its first day; it goes on until the next one's. */
  from: string;
  weekday: PricePiece[];
  weekend: PricePiece[];
  /** For each kWh, like the prices. */
  added: number;
  /** These three in percent. */
  losses: number;
  tax: number;
  rebate: number;
}
export interface ElectricityPrice { tz: string; sheets: PriceSheet[]; holidays: string[] }
/** Nodes in the same place have the same prices. */
export interface ElectricityPlace { id: string; name: string; price: ElectricityPrice | null }
export interface ElectricityPlan { currency: string; places: ElectricityPlace[] }
/** `watts`: what all nodes draw now; `cents`: what a kWh costs now, with everything, by place. Null: not known, or no price. `nodes`: the names of those in each place. */
export interface ElectricitySettings { plan: ElectricityPlan; now: { watts: number | null; cents: Record<string, number | null> }; nodes: Record<string, string[]> }
/** A machine without its graphics cards, in watts, and what its power supply passes on, in percent. */
export interface MachineEstimate { idleW: number; workingW: number; efficiency: number }
/** `watts`: what the node draws now. */
export interface NodeElectricity { machine: MachineEstimate; place: string; places: Array<{ id: string; name: string }>; watts: number | null }

/** One request to a model, for admins (server: web/server/src/usage/requests.ts). Never what it said. */
export interface ModelRequest {
  id: number;
  at: number;
  /** Null: a removed account. */
  person: { id: string; name: string } | null;
  category: UsageCategory["kind"];
  /** The API key's name. */
  key: string | null;
  /** That key was deleted since. */
  keyDeleted: boolean;
  model: string;
  modelName: string;
  /** The name of the node it was on last; null: it came to none, or it isn't known. */
  node: string | null;
  /** Whether it is in the usage pages' sums. */
  counts: boolean;
  /** `cached`: the part of it that wasn't read again; `disk`: the part of that from the node's disk (null: the node didn't say). */
  input: number;
  cached: number;
  disk: number | null;
  /** What this turn added to the prompt. */
  added: number | null;
  output: number;
  thinking: number | null;
  /** Counted without the node's numbers. */
  estimated: boolean;
  /** Where most of the prompt came from; null: nothing was read, or the node didn't say. */
  source: "memory" | "disk" | "new" | null;
  // Times in ms. All of what follows is null for requests from before there was this list.
  outcome: "running" | "done" | "stopped" | "failed" | null;
  /** Why it failed, as a code. */
  error: string | null;
  /** In the queue; null while it still waits. */
  waited: number | null;
  /** To the first token, the wait included. */
  first: number | null;
  /** Between its slices. */
  paused: number | null;
  /** Writing, without the pauses. */
  wrote: number | null;
  /** All of it; so far, while it runs. */
  took: number | null;
}
export interface RequestPage {
  /** The newest first. */
  requests: ModelRequest[];
  /** There are older ones. */
  more: boolean;
  /** The ones asked about by id. */
  also: ModelRequest[];
  choices: { people: Array<{ id: string; name: string }>; removed: boolean; keys: Array<{ id: string; name: string; person: string | null; deleted: boolean }>; nodes: Array<{ id: string; name: string }> };
}

/** US dollars for a million tokens. */
export interface Prices { input: number; cached: number; output: number }
export interface ModelCard {
  id: string;
  name: string | null;
  /** The id programs see: made from the name. */
  publicId: string;
  maxContext: number;
  images: boolean;
  tools: boolean;
  thinking: string[];
  prices: Prices | null;
  /** "gone": the node is there, but doesn't list it any more. */
  state: "online" | "offline" | "gone";
  /** The names of the nodes that have it. */
  nodes: string[];
  tokens: number;
  /** Of all tokens, 0 to 1. */
  share: number;
}

export interface ModelList {
  models: ModelCard[];
  /** The one replies use, as an admin chose; null: whichever can be used. */
  chosen: string | null;
  /** The one replies use now. */
  current: string | null;
  shareDays?: number;
}

export type KeyKind = "inference" | "admin" | "web";
export type NodeState = "checking" | "ready" | "loading" | "finishing" | "stopped" | "failed" | "watchdog" | "paused" | "unreachable" | "refused" | "web";
interface Bytes { used: number; total: number }
/** A compute node as admins see it (server: web/server/src/nodes/routes.ts). */
export interface ComputeNode {
  id: string;
  /** Given by an admin; "": it goes by its own. */
  name: string;
  ownName: string;
  address: string;
  createdAt: number;
  state: NodeState;
  /** Why it can't be used. */
  why: string | null;
  /** Why the last thing asked of it didn't happen. */
  trouble: string | null;
  rolledBack: boolean;
  paused: boolean;
  /** Happens as soon as its last reply is written. */
  after: "stop" | "restart" | "remove" | null;
  /** Replies of this app on it. */
  ours: number;
  keys: Record<KeyKind, boolean>;
  /** Stored, but not readable any more. */
  lost: KeyKind[];
  web: { on: boolean; offered: boolean | null };
  models: Array<{ id: string; name: string; maxContext: number }>;
  engine: { state: string | null; name: string | null; version: string | null };
  version: string | null;
  slots: number | null;
  /** Each slot, in tokens; null: the node doesn't say. */
  slotList: Array<{ size: number; filled: number; busy: boolean }> | null;
  running: number | null;
  waiting: number | null;
  tokensPerS: number | null;
  machine: { memory: Bytes | null; memoryFree: number | null; memoryLimit: number | null; gpuMemory: Bytes | null; cpuPct: number | null; gpuPct: number | null; powerW: number | null; hottest: { c: number; part: string } | null; diskFree: number | null } | null;
}
/** What a check found at an address. */
export interface FoundNode {
  name: string;
  version: string | null;
  engine: { name: string | null; version: string | null; state: string } | null;
  models: Array<{ id: string; maxContext: number; slots: number | null; images: boolean; tools: boolean }>;
  keys: Partial<Record<KeyKind, true>>;
  web: { offered: boolean; allowed: boolean };
}
export type SettingValue = string | number | boolean;
export type EngineValues = Record<string, SettingValue>;
export interface EngineOption { type: "integer" | "number" | "boolean" | "string"; description?: string; default?: SettingValue; enum?: Array<string | number>; minimum?: number; maximum?: number; pattern?: string; maxLength?: number }
export interface EngineSettings {
  version: number;
  active: EngineValues;
  /** Saved, for the next start. */
  pending: EngineValues | null;
  schema: Record<string, EngineOption>;
  /** What each token of a slot's size takes, and each slot besides, in bytes; null: the node doesn't say. */
  memory: { token: number; slot: number } | null;
  /** The last ones that didn't start. */
  failed: { settings: EngineValues; error: string; at: number | null } | null;
}
export interface NodeChange { id: number; at: number; who: string | null; nodeId: string; node: string; what: string }
export interface LogLine { seq: number; time: string; text: string }
type NodeKeys = Partial<Record<KeyKind, string | null>>;

export interface NumberSetting {
  value: number;
  /** The config file's, which counts until one is set here. */
  first: number;
  min: number;
  max: number;
}
export interface ServerSettings {
  /** `publicLinks`: 1 or 0. */
  settings: { sliceTokens: NumberSetting; activePeople: NumberSetting; publicLinks: NumberSetting; appName: { value: string; first: string; max: number } };
  /** How fast a reply is written, measured; null when nothing was written since the server started. */
  tokensPerS: number | null;
}

export interface ChatSummary {
  id: string;
  title: string | null;
  incognito: boolean;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  expiresAt: number | null;
  running: boolean;
  /** The model may search one's other chats from this one without asking. */
  searchAllowed?: boolean;
  /** The model gets the location without a tap when it asks for it here: rounded, or exact. */
  locationAllowed?: "near" | "exact" | null;
}

export interface Attachment {
  id: string;
  url: string;
  mime: string;
  /** Where it is among the chat's files. Missing for images from before there were other files. */
  path?: string;
  size?: number;
  upload?: UploadView;
}

/** What an uploaded file is (server: uploadView in web/server/src/app.ts). */
export interface UploadView {
  /** Its attachment's. */
  id: string;
  way: "text" | "document" | "picture" | "binary";
  /** "PDF", "Markdown", "Windows program". */
  label: string;
  /** The same with size, lines and columns: what the model is told. */
  about: string;
  mime: string;
  columns?: number;
  /** What read it. */
  how?: string;
  /** Why it couldn't be read. */
  problem?: string;
  /** What was left out, or what helps. */
  notes?: string[];
  /** A document: what its parts are, and how many. */
  unit?: "page" | "sheet" | "slide" | "chapter" | "file" | "document";
  count?: number;
  sheets?: string[];
  /** Pages, slides or pictures inside that can be looked at. */
  looks?: { kind: "page" | "slide" | "picture"; count: number };
}
/** A part of what the model sees in one. */
export interface UploadPart {
  text: string;
  /** Which part: "Lines 1 to 2,000 of 48,210". */
  note: string;
  next: { part?: number; offset?: number; position?: number } | null;
}
export interface Uploaded { id: string; url: string; name: string; size: number; upload: UploadView; /** It looks as if there are passwords or keys in it. */ secret: boolean }

export type MessageStatus = "done" | "streaming" | "stopped" | "interrupted" | "error";

/** An answer's stats (server: web/server/src/stats.ts). Null fields: not reported, never estimated. */
export interface AnswerStats {
  outputTokens: number | null;
  promptTokens: number | null;
  cachedTokens: number | null;
  newTokens: number | null;
  contextTokens: number | null;
  promptTps: number | null;
  promptReadTokens: number | null;
  promptMs: number | null;
  generationTps: number | null;
  generationSource: "engine" | "measured" | null;
  ttftMs: number | null;
  /** Waiting for the first turn, part of the time to first token. */
  queueMs: number | null;
  /** Waiting for a turn after that, while others were being answered. */
  waitMs: number | null;
  totalMs: number | null;
  effort: string | null;
  /** Model turns in the reply: 1 without tools, one more after each round of tool calls. */
  modelTurns: number;
  /** Time spent running tools; null without tools. */
  toolMs: number | null;
}

/** What a tool step shows (server: web/server/src/steps.ts). */
export type StepView =
  | { kind: "search"; query: string; results: Array<{ title: string; url: string; published: string | null; snippet?: string; id?: string }>; error?: string }
  | { kind: "page"; url: string; finalUrl: string | null; title: string; /** Not known of a page that pi read. */ chars?: number; cut: boolean; error?: string; id?: string; /** The search service whose copy was read, because the site didn't let us in. */ copy?: string }
  | FileStepView
  | PythonStepView
  | ArtifactStepView
  | ChatsStepView
  | AskView
  | PlacesStepView;

/** Places looked up for a map (server: places/tool.ts). `found` is empty when nothing was; for a kind of place it's the nearest ones. */
export interface PlacesStepView {
  kind: "places";
  places: Array<{ asked: string; found: Array<{ name: string; about: string; km?: number }>; weak?: true }>;
  /** Some weren't found because they are outside of this area, the only one with streets and buildings. */
  known?: string;
  /** The address services that knew some of them. */
  from?: string[];
}

/** A question to the person: with choices, or for where they are. It ended the reply (server: ask/). */
export interface AskView {
  kind: "ask";
  about: "choice" | "location";
  question?: string;
  choices?: string[];
  reason?: string;
}
/** A message that answers such a question. Its content is all that the model gets. */
export interface AnswerInfo {
  /** The step that asked. */
  step: string;
  kind: "choice" | "words" | "place" | "town" | "no";
  choice?: number;
  /** "near Reykjavík" */
  near?: string;
  exact?: true;
  /** Shared for all of the chat. */
  always?: true;
}
export interface GivenLocation {
  lat: number;
  lon: number;
  /** In metres. */
  accuracy: number;
  exact?: true;
}
/** The answer as it's sent; own words and a town are the message's text. `by`: a tap for this time or for the chat, or the
 * chat's permission from before. */
export type GivenAnswer = { step: string } & ({ choice: number } | { no: true } | { location: GivenLocation; by: "once" | "always" | "chat" } | object);

/** What a reply did with the person's artifacts (server: steps.ts). */
export interface ArtifactStepView {
  kind: "artifact";
  op: "publish" | "list" | "open";
  /** The artifact, and the version that was made or opened. */
  id?: string;
  title?: string;
  name?: string;
  v?: number;
  created?: boolean;
  /** publish: that version is the same text, so none was made. */
  same?: boolean;
  /** The chat's file: its path, and the state that was published or made. */
  path?: string;
  file?: string;
  added?: number;
  removed?: number;
  query?: string;
  count?: number;
  error?: string;
}

/** A look into one's other chats. `chats`: those that are still there, of `count`. */
export interface ChatsStepView {
  kind: "chats";
  way: "search" | "open";
  /** Only "found" looked at anything. */
  ended: "found" | "denied" | "unanswered" | "stopped" | "failed";
  query?: string;
  /** Allowed for this call only, or for all in this chat. */
  by?: "once" | "chat";
  count?: number;
  /** open: which messages, of how many. */
  from?: number;
  to?: number;
  total?: number;
  chats?: Array<{ id: string; title: string; at: number; pieces?: Array<{ role: "user" | "assistant"; text: string }> }>;
  error?: string;
}
/** What the model wants to do, while it waits for the person's word. */
export interface SearchQuestion {
  id: string;
  way: "search" | "open";
  query?: string;
  title?: string;
  from?: number;
}
export type SearchAnswer = "once" | "chat" | "deny";

/** A run of Python. The code is in the step's arguments. */
export interface PythonStepView {
  kind: "python";
  ended: "done" | "error" | "time" | "memory" | "output" | "broken" | "not run";
  ms?: number;
  /** What ran it: "Python 3.14 in WebAssembly". */
  how: string;
  files?: string[];
  output?: string;
  value?: string;
  /** The traceback, or why it wasn't run. */
  error?: string;
  /** Files of the chat that it made or changed. `upload`: the attachment, of one that isn't a text of the chat's own. */
  made?: Array<{ path: string; id: string; size: number; lines: number; versions: boolean; v: number; created: boolean; title?: string; upload?: string; label?: string; way?: UploadView["way"] }>;
  /** Attachments, with their sizes. */
  pictures?: Array<{ id: string; width: number; height: number }>;
  notes?: string[];
}

export interface FileStepView {
  kind: "file";
  op: "read" | "ls" | "view" | "search" | "write" | "edit" | "move" | "copy" | "delete" | "link";
  path: string;
  /** Which part, or how much was found, in words. */
  note?: string;
  /** move, copy: the new path. */
  to?: string;
  query?: string;
  label?: string;
  /** view: attachments' ids. */
  pictures?: string[];
  /** delete: a folder with so many files. */
  folder?: number;
  title?: string;
  /** write, edit: the file after it. */
  id?: string;
  size?: number;
  lines?: number;
  versions?: boolean;
  v?: number;
  created?: boolean;
  edits?: number;
  /** Lines added and removed, for a file that was there. */
  added?: number;
  removed?: number;
  error?: string;
}

/** A file of the chat, as it stands at the end of the messages shown (server: web/server/src/files/state.ts). */
export interface FileInfo {
  path: string;
  /** Its name for people, such as "Snake Game", if the model gave it one. */
  title?: string | null;
  /** The change whose text is the current one; the text is loaded by it. */
  id: string;
  size: number;
  lines: number;
  /** The model decided that old versions are worth keeping. */
  versions: boolean;
  /** The current version's number. */
  v: number;
  /** The model asked to delete it, and nobody has answered yet. */
  ask: string | null;
  deleted: boolean;
  at: number;
  /** Oldest first; empty without versions. */
  history: Array<{ id: string; at: number; restored?: number; added?: number; removed?: number; /** Of a version that isn't a text. */ size?: number; lines?: number; upload?: UploadView }>;
  /** It isn't a text of the chat's own: as someone uploaded it, or made with Python. */
  upload?: UploadView;
}

/** What a reply did with a file. */
export interface FileCardInfo {
  path: string;
  action: "created" | "edited" | "delete";
  id: string;
  v: number;
  /** Edited: lines added and removed in this reply. */
  added?: number;
  removed?: number;
  ask?: { id: string; status: "open" | "deleted" | "kept" | "gone" };
  /** delete: a folder with so many files. */
  folder?: number;
}

/** A file while the model writes it. */
export interface FileDraft {
  id: string;
  name: "write" | "edit";
  /** "" until it's known. */
  path: string;
  title?: string;
  text: string;
  lines: number;
  /** edit: lines added and removed so far. */
  added?: number;
  removed?: number;
}

export interface Step {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** How much of the reply's text came before this step. */
  at: number;
  status: "running" | "done" | "error";
  /** Of one that isn't done, when there is more to say than that. */
  stage?: "writing" | "asking" | "waiting" | "starting" | "running";
  /** "asking": what is asked. */
  ask?: SearchQuestion;
  view: StepView | null;
  /** While it goes on: the code so far (once it's whole, `args` has it) and what it printed. Never saved. */
  live?: { code?: string; output?: string };
  /** The model turn that made the call. */
  turn?: number;
  /** Not run: the reply had used all its tool calls. */
  skipped?: true;
}

/** One model turn: where its thinking and text start in the reply, and its own thinking time. */
export interface Round {
  thinkingAt: number;
  textAt: number;
  thinkingMs: number | null;
}

export interface Source {
  title: string;
  url: string;
  /** From the search results (replies saved since 2026-12-22). */
  published?: string | null;
  snippet?: string;
  /** Its number ("S3"), which the model cites it by (replies since r12). */
  id?: string;
}

/** The current values of an earlier answer's widget, sent with a message (server: web/server/src/widgets.ts). */
export interface WidgetValues {
  message: string;
  widget: string;
  set: Array<[string, string]>;
  shows: Array<[string, string]>;
}

export interface ChatMessage {
  id: string;
  parentId: string | null;
  role: "user" | "assistant";
  content: string;
  thinking: string;
  thinkingMs: number | null;
  status: MessageStatus;
  error: string | null;
  effort: string | null;
  createdAt: number;
  /** The node's finish reason ("stop", "length", …) once the reply is done. */
  stopReason?: string | null;
  /** Answers only; null for older answers and user messages. */
  stats?: AnswerStats | null;
  /** Tool steps (web search, opened pages); empty without tools. */
  steps?: Step[];
  /** The model turns in order; null for replies without tools or saved before turns were recorded. */
  rounds?: Round[] | null;
  sources?: Source[];
  /** User messages: the widget values that went to the model with it. */
  widgetValues?: WidgetValues[] | null;
  /** User messages: it answers the question of the reply before it. */
  answer?: AnswerInfo | null;
  versions: { index: number; ids: string[] };
  attachments: Attachment[];
  /** Answers: the files it made, changed or asked to delete. */
  files?: FileCardInfo[];
  /** Answers: the pictures found so far, by the query of their tag. */
  photos?: PhotoSet[];
}

export type Phase = "waiting" | "thinking" | "answering" | "tool" | "ended";

export interface RunSnapshot {
  runId: string;
  chatId: string;
  messageId: string;
  seq: number;
  phase: Phase;
  waiting?: boolean;
  ahead?: number | null;
  /** It takes turns with others: how long a round is (ms), and the part of it in which it writes. */
  round?: { ms: number; share: number } | null;
  status: "running" | "done" | "stopped" | "error";
  thinking: string;
  text: string;
  thinkingMs: number | null;
  startedAt: number;
  steps: Step[];
  rounds?: Round[];
  drafts?: FileDraft[];
  progress?: Progress;
}

/** How much of a reply is written so far, while it's written. */
export interface Progress {
  tokens: number;
  /** What was new for the model: the message and the tools' results, once known. */
  input: number | null;
  /** The whole chat as the model has it. */
  context: number | null;
  tps: number | null;
  /** Since the start, when this was sent. */
  ms: number;
}

export interface ChatView {
  chat: ChatSummary;
  messages: ChatMessage[];
  files: FileInfo[];
  /** Every folder there is, also those without a file. */
  folders?: string[];
  run: RunSnapshot | null;
}

export interface SearchResult extends ChatSummary {
  snippet: string | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The form field it's about. */
    readonly field?: string,
    /** Several at once: what is wrong with each. */
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}

let signedOut = () => {};
/** Called when a request is refused because the session has ended. */
export const onSignedOut = (f: () => void) => {
  signedOut = f;
};

/** Sends files, and says how far it is (0 to 1), which fetch can't. `type`: of a file; a form has its own. */
export function sendBody<T>(url: string, body: Blob | FormData, onProgress: (part: number) => void, signal?: AbortSignal, type?: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.responseType = "json";
    if (type) x.setRequestHeader("Content-Type", type);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      const error = (x.response as { error?: { message?: string } } | null)?.error;
      if (x.status === 401) signedOut();
      if (x.status >= 200 && x.status < 300 && x.response) resolve(x.response as T);
      else reject(new ApiError(x.status, error?.message ?? (x.status === 413 ? "This file is too large." : `HTTP ${x.status}`)));
    };
    x.onerror = () => reject(new Error("It couldn't be sent. Is it a folder, or is the connection gone?"));
    signal?.addEventListener("abort", () => x.abort(), { once: true });
    x.send(body);
  });
}

/** One request to the API. Throws an ApiError when it's refused. */
export async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const init: RequestInit = { method, headers: {}, signal };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  const res = await fetch(path, init);
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // no JSON body
  }
  if (!res.ok) {
    const error = (data as { error?: { message?: string; field?: string; fields?: Record<string, string> } } | null)?.error;
    if (res.status === 401) signedOut();
    throw new ApiError(res.status, error?.message ?? `HTTP ${res.status}`, error?.field, error?.fields);
  }
  return data as T;
}

/** A text read aloud: samples from -1 to 1, 24,000 a second. None: there is nothing to say in it. */
export async function sound(body: { text: string; voice: string }, signal: AbortSignal): Promise<Float32Array<ArrayBuffer>> {
  const res = await fetch("/api/read-aloud", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store", signal });
  if (!res.ok) {
    if (res.status === 401) signedOut();
    const error = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error;
    throw new ApiError(res.status, error?.message ?? "Reading aloud isn't available right now. Try again in a moment.");
  }
  const whole = new Int16Array(await res.arrayBuffer());
  return Float32Array.from(whole, (v) => v / 32768);
}

type Entered = { user: Account };
/** delete and keep answer the model's question; the others are the person's own. */
export type FileAction = "delete" | "keep" | "restore" | "move" | "remove" | "folder";

export const api = {
  session: () => call<{ product: string; user: Account | null; setup: Setup; google?: FirebaseConfig }>("GET", "/api/session"),
  setup: (a: { name: string; email: string; password: string }) => call<Entered>("POST", "/api/setup", a),
  signIn: (email: string, password: string) => call<Entered>("POST", "/api/sign-in", { email, password }),
  signInWithGoogle: (token: string) => call<Entered>("POST", "/api/sign-in/google", { token }),
  signOut: () => call<{ ok: true }>("POST", "/api/sign-out", {}),
  signOutEverywhere: () => call<{ ok: true }>("POST", "/api/account/sign-out-everywhere", {}),
  firstPassword: (password: string) => call<Entered>("POST", "/api/account/first-password", { password }),
  rename: (name: string) => call<Entered>("PATCH", "/api/account", { name }),
  setEvenApi: (evenApi: boolean) => call<Entered>("PATCH", "/api/account", { evenApi }),
  setTimeZone: (timeZone: string | null) => call<Entered>("PATCH", "/api/account", { timeZone }),
  changePassword: (current: string, password: string) => call<Entered>("POST", "/api/account/password", { current, password }),
  keys: () => call<{ keys: ApiKey[]; max: number; models: OfferedModel[] }>("GET", "/api/keys"),
  /** `secret`: the key itself, only now. */
  createKey: (name: string) => call<{ key: ApiKey; secret: string }>("POST", "/api/keys", { name }),
  renameKey: (id: string, name: string) => call<{ key: ApiKey }>("PATCH", `/api/keys/${id}`, { name }),
  deleteKey: (id: string) => call<{ ok: true }>("DELETE", `/api/keys/${id}`),
  keysOf: (person: string) => call<{ keys: ApiKey[] }>("GET", `/api/admin/people/${person}/keys`),
  switchKey: (person: string, id: string, off: boolean) => call<{ key: ApiKey }>("PATCH", `/api/admin/people/${person}/keys/${id}`, { off }),
  people: () => call<{ people: Person[] }>("GET", "/api/admin/people"),
  allowed: () => call<AllowedList>("GET", "/api/admin/allowed"),
  /** `people`: lines of "email | name". */
  allow: (people: string) => call<AllowedList>("POST", "/api/admin/allowed", { people }),
  disallow: (id: string) => call<AllowedList>("DELETE", `/api/admin/allowed/${id}`),
  /** The temporary password comes only now. */
  addPerson: (a: { name: string; email: string }) => call<{ person: Person; password: string }>("POST", "/api/admin/people", a),
  newTemporaryPassword: (id: string) => call<{ person: Person; password: string }>("POST", `/api/admin/people/${id}/password`, {}),
  changePerson: (id: string, change: { disabled: boolean } | { role: Account["role"] }) => call<{ person: Person }>("PATCH", `/api/admin/people/${id}`, change),
  removePerson: (id: string) => call<{ ok: true }>("DELETE", `/api/admin/people/${id}`),
  /** `query`: the period and the time zone (usage/period.ts). */
  usage: (query: string) => call<UsageReport>("GET", `/api/usage?${query}`),
  allUsage: (query: string) => call<AllUsageReport>("GET", `/api/admin/usage?${query}`),
  personUsage: (id: string, query: string) => call<PersonReport>("GET", `/api/admin/usage/${id}?${query}`),
  /** One's own. What it cost is only there for admins. */
  ownElectricity: (query: string) => call<ElectricityReport>("GET", `/api/electricity?${query}`),
  electricity: (query: string) => call<ElectricityReport>("GET", `/api/admin/electricity?${query}`),
  /** `id`: also "removed". */
  personElectricity: (id: string, query: string) => call<ElectricityReport>("GET", `/api/admin/electricity/${id}?${query}`),
  electricityPlan: () => call<ElectricitySettings>("GET", "/api/admin/electricity/plan"),
  setElectricityPlan: (plan: ElectricityPlan) => call<ElectricitySettings>("PUT", "/api/admin/electricity/plan", plan),
  /** `query`: the period, the time zone and the filters; `before` and `also` as in the server's routes. */
  requests: (query: string) => call<RequestPage>("GET", `/api/admin/requests?${query}`),
  models: () => call<ModelList>("GET", "/api/admin/models"),
  changeModel: (c: { id: string; name?: string; prices?: Prices | null }) => call<ModelList>("PATCH", "/api/admin/models", c),
  /** Null: whichever can be used. */
  chooseModel: (id: string | null) => call<ModelList>("POST", "/api/admin/models/default", { id }),
  nodes: () => call<{ nodes: ComputeNode[] }>("GET", "/api/admin/nodes"),
  node: (id: string) => call<{ node: ComputeNode }>("GET", `/api/admin/nodes/${id}`),
  /** `node`: a stored one, whose keys count where none are given. */
  checkNode: (n: { address: string; keys: NodeKeys; node?: string }) => call<{ address: string; found: FoundNode }>("POST", "/api/admin/node-check", n),
  addNode: (n: { name: string; address: string; keys: NodeKeys; web: boolean }) => call<{ nodes: ComputeNode[]; id: string }>("POST", "/api/admin/nodes", n),
  changeNode: (id: string, c: { name?: string; address?: string; keys?: NodeKeys; web?: boolean; paused?: boolean }) => call<{ node: ComputeNode }>("PATCH", `/api/admin/nodes/${id}`, c),
  removeNode: (id: string, now: boolean) => call<{ nodes: ComputeNode[] }>("DELETE", `/api/admin/nodes/${id}${now ? "?now=1" : ""}`),
  /** What waits for the last reply doesn't happen after all. */
  cancelNode: (id: string) => call<{ node: ComputeNode }>("POST", `/api/admin/nodes/${id}/cancel`, {}),
  nodeEngine: (id: string, action: "start" | "stop" | "restart", now: boolean) => call<{ node: ComputeNode }>("POST", `/api/admin/nodes/${id}/engine`, { action, now }),
  nodeSettings: (id: string) => call<EngineSettings>("GET", `/api/admin/nodes/${id}/settings`),
  saveNodeSettings: (id: string, version: number, settings: EngineValues) => call<EngineSettings>("PATCH", `/api/admin/nodes/${id}/settings`, { version, settings }),
  nodeElectricity: (id: string) => call<NodeElectricity>("GET", `/api/admin/nodes/${id}/electricity`),
  setNodeElectricity: (id: string, c: { machine: MachineEstimate; place: string }) => call<NodeElectricity>("PUT", `/api/admin/nodes/${id}/electricity`, c),
  nodeLogUrl: (id: string, source: "engine" | "node") => `/api/admin/nodes/${id}/logs?source=${source}&follow=1`,
  nodeChanges: (id?: string) => call<{ changes: NodeChange[] }>("GET", `/api/admin/node-changes${id ? `?node=${id}` : ""}`),
  serverSettings: () => call<ServerSettings>("GET", "/api/admin/settings"),
  /** Null: back to the config file's value. */
  changeServerSettings: (c: Record<string, number | string | null>) => call<ServerSettings>("PATCH", "/api/admin/settings", c),
  bootstrap: () => call<Bootstrap>("GET", "/api/bootstrap"),
  listChats: () => call<{ chats: ChatSummary[] }>("GET", "/api/chats"),
  search: (q: string) => call<{ results: SearchResult[] }>("GET", `/api/chats/search?q=${encodeURIComponent(q)}`),
  createChat: (incognito: boolean) => call<{ chat: ChatSummary }>("POST", "/api/chats", { incognito }),
  getChat: (id: string) => call<ChatView>("GET", `/api/chats/${id}`),
  updateChat: (id: string, patch: { title?: string; pinned?: boolean }) =>
    call<{ chat: ChatSummary }>("PATCH", `/api/chats/${id}`, patch),
  /** `artifacts`: also those that began in it. */
  deleteChat: (id: string, artifacts = false) => call<{ ok: true }>("DELETE", `/api/chats/${id}${artifacts ? "?artifacts=1" : ""}`),
  send: (
    id: string,
    body: { text: string; parentId: string | null; attachments: string[]; effort: string; edit?: boolean; copyAttachmentsFrom?: string; widgets: boolean; widgetValues?: WidgetValues[]; answer?: GivenAnswer },
  ) =>
    call<{ userMessageId: string; messageId: string; runId: string }>("POST", `/api/chats/${id}/messages`, { ...body, timeZone: timeZone() }),
  retry: (id: string, messageId: string, effort: string, widgets: boolean) =>
    call<{ messageId: string; runId: string }>("POST", `/api/chats/${id}/retry`, { messageId, effort, widgets, timeZone: timeZone() }),
  switchVersion: (id: string, messageId: string) => call<ChatView>("POST", `/api/chats/${id}/switch`, { messageId }),
  branch: (id: string, messageId: string) => call<{ chat: ChatSummary }>("POST", `/api/chats/${id}/branch`, { messageId }),
  fileText: (id: string, file: string) => call<{ id: string; path: string; content: string }>("GET", `/api/chats/${id}/files?id=${file}`),
  /** The pictures of a <photos> tag; answers when they're there. */
  photos: (id: string, message: string, query: string) => call<{ items: Photo[] }>("GET", `/api/chats/${id}/photos?${new URLSearchParams({ message, query })}`),
  /** `id`: the question for delete and keep, the version for restore. `messageId`: the last reply shown. */
  fileAction: (id: string, body: { action: FileAction; path: string; id?: string; to?: string; messageId: string }) =>
    call<ChatView>("POST", `/api/chats/${id}/files`, body),
  /** The person's word on searching their other chats. */
  answerSearch: (id: string, question: string, answer: SearchAnswer) => call<{ ok: true }>("POST", `/api/chats/${id}/approval`, { id: question, answer }),
  /** From now on it asks again in this chat. */
  askBeforeLocation: (id: string) => call<{ ok: true }>("DELETE", `/api/chats/${id}/location`),
  askBeforeSearch: (id: string) => call<{ ok: true }>("DELETE", `/api/chats/${id}/approval`),
  stop: (id: string) => call<{ stopped: boolean }>("POST", `/api/chats/${id}/stop`, {}),
  upload: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return call<{ id: string; url: string; mime: string; size: number }>("POST", "/api/attachments", fd);
  },
  /** Any file that isn't an image. `fetch` doesn't tell how far it is. */
  uploadFile: (file: File, onProgress: (part: number) => void, signal: AbortSignal) =>
    sendBody<Uploaded>(`/api/uploads?name=${encodeURIComponent(file.name)}`, file, onProgress, signal, "application/octet-stream"),
  /** Takes back one that isn't sent yet. */
  dropUpload: (id: string) => call<{ ok: true }>("DELETE", `/api/attachments/${id}`),
  uploadPart: (id: string, next: UploadPart["next"]) =>
    call<UploadPart>("GET", `/api/attachments/${id}/part?${new URLSearchParams(Object.entries(next ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}`),
  /** The address of a page's picture; it's made when it's asked for the first time. */
  uploadLook: (id: string, n: number) => call<{ url: string }>("GET", `/api/attachments/${id}/looks/${n}`),
};
