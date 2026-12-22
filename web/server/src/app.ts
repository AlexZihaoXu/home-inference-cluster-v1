// HTTP API, SSE and static files for the web UI.

import { copyFileSync, mkdirSync, unlinkSync } from "node:fs";
import { join, normalize, resolve, sep } from "node:path";
import type { Server } from "bun";
import type { Config } from "./config.ts";
import { newId, Store, type AttachmentRow, type ChatRow, type MessageRow } from "./db.ts";
import { fileNote, Files } from "./files/state.ts";
import { FileSpace, makeFileTools } from "./files/tools.ts";
import { NodeClient, type HistoryItem, type NodeLevel } from "./llm.ts";
import { errorText, parseEventId, RunManager, type Generate, type Run, type WireEvent } from "./runs.ts";
import { deriveStats, parseStats } from "./stats.ts";
import { parseSteps, searchUrlsOf, sourcesOf, uiRounds, uiSteps, type UiSource } from "./steps.ts";
import { selectionsForPath, Tree } from "./tree.ts";
import { AllowedLinks } from "./web/links.ts";
import { numberedSources, SourceIds } from "./web/source-ids.ts";
import { FallbackSearchProvider } from "./web/fallback.ts";
import { ExaProvider, KeenableProvider, ParallelProvider, StubSearchProvider, type SearchProvider } from "./web/search.ts";
import { makeWebTools, SafePageReader, StubPageReader, type PageReader } from "./web/tools.ts";
import { NodeWebProxy, proxiedFetch, proxiedSafeFetch } from "./web/node-proxy.ts";
import { checkHost, mentionsHost, SiteIcons } from "./web/site-icon.ts";
import { frameResponse } from "./widget-frame.ts";
import { parseWidgetValues, readWidgetValues, widgetNote } from "./widgets.ts";

