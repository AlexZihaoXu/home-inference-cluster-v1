// Typed calls to the web server's API.

import type { Photo, PhotoSet } from "./photos";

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
}

/** Whether the first admin can be created. */
export type Setup = { state: "open"; secondsLeft: number } | { state: "closed" | "done" };

/** An account as admins see it. */
export interface Person extends Account {
  disabled: boolean;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface Invite {
  id: string;
  /** Only for this address. */
  email: string | null;
  createdAt: number;
  expiresAt: number;
}

export interface Bootstrap {
  node: {
    model: string | null;
    maxContext: number | null;
    images: boolean;
    tools: boolean;
    effort: { levels: EffortLevel[]; default: string };
    reachable: boolean;
  };
  incognitoTtlS: number;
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
}

export interface Attachment {
  id: string;
  url: string;
  mime: string;
}

export type MessageStatus = "done" | "streaming" | "stopped" | "interrupted" | "error";

/** An answer's stats (server: web/server/src/stats.ts). Null fields: not reported, never estimated. */
export interface AnswerStats {
  outputTokens: number | null;
  promptTokens: number | null;
  cachedTokens: number | null;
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
  | { kind: "page"; url: string; finalUrl: string | null; title: string; chars: number; cut: boolean; error?: string; id?: string }
  | FileStepView;

export interface FileStepView {
  kind: "file";
  op: "read" | "write" | "edit" | "ls" | "delete";
  path: string;
  /** write, edit: the file after it. */
  id?: string;
  size?: number;
  lines?: number;
  versions?: boolean;
  v?: number;
  created?: boolean;
  edits?: number;
  error?: string;
}

/** A file of the chat, as it stands at the end of the messages shown (server: web/server/src/files/state.ts). */
export interface FileInfo {
  path: string;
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
  history: Array<{ id: string; at: number; restored?: number }>;
}

/** What a reply did with a file. */
export interface FileCardInfo {
  path: string;
  action: "created" | "edited" | "delete";
  id: string;
  v: number;
  ask?: { id: string; status: "open" | "deleted" | "kept" | "gone" };
}

/** A file while the model writes it. */
export interface FileDraft {
  id: string;
  name: "write" | "edit";
  /** "" until it's known. */
  path: string;
  text: string;
  lines: number;
}

export interface Step {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** How much of the reply's text came before this step. */
  at: number;
  status: "running" | "done" | "error";
  view: StepView | null;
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
  status: "running" | "done" | "stopped" | "error";
  thinking: string;
  text: string;
  thinkingMs: number | null;
  startedAt: number;
  steps: Step[];
  rounds?: Round[];
  drafts?: FileDraft[];
}

export interface ChatView {
  chat: ChatSummary;
  messages: ChatMessage[];
  files: FileInfo[];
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
  ) {
    super(message);
  }
}

let signedOut = () => {};
/** Called when a request is refused because the session has ended. */
export const onSignedOut = (f: () => void) => {
  signedOut = f;
};

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: {} };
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
    const error = (data as { error?: { message?: string; field?: string } } | null)?.error;
    if (res.status === 401) signedOut();
    throw new ApiError(res.status, error?.message ?? `HTTP ${res.status}`, error?.field);
  }
  return data as T;
}

type Entered = { user: Account };

export const api = {
  session: () => call<{ product: string; user: Account | null; setup: Setup }>("GET", "/api/session"),
  setup: (a: { name: string; email: string; password: string }) => call<Entered>("POST", "/api/setup", a),
  signIn: (email: string, password: string) => call<Entered>("POST", "/api/sign-in", { email, password }),
  signOut: () => call<{ ok: true }>("POST", "/api/sign-out", {}),
  signOutEverywhere: () => call<{ ok: true }>("POST", "/api/account/sign-out-everywhere", {}),
  checkInvite: (token: string) => call<{ email: string | null; expiresAt: number }>("POST", "/api/invite/check", { token }),
  acceptInvite: (a: { token: string; name: string; email: string; password: string }) => call<Entered>("POST", "/api/invite/accept", a),
  rename: (name: string) => call<Entered>("PATCH", "/api/account", { name }),
  changePassword: (current: string, password: string) => call<Entered>("POST", "/api/account/password", { current, password }),
  people: () => call<{ people: Person[]; invites: Invite[] }>("GET", "/api/admin/people"),
  changePerson: (id: string, change: { disabled: boolean } | { role: Account["role"] }) => call<{ person: Person }>("PATCH", `/api/admin/people/${id}`, change),
  removePerson: (id: string) => call<{ ok: true }>("DELETE", `/api/admin/people/${id}`),
  invite: (email: string) => call<{ invite: Invite; token: string }>("POST", "/api/admin/invites", { email }),
  withdrawInvite: (id: string) => call<{ ok: true }>("DELETE", `/api/admin/invites/${id}`),
  bootstrap: () => call<Bootstrap>("GET", "/api/bootstrap"),
  listChats: () => call<{ chats: ChatSummary[] }>("GET", "/api/chats"),
  search: (q: string) => call<{ results: SearchResult[] }>("GET", `/api/chats/search?q=${encodeURIComponent(q)}`),
  createChat: (incognito: boolean) => call<{ chat: ChatSummary }>("POST", "/api/chats", { incognito }),
  getChat: (id: string) => call<ChatView>("GET", `/api/chats/${id}`),
  updateChat: (id: string, patch: { title?: string; pinned?: boolean }) =>
    call<{ chat: ChatSummary }>("PATCH", `/api/chats/${id}`, patch),
  deleteChat: (id: string) => call<{ ok: true }>("DELETE", `/api/chats/${id}`),
  send: (
    id: string,
    body: { text: string; parentId: string | null; attachments: string[]; effort: string; edit?: boolean; copyAttachmentsFrom?: string; widgets: boolean; widgetValues?: WidgetValues[] },
  ) =>
    call<{ userMessageId: string; messageId: string; runId: string }>("POST", `/api/chats/${id}/messages`, body),
  retry: (id: string, messageId: string, effort: string, widgets: boolean) =>
    call<{ messageId: string; runId: string }>("POST", `/api/chats/${id}/retry`, { messageId, effort, widgets }),
  switchVersion: (id: string, messageId: string) => call<ChatView>("POST", `/api/chats/${id}/switch`, { messageId }),
  branch: (id: string, messageId: string) => call<{ chat: ChatSummary }>("POST", `/api/chats/${id}/branch`, { messageId }),
  fileText: (id: string, file: string) => call<{ id: string; path: string; content: string }>("GET", `/api/chats/${id}/files?id=${file}`),
  /** The pictures of a <photos> tag; answers when they're there. */
  photos: (id: string, message: string, query: string) => call<{ items: Photo[] }>("GET", `/api/chats/${id}/photos?${new URLSearchParams({ message, query })}`),
  /** `id`: the question for delete and keep, the version for restore. `messageId`: the last reply shown. */
  fileAction: (id: string, body: { action: "delete" | "keep" | "restore"; path: string; id: string; messageId: string }) =>
    call<ChatView>("POST", `/api/chats/${id}/files`, body),
  stop: (id: string) => call<{ stopped: boolean }>("POST", `/api/chats/${id}/stop`, {}),
  upload: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return call<{ id: string; url: string; mime: string; size: number }>("POST", "/api/attachments", fd);
  },
};