export interface App {
  fetch(req: Request, server: Server<unknown>): Promise<Response>;
  sweep(): void;
  shutdown(): Promise<void>;
  store: Store;
  runs: RunManager;
  node: NodeClient;
}

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function fail(status: number, message: string): Response {
  return json({ error: { message } }, status);
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.slice(from, to));
const IMAGE_TYPES: Array<{ mime: string; ext: string; test: (b: Uint8Array) => boolean }> = [
  { mime: "image/png", ext: "png", test: (b) => b[0] === 0x89 && ascii(b, 1, 4) === "PNG" },
  { mime: "image/jpeg", ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  // PNG and JPEG only: the node and engine refuse WebP and others. The browser converts them first.
];

/** The node's finish reason as pi reports it ("stop", "length", …), from the stored usage. */
function stopReasonOf(usage: string | null): string | null {
  if (!usage) return null;
  try {
    const r = (JSON.parse(usage) as { stopReason?: unknown }).stopReason;
    return typeof r === "string" ? r : null;
  } catch {
    return null;
  }
}

/** The image type from the file's first bytes (the browser's claim isn't trusted). */
export function sniffImage(bytes: Uint8Array): { mime: string; ext: string } | null {
  if (bytes.length < 12) return null;
  const t = IMAGE_TYPES.find((t) => t.test(bytes));
  return t ? { mime: t.mime, ext: t.ext } : null;
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'self'", // only /widget-frame, which app widgets run in (widget-frame.ts); they can't leave it
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

function withSecurityHeaders(res: Response, framed = false): Response {
  const h = res.headers;
  if (!h.has("Content-Security-Policy")) h.set("Content-Security-Policy", CSP);
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "no-referrer");
  // The widget frame says itself who may frame it (frame-ancestors); nothing else may be framed at all.
  if (!framed) h.set("X-Frame-Options", "DENY");
  return res;
}

export function snippetAround(text: string | null, q: string, width = 60): string | null {
  if (!text) return null;
  const flat = text.replace(/\s+/g, " ");
  const i = flat.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return flat.slice(0, width * 2);
  const start = Math.max(0, i - width);
  const end = Math.min(flat.length, i + q.length + width);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

export function createApp(
  config: Config,
  opts: { node?: NodeClient; flushMs?: number; keepMs?: number; webTools?: { search: SearchProvider; pages: PageReader } } = {},
): App {
  mkdirSync(config.dataDir, { recursive: true });
  const filesDir = join(config.dataDir, "attachments");
  mkdirSync(filesDir, { recursive: true });
  const store = new Store(join(config.dataDir, "web.sqlite"));
  const interrupted = store.markInterrupted();
  if (interrupted > 0) console.log(`marked ${interrupted} unfinished repl${interrupted === 1 ? "y" : "ies"} as interrupted`);
  const user = store.ensureDefaultUser(config.userName);
  const node = opts.node ?? new NodeClient(config.node.url, config.node.key, config.node.model, config.maxOutputTokens, config.sliceTokens);
  const ttl = config.incognitoTtlS;
  const uiRoot = resolve(config.uiDir);
  // The web tools send their requests through a node's web proxy when one is configured and works, else from here.
  const proxy = config.webTools === "real" && config.webProxy.length > 0 ? new NodeWebProxy(config.webProxy) : null;
  if (proxy) console.log(`web tools: through the web proxy of ${config.webProxy.map((n) => n.name).join(", ")} (own connection as fallback)`);
  const searchFetch = proxy ? proxiedFetch(proxy) : undefined;
  // Site icons for the source chips (web/site-icon.ts): the same safe fetch as open_page, small limits.
  const siteIcons = new SiteIcons({
    fetch: (u) => proxiedSafeFetch(proxy, u, { timeoutMs: 5000, maxBytes: 100_000, maxRedirects: 3, accept: "image/avif,image/webp,image/png,image/*;q=0.8,*/*;q=0.1" }),
  });
  const exa = new ExaProvider({ apiKey: config.exaKey, fetch: searchFetch });
  const parallel = new ParallelProvider({ fetch: searchFetch });
  const keenable = new KeenableProvider({ fetch: searchFetch });
  const web =
    opts.webTools ??
    (config.webTools === "real"
      ? {
          search: new FallbackSearchProvider(
            config.exaKey ? [exa, parallel, keenable] : [parallel, keenable, exa],
            { onFallback: (from, to, why) => console.log(`web_search: ${from} failed (${why.slice(0, 120)}); trying ${to}`) },
          ),
          pages: new SafePageReader({ proxy }),
        }
      : config.webTools === "stub"
        ? { search: new StubSearchProvider(700), pages: new StubPageReader(700) }
        : null);

  const runs = new RunManager({
    newId: () => newId(12),
    flushMs: opts.flushMs,
    keepMs: opts.keepMs,
    persistence: {
      flush(run, rows) {
        store.updatePartial(run.messageId, run.text, run.thinking, run.thinkingMs, run.storedSteps());
        store.saveRunEvents(run.id, rows, run.seq);
      },
      finish(run) {
        store.finishMessage(run.messageId, {
          content: run.text, thinking: run.thinking, thinkingMs: run.thinkingMs,
          status: run.status === "running" ? "interrupted" : run.status, error: run.error, usage: run.usage,
          stats: run.stats(),
          steps: run.storedSteps(),
        });
        store.finishRun(run.id, run.status, run.seq);
        store.touchChat(run.chatId, ttl);
      },
    },
    // Chat titles are written by the model after the first good reply.
    afterEnd: async (run, signal) => {
      const chat = store.getChat(run.chatId, user.id);
      if (!chat || chat.title || run.status !== "done") return;
      const msg = store.getMessage(run.messageId);
      const parent = msg?.parent_id ? store.getMessage(msg.parent_id) : null;
      if (!msg || !parent) return;
      try {
        const title = await node.title(parent.content || "(an image)", msg.content, run.chatId, signal);
        if (title && store.getChat(run.chatId, user.id)) {
          store.setTitle(run.chatId, title);
          run.emit("title", { title });
        }
      } catch (err) {
        console.warn("title: failed:", errorText(err));
      }
    },
  });

  node.refresh().catch((err) => console.warn("node: /v1/models failed:", errorText(err)));

  // ---- helpers ----

  function chatOr404(id: string): ChatRow {
    const c = store.getChat(id, user.id);
    if (!c) throw new HttpError(404, "chat not found");
    return c;
  }

  const attachmentUrl = (a: AttachmentRow) => `/api/attachments/${a.id}`;

  function chatSummary(c: ChatRow) {
    return {
      id: c.id, title: c.title, incognito: c.incognito === 1, pinned: c.pinned_at !== null,
      createdAt: c.created_at, updatedAt: c.updated_at, expiresAt: c.expires_at, running: !!runs.active(c.id),
    };
  }

  function chatView(c: ChatRow) {
    const rows = store.messagesOf(c.id);
    const tree = new Tree(rows);
    const path = tree.pathTo(tree.resolveLeaf(c.current_leaf_id));
    const atts = new Map<string, AttachmentRow[]>();
    for (const a of store.attachmentsOf(c.id)) {
      if (!a.message_id) continue;
      const l = atts.get(a.message_id) ?? [];
      l.push(a);
      atts.set(a.message_id, l);
    }
    const run = runs.get(c.id);
    const files = new Files(store.fileRows(c.id), path.map((m) => m.id));
    /** Sources by number from the replies so far on the path: a later reply may cite them again. */
    let numbered = new Map<string, UiSource>();
    return {
      chat: chatSummary(c),
      messages: path.map((m) => {
        const before = numbered;
        const sib = tree.siblingsOf(m.id);
        const steps = m.role === "assistant" ? parseSteps(m.steps) : null;
        if (steps) numbered = new Map([...numbered, ...numberedSources(steps)]);
        return {
          id: m.id, parentId: m.parent_id, role: m.role, content: m.content, thinking: m.thinking,
          thinkingMs: m.thinking_ms, status: m.status, error: m.error, effort: m.effort, createdAt: m.created_at,
          stopReason: stopReasonOf(m.usage),
          stats: m.role === "assistant" ? deriveStats(parseStats(m.stats)) : null,
          steps: uiSteps(steps, m.status === "streaming"), // a call saved before its result is still running
          rounds: uiRounds(steps),
          sources: m.role === "assistant" ? sourcesOf(steps, m.content, before) : [],
          widgetValues: parseWidgetValues(m.widget_values),
          versions: { index: sib.findIndex((s) => s.id === m.id), ids: sib.map((s) => s.id) },
          attachments: (atts.get(m.id) ?? []).map((a) => ({ id: a.id, url: attachmentUrl(a), mime: a.mime })),
          files: files.cards.get(m.id) ?? [],
        };
      }),
      files: [...files.all.values()].map((f) => ({
        path: f.path, id: f.id, size: f.size, lines: f.lines, versions: f.versions, v: f.history.length, ask: f.ask, deleted: f.deleted,
        at: f.history[f.history.length - 1]!.at,
        history: f.versions ? f.history.map((h) => ({ id: h.id, at: h.at, ...(h.restored ? { restored: h.restored } : {}) })) : [],
      })),
      run: run && !run.closed ? run.snapshot() : null,
    };
  }

  async function historyFor(path: MessageRow[], files: Files): Promise<HistoryItem[]> {
    const items: HistoryItem[] = [];
    for (const m of path) {
      const notes = m.role === "user" ? widgetNote(parseWidgetValues(m.widget_values)) + fileNote(files, m.parent_id) : "";
      const item: HistoryItem = { role: m.role, text: m.content + notes, timestamp: m.created_at };
      if (m.role === "assistant") item.steps = parseSteps(m.steps);
      if (m.role === "user") {
        const atts = store.attachmentsOfMessage(m.id);
        if (atts.length) {
          item.images = [];
          for (const a of atts) {
            const f = Bun.file(join(filesDir, a.file));
            if (await f.exists()) item.images.push({ data: Buffer.from(await f.arrayBuffer()).toString("base64"), mimeType: a.mime });
          }
        }
      }
      items.push(item);
    }
    return items;
  }

  /** The chat's files as they stand at the end of a path, and how to change them there (the change belongs to `messageId`). */
  function fileSpace(chatId: string, path: readonly MessageRow[], messageId: string): FileSpace {
    return new FileSpace(new Files(store.fileRows(chatId), path.map((m) => m.id)), {
      add: (c) => store.addFileRow(chatId, messageId, c),
      content: (id) => store.fileText(chatId, id)?.content ?? null,
      stored: () => store.fileBytes(chatId),
    });
  }

  function showLeaf(chatId: string, leafId: string) {
    const tree = new Tree(store.messagesOf(chatId));
    store.setSelectedChildren(selectionsForPath(tree.pathTo(leafId)));
    store.setCurrentLeaf(chatId, leafId);
  }

  /** Start writing the reply `a` (already stored with status streaming). */
  function beginRun(chat: ChatRow, a: MessageRow, effort: NodeLevel, widgets: boolean): Run {
    const path = new Tree(store.messagesOf(chat.id)).pathTo(a.parent_id);
    const generate: Generate = async (signal, sink) => {
      const space = fileSpace(chat.id, path, a.id);
      const history = await historyFor(path, space.files);
      // open_page may only open links from the user's messages and the search results on this path
      // (and from this reply's own searches, added as they come in).
      const tools = makeFileTools(space);
      if (web) {
        const allowed = new AllowedLinks();
        const ids = new SourceIds();
        for (const m of path) {
          if (m.role === "user") allowed.addText(m.content);
          else {
            const steps = parseSteps(m.steps);
            for (const u of searchUrlsOf(steps)) allowed.add(u);
            ids.addSteps(steps);
          }
        }
        tools.push(...makeWebTools({ search: web.search, pages: web.pages, allowed, ids }));
      }
      return node.generate({ history, effort, sessionId: chat.id, signal, sink, tools, widgets });
    };
    const run = runs.start(chat.id, a.id, effort, generate);
    store.insertRun({ id: run.id, chat_id: chat.id, message_id: a.id, effort });
    return run;
  }

  async function readJson(req: Request): Promise<Record<string, unknown>> {
    const ct = req.headers.get("content-type") ?? "";
    if (!ct.startsWith("application/json")) throw new HttpError(415, "send JSON");
    let v: unknown;
    try {
      v = await req.json();
    } catch {
      throw new HttpError(400, "invalid JSON");
    }
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, "expected a JSON object");
    return v as Record<string, unknown>;
  }

  function removeFiles(files: string[]) {
    for (const f of files) {
      try {
        unlinkSync(join(filesDir, f));
      } catch {
        // already gone
      }
    }
  }

  /** Copy a message's images (files too) to another message. Returns the new file names. */
  function copyAttachments(fromMessageId: string, toChatId: string, toMessageId: string): string[] {
    const files: string[] = [];
    for (const a of store.attachmentsOfMessage(fromMessageId)) {
      const file = `${newId()}.${a.file.split(".").pop()}`;
      copyFileSync(join(filesDir, a.file), join(filesDir, file));
      files.push(file);
      store.insertAttachment({ ...a, id: newId(), chat_id: toChatId, message_id: toMessageId, file, created_at: Date.now() });
    }
    return files;
  }

  function assertIdle(chatId: string) {
    runs.endNow(chatId);
    if (runs.isBusy(chatId)) throw new HttpError(409, "a reply is still being written");
  }

  // ---- handlers ----

  function send(chat: ChatRow, body: Record<string, unknown>) {
    assertIdle(chat.id);
    const text = typeof body.text === "string" ? body.text : "";
    const attIds = Array.isArray(body.attachments) ? body.attachments.filter((x): x is string => typeof x === "string").slice(0, 10) : [];
    if (!text.trim() && attIds.length === 0) throw new HttpError(400, "empty message");
    if (text.length > 400_000) throw new HttpError(413, "message too long");
    const parentId = typeof body.parentId === "string" ? body.parentId : null;
    if (parentId) {
      const p = store.getMessage(parentId);
      if (!p || p.chat_id !== chat.id) throw new HttpError(400, "unknown parent message");
      if (p.role !== "assistant") throw new HttpError(400, "a message must follow a reply");
    } else if (store.messagesOf(chat.id).length > 0 && body.edit !== true) {
      throw new HttpError(400, "parentId is required in a chat with messages");
    }
    for (const id of attIds) {
      const a = store.getAttachment(id, user.id);
      if (!a || a.message_id) throw new HttpError(400, "unknown attachment");
    }
    const effort = node.pickEffort(body.effort);
    const values = readWidgetValues(body.widgetValues);
    const u = store.insertMessage({
      chat_id: chat.id, parent_id: parentId, role: "user", content: text, thinking: "", thinking_ms: null,
      status: "done", error: null, effort: null, usage: null, widget_values: values && JSON.stringify(values),
    });
    if (attIds.length) store.attachToMessage(attIds, user.id, chat.id, u.id);
    // Editing a message keeps its images.
    const from = typeof body.copyAttachmentsFrom === "string" ? store.getMessage(body.copyAttachmentsFrom) : null;
    if (from && from.chat_id === chat.id && from.role === "user") copyAttachments(from.id, chat.id, u.id);
    const a = store.insertMessage({
      chat_id: chat.id, parent_id: u.id, role: "assistant", content: "", thinking: "", thinking_ms: null,
      status: "streaming", error: null, effort, usage: null,
    });
    showLeaf(chat.id, a.id);
    store.touchChat(chat.id, ttl);
    const run = beginRun(chat, a, effort, body.widgets === true);
    return json({ userMessageId: u.id, messageId: a.id, runId: run.id }, 202);
  }

  function retry(chat: ChatRow, body: Record<string, unknown>) {
    assertIdle(chat.id);
    const target = typeof body.messageId === "string" ? store.getMessage(body.messageId) : null;
    if (!target || target.chat_id !== chat.id || target.role !== "assistant" || !target.parent_id) {
      throw new HttpError(400, "pick a reply to retry");
    }
    const effort = node.pickEffort(body.effort ?? target.effort);
    const a = store.insertMessage({
      chat_id: chat.id, parent_id: target.parent_id, role: "assistant", content: "", thinking: "", thinking_ms: null,
      status: "streaming", error: null, effort, usage: null,
    });
    showLeaf(chat.id, a.id);
    store.touchChat(chat.id, ttl);
    const run = beginRun(chat, a, effort, body.widgets === true);
    return json({ messageId: a.id, runId: run.id }, 202);
  }

  function switchVersion(chat: ChatRow, body: Record<string, unknown>) {
    const id = typeof body.messageId === "string" ? body.messageId : "";
    const m = store.getMessage(id);
    if (!m || m.chat_id !== chat.id) throw new HttpError(400, "unknown message");
    const tree = new Tree(store.messagesOf(chat.id));
    showLeaf(chat.id, tree.leafFrom(id));
    store.extendIncognito(chat.id, ttl);
    return json(chatView(store.getChat(chat.id, user.id)!));
  }

  function branch(chat: ChatRow, body: Record<string, unknown>) {
    const id = typeof body.messageId === "string" ? body.messageId : "";
    const m = store.getMessage(id);
    if (!m || m.chat_id !== chat.id) throw new HttpError(400, "unknown message");
    if (m.status === "streaming") throw new HttpError(409, "that reply is still being written");
    const path = new Tree(store.messagesOf(chat.id)).pathTo(id);
    const copy = store.createChat(user.id, chat.incognito === 1, ttl);
    const copied: string[] = [];
    try {
      store.db.transaction(() => {
        let parent: string | null = null;
        const messages = new Map<string, string>();
        for (const src of path) {
          const row: MessageRow = store.insertMessage({
            chat_id: copy.id, parent_id: parent, role: src.role, content: src.content, thinking: src.thinking,
            thinking_ms: src.thinking_ms, status: src.status, error: src.error, effort: src.effort, usage: src.usage,
            stats: src.stats, steps: src.steps, widget_values: src.widget_values,
          });
          copied.push(...copyAttachments(src.id, copy.id, row.id));
          parent = row.id;
          messages.set(src.id, row.id);
        }
        store.copyFileRows(chat.id, copy.id, messages);
        if (parent) showLeaf(copy.id, parent);
        if (chat.title) store.setTitle(copy.id, chat.title);
      })();
    } catch (err) {
      removeFiles(copied);
      store.deleteChat(copy.id);
      throw err;
    }
    store.touchChat(copy.id, ttl);
    return json({ chat: chatSummary(store.getChat(copy.id, user.id)!) }, 201);
  }

  /** A file's text, by the change that made it (any version of any branch of this chat). As JSON, always: what the
   * model wrote is never served as a page from here. */
  function fileText(chat: ChatRow, id: string) {
    const f = store.fileText(chat.id, id);
    if (!f) throw new HttpError(404, "that version of the file isn't here any more");
    return json({ id, path: f.path, content: f.content });
  }

  /** What the user does with a file: answer "Delete …?", or bring a version back. It belongs to the reply on
   * screen, and the next message tells the model (fileNote). */
  function fileAction(chat: ChatRow, body: Record<string, unknown>) {
    if (runs.active(chat.id)) throw new HttpError(409, "a reply is still being written");
    const tree = new Tree(store.messagesOf(chat.id));
    const path = tree.pathTo(tree.resolveLeaf(chat.current_leaf_id));
    const leaf = path[path.length - 1];
    if (!leaf || leaf.role !== "assistant" || leaf.id !== body.messageId) throw new HttpError(409, "the chat has changed; reload the page");
    const space = fileSpace(chat.id, path, leaf.id);
    const [name, id] = [String(body.path ?? ""), String(body.id ?? "")];
    try {
      if (body.action === "delete" || body.action === "keep") space.answer(name, id, body.action);
      else if (body.action === "restore") space.restore(name, id);
      else throw new HttpError(400, "unknown action");
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(409, errorText(err));
    }
    store.extendIncognito(chat.id, ttl);
    return json(chatView(store.getChat(chat.id, user.id)!));
  }

  async function upload(req: Request) {
    const len = Number(req.headers.get("content-length") ?? "0");
    if (len > config.maxUploadBytes + 64 * 1024) throw new HttpError(413, "image too large");
    let form: Awaited<ReturnType<Request["formData"]>>;
    try {
      form = await req.formData();
    } catch {
      throw new HttpError(400, "send multipart/form-data with a file");
    }
    const file = form.get("file");
    if (!(file instanceof Blob)) throw new HttpError(400, "missing file");
    if (file.size > config.maxUploadBytes) throw new HttpError(413, "image too large");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const kind = sniffImage(bytes);
    if (!kind) throw new HttpError(415, "only PNG and JPEG images (the page converts other formats before upload)");
    const id = newId();
    const name = `${id}.${kind.ext}`;
    await Bun.write(join(filesDir, name), bytes);
    const row: AttachmentRow = { id, user_id: user.id, chat_id: null, message_id: null, mime: kind.mime, size: bytes.length, file: name, created_at: Date.now(), position: 0 };
    store.insertAttachment(row);
    return json({ id, url: attachmentUrl(row), mime: kind.mime, size: bytes.length }, 201);
  }

  /** A site's icon, for a host found in the user's own replies' steps; 204 when there's none (the chip shows a letter). */
  async function siteIcon(raw: string): Promise<Response> {
    let host: string;
    try {
      host = checkHost(raw);
    } catch {
      return noIcon("no-store");
    }
    if (config.webTools !== "real") return noIcon("no-store");
    const known = () => store.stepsMentioning(user.id, host).some((t) => mentionsHost(t, host));
    if (!known()) {
      // A reply that's running saves its steps every second: save now and look again.
      runs.flushAll();
      if (!known()) return noIcon("no-store");
    }
    const icon = await siteIcons.get(host);
    if (!icon) return noIcon("private, max-age=86400");
    return new Response(icon.body, {
      headers: {
        "Content-Type": icon.mime,
        "Cache-Control": "private, max-age=604800",
        "Content-Disposition": "inline",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  }
  // 204, not 404: a missing icon is normal (the letter stays), and the browser logs no error for it.
  function noIcon(cache: string): Response {
    return new Response(null, { status: 204, headers: { "Cache-Control": cache } });
  }

  function attachment(id: string): Response {
    const a = store.getAttachment(id, user.id);
    if (!a) return fail(404, "not found");
    return new Response(Bun.file(join(filesDir, a.file)), {
      headers: {
        "Content-Type": a.mime,
        "Cache-Control": "private, max-age=31536000, immutable",
        "Content-Disposition": "inline",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  }

  /**
   * SSE for a chat's run. Reconnects send Last-Event-ID ("<runId>:<seq>"); the missed events are
   * replayed when the run still matches, else the client gets a snapshot. A disconnect only
   * detaches the listener.
   */
  function stream(req: Request, server: Server<unknown>, chat: ChatRow): Response {
    server.timeout(req, 0); // Bun closes idle connections after 10 s by default, even mid-stream.
    const url = new URL(req.url);
    const last = parseEventId(req.headers.get("last-event-id") ?? url.searchParams.get("last"));
    const run = runs.get(chat.id);
    if (chat.incognito) store.extendIncognito(chat.id, ttl);
    const enc = new TextEncoder();
    let cleanup = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true;
        let detach = () => {};
        let ping: ReturnType<typeof setInterval> | undefined;
        const close = () => {
          if (!open) return;
          open = false;
          cleanup();
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        cleanup = () => {
          detach();
          if (ping) clearInterval(ping);
        };
        const write = (s: string) => {
          if (!open) return;
          try {
            controller.enqueue(enc.encode(s));
          } catch {
            close();
          }
        };
        const sendEvent = (r: Run, e: WireEvent) => {
          write(`${e.seq ? `id: ${r.id}:${e.seq}\n` : ""}event: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`);
          if (e.type === "closed") close();
        };
        write("retry: 1500\n\n");
        if (!run) {
          write("event: idle\ndata: {}\n\n");
          close();
          return;
        }
        const after = last && last.runId === run.id ? last.seq : null;
        const att = run.attach(after, (e, r) => sendEvent(r, e));
        detach = att.detach;
        if (att.replay) {
          for (const e of att.replay) sendEvent(run, e);
          for (const e of run.draftEvents()) sendEvent(run, e);
        } else {
          write(`id: ${run.id}:${run.seq}\nevent: snapshot\ndata: ${JSON.stringify(run.snapshot())}\n\n`);
          if (run.closed) write(`id: ${run.id}:${run.seq}\nevent: closed\ndata: {}\n\n`);
        }
        if (run.closed) {
          close();
          return;
        }
        ping = setInterval(() => write(": ping\n\n"), 15_000);
      },
      cancel() {
        cleanup(); // the client went away; the run goes on
      },
    });
    return new Response(body, {
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
    });
  }

  // ---- static UI ----

  async function staticFile(pathname: string): Promise<Response> {
    let rel: string;
    try {
      rel = normalize(decodeURIComponent(pathname)).replace(/^[/\\]+/, "");
    } catch {
      return fail(400, "bad path");
    }
    const full = resolve(uiRoot, rel);
    if (rel && rel !== "index.html" && full.startsWith(uiRoot + sep)) {
      const f = Bun.file(full);
      if (await f.exists()) {
        const immutable = rel.startsWith("assets/");
        return new Response(f, { headers: { "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache" } });
      }
      if (rel.startsWith("assets/")) return fail(404, "not found");
    }
    const index = Bun.file(join(uiRoot, "index.html"));
    if (!(await index.exists())) return new Response("UI not built", { status: 503 });
    return new Response(index, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
  }

  // ---- request guard: DNS rebinding and cross-site writes ----

  function guard(req: Request): Response | null {
    const host = req.headers.get("host") ?? "";
    if (config.allowedHosts.length && !config.allowedHosts.includes(host)) return fail(421, "unknown host");
    if (req.method !== "GET" && req.method !== "HEAD") {
      const origin = req.headers.get("origin");
      if (origin !== null) {
        let same = false;
        try {
          same = new URL(origin).host === host;
        } catch {
          same = false;
        }
        if (!same) return fail(403, "cross-site request refused");
      } else if (req.headers.get("sec-fetch-site") === "cross-site") {
        return fail(403, "cross-site request refused");
      }
    }
    return null;
  }

  async function route(req: Request, server: Server<unknown>): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    const m = req.method;

    if (p === "/healthz") return json({ status: "up" });
    if (!p.startsWith("/api/")) {
      if (m !== "GET" && m !== "HEAD") return fail(405, "method not allowed");
      return staticFile(p);
    }

    if (p === "/api/bootstrap" && m === "GET") {
      try {
        await node.refresh();
      } catch {
        // shown through node.reachable
      }
      return json({ product: config.productName, user: { name: user.name }, node: node.status(), incognitoTtlS: ttl });
    }
    if (p === "/api/chats" && m === "GET") return json({ chats: store.listChats(user.id).map(chatSummary) });
    if (p === "/api/chats/search" && m === "GET") {
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
      if (!q) return json({ results: [] });
      return json({ results: store.searchChats(user.id, q).map((c) => ({ ...chatSummary(c), snippet: snippetAround(c.snippet, q) })) });
    }
    if (p === "/api/chats" && m === "POST") {
      const body = await readJson(req);
      return json({ chat: chatSummary(store.createChat(user.id, body.incognito === true, ttl)) }, 201);
    }
    if (p === "/api/site-icon" && m === "GET") return siteIcon(url.searchParams.get("host") ?? "");
    if (p === "/api/attachments" && m === "POST") return upload(req);
    const att = /^\/api\/attachments\/([A-Za-z0-9]{1,32})$/.exec(p);
    if (att && m === "GET") return attachment(att[1]!);

    const cm = /^\/api\/chats\/([A-Za-z0-9]{1,32})(?:\/([a-z]+))?$/.exec(p);
    if (cm) {
      const chat = chatOr404(cm[1]!);
      const action = cm[2] ?? "";
      if (action === "" && m === "GET") {
        if (chat.incognito) store.extendIncognito(chat.id, ttl);
        return json(chatView(chat));
      }
      if (action === "" && m === "PATCH") {
        const body = await readJson(req);
        if (typeof body.title === "string") {
          const t = body.title.trim().slice(0, 200);
          if (!t) throw new HttpError(400, "empty title");
          store.setTitle(chat.id, t);
        }
        if (typeof body.pinned === "boolean") store.setPinned(chat.id, body.pinned);
        return json({ chat: chatSummary(store.getChat(chat.id, user.id)!) });
      }
      if (action === "" && m === "DELETE") {
        runs.forget(chat.id);
        removeFiles(store.deleteChat(chat.id));
        return json({ ok: true });
      }
      if (action === "messages" && m === "POST") return send(chat, await readJson(req));
      if (action === "retry" && m === "POST") return retry(chat, await readJson(req));
      if (action === "switch" && m === "POST") return switchVersion(chat, await readJson(req));
      if (action === "branch" && m === "POST") return branch(chat, await readJson(req));
      if (action === "files" && m === "GET") return fileText(chat, url.searchParams.get("id") ?? "");
      if (action === "files" && m === "POST") return fileAction(chat, await readJson(req));
      if (action === "stop" && m === "POST") return json({ stopped: runs.stop(chat.id) });
      if (action === "stream" && m === "GET") return stream(req, server, chat);
    }
    return fail(404, "not found");
  }

  return {
    store,
    runs,
    node,
    async fetch(req, server) {
      // The container health check calls /healthz on 127.0.0.1, which isn't an allowed host.
      if (new URL(req.url).pathname === "/healthz") return json({ status: "up" });
      const blocked = guard(req);
      if (blocked) return withSecurityHeaders(blocked);
      if (new URL(req.url).pathname === "/widget-frame" && req.method === "GET") return withSecurityHeaders(frameResponse(), true);
      try {
        return withSecurityHeaders(await route(req, server));
      } catch (err) {
        if (err instanceof HttpError) return withSecurityHeaders(fail(err.status, err.message));
        console.error("request failed:", req.method, new URL(req.url).pathname, errorText(err));
        return withSecurityHeaders(fail(500, "internal error"));
      }
    },
    sweep() {
      const now = Date.now();
      for (const id of store.expiredIncognito(now)) {
        if (runs.isBusy(id)) {
          store.extendIncognito(id, ttl);
          continue;
        }
        runs.forget(id);
        removeFiles(store.deleteChat(id));
      }
      for (const id of store.emptyChatsOlderThan(now - 3600_000)) {
        if (!runs.isBusy(id)) removeFiles(store.deleteChat(id));
      }
      removeFiles(store.deleteOrphanAttachments(now - 3600_000));
    },
    async shutdown() {
      runs.shutdown();
      await node.queue?.shutdown(); // (tests bring their own node)
      store.close();
    },
  };
}
