// HTTP API, SSE and static files for the web UI.

import { copyFileSync, linkSync, mkdirSync, unlinkSync } from "node:fs";
import { join, normalize, resolve, sep } from "node:path";
import type { Server, WebSocketHandler } from "bun";
import { AllowedPeople } from "./accounts/allowed.ts";
import { clockFor, clockNote } from "./accounts/clock.ts";
import { type FetchKeys, GoogleKeys } from "./accounts/google.ts";
import { accountRoutes, clientAddress, SessionCookie, Setup } from "./accounts/routes.ts";
import { Accounts } from "./accounts/store.ts";
import { Approvals } from "./chat-search/approvals.ts";
import { Finder } from "./chat-search/finder.ts";
import { approvalRoutes } from "./chat-search/routes.ts";
import { makeChatTools } from "./chat-search/tools.ts";
import type { Config } from "./config.ts";
import { addressOf, connectScript } from "./connect/scripts.ts";
import { newId, Store, type AttachmentRow, type ChatRow, type MessageRow } from "./db.ts";
import { about, filesIntro } from "./files/intro.ts";
import { extOf, shownType } from "./files/kind.ts";
import { freePath, UPLOADS, uploadName } from "./files/paths.ts";
import { partText, readCells, readParts } from "./files/parts.ts";
import { readHex, readText } from "./files/reading.ts";
import { rangeOf, saveAs } from "./range.ts";
import { fileNote, Files, type Upload } from "./files/state.ts";
import { type Delta, delta, sum } from "./files/delta.ts";
import { ArtifactFeed } from "./artifacts/feed.ts";
import { askedIn, parseAnswer, readAnswer, saysWhere } from "./ask/answers.ts";
import { askRoutes } from "./ask/routes.ts";
import { makeAskTools } from "./ask/tools.ts";
import { artifactKeyRoutes, artifactRoutes } from "./artifacts/routes.ts";
import { Artifacts } from "./artifacts/store.ts";
import { makeArtifactTools } from "./artifacts/tools.ts";
import { FileSpace, LIMITS, makeFileTools } from "./files/tools.ts";
import { Energy } from "./electricity/energy.ts";
import { TokenEnergy } from "./electricity/tokens.ts";
import { Meter } from "./electricity/meter.ts";
import { Plans } from "./electricity/plan.ts";
import { electricityRoutes } from "./electricity/routes.ts";
import { type Call, fail, HttpError, json, matchRoute, type Me, ownChat, readJson, type Route, signedIn } from "./http.ts";
import { cameOverHttp, toHttps } from "./https.ts";
import { checkImages, ImageRoom, leftOutNote, newestThatFit, REQUEST_IMAGES, sniffImage } from "./images.ts";
import { keyRoutes } from "./keys/routes.ts";
import { Keys } from "./keys/store.ts";
import { NodeClient, type HistoryItem, type NodeLevel } from "./llm.ts";
import { Models } from "./models.ts";
import { bringFirstNodes } from "./nodes/first.ts";
import type { NodeTimes } from "./nodes/node.ts";
import { NodePool } from "./nodes/pool.ts";
import { nodeRoutes } from "./nodes/routes.ts";
import { KeyBox } from "./nodes/secrets.ts";
import { NodeStore } from "./nodes/store.ts";
import { Notifications } from "./notifications/notifications.ts";
import type { PushFetch } from "./notifications/outgoing.ts";
import { viewOf } from "./notifications/nodes.ts";
import { notificationKeyRoutes, notificationRoutes } from "./notifications/routes.ts";
import { NotificationStore } from "./notifications/store.ts";
import { pictureRef, type Pictures } from "./nodes/threads.ts";
import { Outside, REFUSED } from "./outside/api.ts";
import type { Quiet } from "./outside/answer.ts";
import { ApiError, restarting } from "./outside/errors.ts";
import { Photos, type PictureFetch } from "./photos/photos.ts";
import { type ImageSearch, ParallelImageSearch } from "./photos/search.ts";
import { StubImageSearch, stubPicture } from "./photos/stub.ts";
import { errorText, parseEventId, RunManager, type Generate, type GenerateSink, type Run, type Snapshot, type WireEvent } from "./runs.ts";
import { Carry } from "./remote/carry.ts";
import { Hub, type Times } from "./remote/hub.ts";
import { Loads, loads, LoadStreams, type LoadTimes } from "./remote/load.ts";
import { REMOTE_PATH, remoteKeyRoutes, remoteRoutes } from "./remote/routes.ts";
import { RemoteRows } from "./remote/rows.ts";
import { downloadRoutes } from "./downloads/routes.ts";
import { Downloads } from "./downloads/store.ts";
import { makeLinkTool } from "./downloads/tool.ts";
import type { Maps } from "./maps/maps.ts";
import { mapRoutes } from "./maps/routes.ts";
import type { Python } from "./python/client.ts";
import { makePythonTool } from "./python/tool.ts";
import { Addresses } from "./places/addresses.ts";
import { makePlaceTool } from "./places/tool.ts";
import { readAloudRoutes } from "./read-aloud/routes.ts";
import type { Voice } from "./read-aloud/voice.ts";
import { Settings } from "./settings.ts";
import { isLink, shareRoutes, unlisted, withoutToken } from "./shares/routes.ts";
import { Shares } from "./shares/store.ts";
import { deriveStats, parseStats } from "./stats.ts";
import { type Backups, Forgotten } from "./forget/forgotten.ts";
import { ProgramNames } from "./forget/programs.ts";
import { type Documents, noDocuments } from "./uploads/documents.ts";
import { MADE, pictureInfo, UPLOAD_LIMITS, uploadOf, Uploads } from "./uploads/uploads.ts";
import { parseSteps, searchUrlsOf, sourcesOf, uiRounds, uiSteps, type StepView, type UiSource } from "./steps.ts";
import { selectionsForPath, Tree } from "./tree.ts";
import { Ledger } from "./usage/ledger.ts";
import { Reports } from "./usage/report.ts";
import { Requests } from "./usage/requests.ts";
import { usageRoutes } from "./usage/routes.ts";
import { PageCopies, type CopyReader } from "./web/copies.ts";
import { AllowedLinks } from "./web/links.ts";
import { numberedSources, SourceIds } from "./web/source-ids.ts";
import { FallbackSearchProvider } from "./web/fallback.ts";
import { ExaProvider, KeenableProvider, ParallelProvider, StubSearchProvider, type SearchProvider } from "./web/search.ts";
import { makeToolHelp, topicsFor } from "./tool-docs/index.ts";
import { makeKnowledge } from "./tool-docs/knowledge.ts";
import { rightNow } from "./tool-docs/now.ts";
import { makeWebTools, SafePageReader, StubPageReader, type PageReader } from "./web/tools.ts";
import { NodeWebProxy, proxiedFetch, proxiedSafeFetch } from "./web/node-proxy.ts";
import { checkHost, mentionsHost, SiteIcons } from "./web/site-icon.ts";
import { frameResponse } from "./widget-frame.ts";
import { parseWidgetValues, readWidgetValues, widgetNote } from "./widgets.ts";

export interface App {
  fetch(req: Request, server: Server<any>): Promise<Response>;
  /** What the server needs for /v1/remote. */
  websocket: WebSocketHandler<any>;
  sweep(): void;
  /** It stops soon (leave.ts): pi hears of it, and nothing new begins. */
  goodbye(): void;
  /** Answers being written: in chats and for other programs. */
  readonly writing: number;
  /** Other programs hear that there's no more of theirs. */
  cutOff(): void;
  shutdown(): Promise<void>;
  store: Store;
  accounts: Accounts;
  runs: RunManager;
  node: NodeClient;
  nodes: NodePool;
  /** The API for other programs, /v1. */
  outside: Outside;
  /** pi sessions on people's computers. */
  remote: Hub;
  loadStreams: LoadStreams;
  /** Files on their way to pi. */
  carry: Carry;
  notifications: Notifications;
  /** Every route of the API, with who may use it. */
  routes: readonly Route[];
}

/** Replies being written for one person at the same time, over all their chats. */
export const REPLIES_AT_ONCE = 5;
/** Streams that one person has open, over all tabs and devices. A page has one while a reply is written. */
export const STREAMS_AT_ONCE = 20;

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

/** A part of an uploaded file that goes at once, however much was asked for: a player asks again. */
const PLAYED = 4 * 1024 * 1024;

/** `google`: what the page with Google's button needs on top (signInCsp). */
const csp = (google?: { script: string; connect: string; frame: string }) => [
  "default-src 'self'",
  `script-src 'self'${google ? ` ${google.script}` : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  `connect-src 'self'${google ? ` ${google.connect}` : ""}`,
  `frame-src 'self'${google ? ` ${google.frame}` : ""}`, // only /widget-frame, which app widgets run in (widget-frame.ts); they can't leave it
  "worker-src 'self'", // the one that shows notifications (ui/public/sw.js), and those that prepare maps (ui/src/widgets/map/)
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
const CSP = csp();

/** The page with Google's button, where the server has one. */
export const SIGN_IN_PATH = "/sign-in";
/**
 * That page is a document of its own (ui/src/google/), and only it may load anything from Google: the loader of their
 * script, a hidden frame of the Firebase project that Google's window reports to, and the address that turns the report
 * into a token. After signing in the browser goes on to the app, a new document without any of it. (The window itself is
 * another page and needs nothing here, except that we send no Cross-Origin-Opener-Policy "same-origin", which would cut
 * it off from this page.)
 */
export const signInCsp = (authDomain: string) => csp({
  script: "https://apis.google.com/js/api.js https://apis.google.com/_/scs/",
  connect: "https://identitytoolkit.googleapis.com/v1/",
  frame: `https://${authDomain}/__/auth/`,
});

function securityHeaders(https: boolean, res: Response, framed: boolean): Response {
  const h = res.headers;
  // Not for subdomains: other sites share the domain.
  if (https) h.set("Strict-Transport-Security", "max-age=31536000");
  if (!h.has("Content-Security-Policy")) h.set("Content-Security-Policy", CSP);
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "no-referrer");
  // Only the app's own page may ask the browser where someone is (staticFile), and nothing in a frame.
  if (!h.has("Permissions-Policy")) h.set("Permissions-Policy", "geolocation=()");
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
  opts: {
    node?: NodeClient; flushMs?: number; keepMs?: number; webTools?: { search: SearchProvider; pages: PageReader; copies?: CopyReader };
    images?: { search: ImageSearch; fetch: PictureFetch };
    /** Gets the keys that Google signs ID tokens with. */
    googleKeys?: FetchKeys;
    /** The time of day, and ms that are never set back; tests bring their own. */
    now?: () => number; clock?: () => number;
    /** How often nodes are asked, and for how long. */
    nodeTimes?: NodeTimes;
    /** How often they are asked what they draw, while they work and while they don't (electricity/meter.ts). */
    meterTimes?: { everyMs: number; quietMs: number };
    /** When a long /v1 answer in one piece begins to show that it's alive. */
    quiet?: Quiet;
    /** Reads files that aren't text (uploads/documents.ts). */
    documents?: Documents;
    /** Runs Python for the model (python/client.ts). */
    python?: Python;
    /** Reads answers aloud (read-aloud/voice.ts). */
    voice?: Voice;
    /** The files that maps in answers are drawn from (maps/maps.ts). */
    maps?: Maps;
    /** Where the backups are, which deleted chats have to leave too (forget/forgotten.ts). */
    backups?: Backups;
    /** How long remote sessions wait for things. */
    remoteTimes?: Partial<Times>;
    loadTimes?: LoadTimes;
    /** Sends notifications to the browsers' makers (notifications/outgoing.ts). */
    push?: PushFetch;
    /** How long a question to the person waits for its answer (chat-search/approvals.ts). */
    askMs?: number;
  } = {},
): App {
  mkdirSync(config.dataDir, { recursive: true });
  const filesDir = join(config.dataDir, "attachments");
  mkdirSync(filesDir, { recursive: true });
  const store = new Store(join(config.dataDir, "web.sqlite"));
  const interrupted = store.markInterrupted();
  if (interrupted > 0) console.log(`marked ${interrupted} unfinished repl${interrupted === 1 ? "y" : "ies"} as interrupted`);
  const uploads = new Uploads(store, filesDir, opts.documents ?? noDocuments);
  const ending = new AbortController();
  /** The server stops in a moment. */
  let leaving = false;
  const forgotten = new Forgotten(store.db, opts.backups ?? null, () => nodes.all(), opts.clock);
  const accounts = new Accounts(store.db, opts.now);
  const clock = opts.clock ?? (() => performance.now());
  const setup = config.google ? null : new Setup(accounts, config.adminSetupWindowS, clock);
  const google = config.google && { allowed: new AllowedPeople(store.db, accounts, config.google.firstAdminEmail, opts.now), keys: new GoogleKeys(clock, opts.googleKeys), now: opts.now ?? Date.now };
  if (google) {
    const out = google.allowed.shutOutOthers();
    console.log(`accounts: people sign in with Google, if they are on the list${out ? `; ${out} account${out === 1 ? " that isn't" : "s that aren't"} on it can't be used now` : ""}`);
  }
  const cookie = new SessionCookie(config.https);
  const ledger = new Ledger(store.db, opts.now);
  ledger.settle();
  const models = new Models(store.db);
  const settings = new Settings(store.db, config);
  const shares = new Shares(store.db, opts.now);
  const downloads = new Downloads(store.db, opts.now);
  const finder = new Finder(store.db);
  const approvals = new Approvals(store.db, opts.askMs);
  const { box, made } = KeyBox.open(config.serverKeyFile);
  if (made) console.log(`nodes: made the key that encrypts the nodes' keys (${config.serverKeyFile}); back it up apart from the database`);
  const nodeStore = new NodeStore(store.db, box, opts.now);
  bringFirstNodes(config, nodeStore, models);
  const nodes = new NodePool({
    store: nodeStore, models, slice: () => settings.get("sliceTokens"), people: () => settings.get("activePeople"), count: (use) => ledger.open(use), times: opts.nodeTimes,
    lastNode: (chat) => store.chatOfAnyone(chat)?.node_id ?? null, setLastNode: (chat, id) => store.setChatNode(chat, id),
  });
  const energy = new Energy(store.db);
  const tokens = new TokenEnergy(store.db);
  const plans = new Plans(store.db);
  const meter = new Meter({ nodes: () => nodes.all(), energy, tokens, machine: (id) => plans.machine(id), now: opts.now, sampled: () => load.poke(), ...opts.meterTimes });
  const reports = new Reports(store.db, models.prices);
  const node = opts.node ?? new NodeClient(nodes, config.maxOutputTokens);
  const keys = new Keys(store.db, opts.now);
  const artifacts: Artifacts = new Artifacts(store.db, opts.now, (userId, ids) => artifactFeed.changed(userId, ids));
  const artifactFeed = new ArtifactFeed(clock, (userId, id) => artifacts.get(userId, id));
  const remoteRows = new RemoteRows(store.db, opts.now);
  const carry = new Carry();
  const refused = (keyId: string) => { const k = keys.stillWorks(keyId); return typeof k === "string" ? REFUSED[k] : null; };
  const load: Loads = new Loads(loads(nodes, meter, clock), clock, opts.loadTimes), loadStreams = new LoadStreams({ loads: load, clock, refused });
  nodes.moved = () => load.poke();
  const remote = new Hub({
    rows: remoteRows, keys, clock, times: opts.remoteTimes,
    person: (id) => ({ id, name: accounts.user(id)?.name ?? "" }),
    keyOf: (given, address) => outside.keyFor(given, address),
    refused,
    heard: (user, row, state) => notifications.heard(user, row, state),
    over: (row) => notifications.over(row),
    loads: load,
  });
  const notificationStore = new NotificationStore(store.db, opts.now);
  const notifications: Notifications = new Notifications({
    store: notificationStore, box, now: opts.now, fetch: opts.push,
    site: config.https && config.allowedHosts[0] ? `https://${config.allowedHosts[0]}` : null,
    nodes: () => nodes.all().map(viewOf).filter((n) => n !== null),
    session: (user, id) => { const row = remoteRows.get(user, id); return row && remote.view(row); },
    chat: (user, id) => {
      const c = store.chatOfAnyone(id);
      return c && c.user_id === user ? { title: c.title, incognito: c.incognito === 1, now: runs.active(id) ? "writing" : runs.isBusy(id) ? "naming" : "still" } : null;
    },
  });
  const programs = new ProgramNames(store.db);
  const outside: Outside = new Outside({ config, keys, programs, pool: nodes, models, clock, quiet: opts.quiet, more: [...remoteKeyRoutes({ hub: remote, carry, rows: remoteRows }), loadStreams.route, ...artifactKeyRoutes({ artifacts, clock, refused }), ...notificationKeyRoutes({ notifications, store: notificationStore, rows: remoteRows, live: remote.isLive, clock, refused })] });
  const ttl = config.incognitoTtlS;
  const uiRoot = resolve(config.uiDir);
  // The web tools send their requests through the nodes that have web access switched on and working, else from here.
  const proxy = config.webTools === "real" ? new NodeWebProxy(nodes.proxies) : null;
  const searchFetch = proxy ? proxiedFetch(proxy) : undefined;
  // Site icons for the source chips (web/site-icon.ts): the same safe fetch as open_page, small limits.
  const siteIcons = new SiteIcons({
    fetch: (u) => proxiedSafeFetch(proxy, u, { timeoutMs: 5000, maxBytes: 100_000, maxRedirects: 3, accept: "image/avif,image/webp,image/png,image/*;q=0.8,*/*;q=0.1" }),
  });
  const addresses = config.webTools === "real" ? new Addresses({ fetch: searchFetch }) : null;
  const exa = new ExaProvider({ apiKey: config.exaKey, fetch: searchFetch });
  const parallel = new ParallelProvider({ fetch: searchFetch });
  const keenable = new KeenableProvider({ fetch: searchFetch });
  const web: { search: SearchProvider; pages: PageReader; copies?: CopyReader } | null =
    opts.webTools ??
    (config.webTools === "real"
      ? {
          search: new FallbackSearchProvider(
            config.exaKey ? [exa, parallel, keenable] : [parallel, keenable, exa],
            { onFallback: (from, to, why) => console.log(`web_search: ${from} failed (${why.slice(0, 120)}); trying ${to}`) },
          ),
          pages: new SafePageReader({ proxy }),
          copies: new PageCopies({ fetch: searchFetch, exaKey: config.exaKey }),
        }
      : config.webTools === "stub"
        ? { search: new StubSearchProvider(700), pages: new StubPageReader(700) }
        : null);

  // Pictures in answers. Their hosts are asked for pictures only, and what comes is checked by its bytes.
  const picture: PictureFetch = (u, o) => proxiedSafeFetch(proxy, u, { ...o, maxRedirects: 3, accept: "image/avif,image/webp,image/jpeg,image/png,image/gif;q=0.8,*/*;q=0.1" });
  const images = opts.images ?? (config.webTools === "stub" ? { search: new StubImageSearch(700), fetch: stubPicture } : { search: web ? new ParallelImageSearch({ fetch: searchFetch }) : null, fetch: picture });
  const photos = new Photos({ store, dir: join(config.dataDir, "photos"), ...images });

  const runs = new RunManager({
    newId: () => newId(12),
    onText: (run, d) => d.includes(">") && photos.follow(run.chatId, run.messageId, run.text),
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
        const user = store.chatOfAnyone(run.chatId)?.user_id;
        if (user && (run.status === "done" || run.status === "error")) notifications.answered(user, run.chatId, run.status === "error", (run.endedAt ?? 0) - run.startedAt);
      },
    },
    // Chat titles are written by the model after the first good reply.
    afterEnd: async (run, signal) => {
      const chat = store.chatOfAnyone(run.chatId);
      if (!chat || chat.title || run.status !== "done") return;
      const msg = store.getMessage(run.messageId);
      const parent = msg?.parent_id ? store.getMessage(msg.parent_id) : null;
      if (!msg || !parent || saysWhere(parent)) return; // where someone is doesn't belong in a title; the next reply gives one
      try {
        const title = await node.title(parent.content || `(${store.attachmentsOfMessage(parent.id).map((a) => a.name?.split("/").pop() ?? "an image").join(", ") || "nothing"})`, msg.content || askedIn(msg), { chat: run.chatId, person: chat.user_id, keep: chat.keep_id }, signal);
        if (title && store.chatOfAnyone(run.chatId)) {
          store.setTitle(run.chatId, title);
          run.emit("title", { title });
        }
      } catch (err) {
        console.warn("title: failed:", errorText((err as Error).cause ?? err));
      }
    },
  });

  // ---- helpers ----

  const attachmentUrl = (a: Pick<AttachmentRow, "id">) => `/api/attachments/${a.id}`;
  /** The files that came with the messages of a chat, on all its branches. */
  const uploadsIn = (chatId: string): Upload[] => store.attachmentsOf(chatId).filter((a) => a.name !== null && a.message_id !== null).map(uploadOf);
  const filesAt = (chatId: string, path: readonly MessageRow[]) => new Files(store.fileRows(chatId), path.map((m) => m.id), uploadsIn(chatId));
  /** An uploaded file, for the page. */
  const uploadView = (u: Upload) => ({
    id: u.id, way: u.info.way, label: u.info.label, about: about({ path: u.path, size: u.size, lines: u.info.index?.lines ?? 0, upload: u }), mime: u.mime,
    ...(u.info.columns ? { columns: u.info.columns } : {}), ...(u.info.how ? { how: u.info.how } : {}), ...(u.info.problem ? { problem: u.info.problem } : {}), ...(u.info.notes?.length ? { notes: u.info.notes } : {}),
    ...(u.info.way === "document" ? { unit: u.info.unit, count: u.info.parts!.length, ...(u.info.unit === "sheet" ? { sheets: u.info.parts!.slice(0, 200).map((p) => p.name) } : {}), ...(u.info.looks ? { looks: u.info.looks } : {}) } : {}),
  });

  function chatSummary(c: ChatRow) {
    return {
      id: c.id, title: c.title, incognito: c.incognito === 1, pinned: c.pinned_at !== null,
      createdAt: c.created_at, updatedAt: c.updated_at, expiresAt: c.expires_at, running: !!runs.active(c.id), searchAllowed: c.search_allowed_at !== null, locationAllowed: c.location_allowed,
    };
  }

  /** Steps as the page gets them: with what was found in other chats, which is never stored with them. */
  const withFinds = <S extends { view: StepView | null }>(chatId: string, s: S): S => (s.view?.kind === "chats" ? { ...s, view: finder.shown(chatId, s.view) } : s);
  const snapshotOf = (run: Run): Snapshot => {
    const s = run.snapshot();
    return { ...s, steps: s.steps.map((x) => withFinds(run.chatId, x)) };
  };

  /** Lines added and removed between two states of a file. Neither ever changes, so it's worked out once. */
  const deltas = new Map<string, Delta>();
  function deltaOf(chatId: string, from: string | undefined, to: string): Partial<Delta> {
    if (from === undefined) return {};
    const key = `${from} ${to}`;
    let d = deltas.get(key);
    if (!d) {
      const [a, b] = [store.fileText(chatId, from), store.fileText(chatId, to)];
      if (!a || !b) return {};
      deltas.set(key, (d = delta(a.content, b.content)));
      if (deltas.size > 5000) deltas.delete(deltas.keys().next().value!);
    }
    return d;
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
    const pictures = photos.ofChat(c.id);
    const files = filesAt(c.id, path);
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
          // (A call saved before its result is still running. Edits from before their lines were counted get them here.)
          steps: uiSteps(steps, m.status === "streaming").map((s) => (s.view?.kind === "file" && (s.view.op === "write" || s.view.op === "edit") && s.view.id && s.view.added === undefined ? { ...s, view: { ...s.view, ...deltaOf(c.id, files.was.get(s.view.id), s.view.id) } } : withFinds(c.id, s))),
          rounds: uiRounds(steps),
          sources: m.role === "assistant" ? sourcesOf(steps, m.content, before) : [],
          widgetValues: parseWidgetValues(m.widget_values),
          answer: parseAnswer(m.answer),
          versions: { index: sib.findIndex((s) => s.id === m.id), ids: sib.map((s) => s.id) },
          attachments: (atts.get(m.id) ?? []).filter((a) => a.part !== MADE).map((a) => ({ id: a.id, url: attachmentUrl(a), mime: a.mime, ...(a.name ? { path: a.name, size: a.size, upload: uploadView(uploadOf(a)) } : {}) })),
          files: (files.cards.get(m.id) ?? []).map((k) => (k.action === "edited" ? { ...k, ...sum(files.changesOf(k).map((id) => ({ added: 0, removed: 0, ...deltaOf(c.id, files.was.get(id), id) }))) } : k)),
          photos: pictures.get(m.id) ?? [],
        };
      }),
      files: [...files.all.values()].map((f) => ({
        path: f.path, title: f.title, id: f.id, size: f.size, lines: f.lines, versions: f.versions, v: f.history.length, ask: f.ask, deleted: f.deleted,
        at: f.history[f.history.length - 1]!.at, ...(f.upload ? { upload: uploadView(f.upload) } : {}),
        history: f.versions ? f.history.map((h, i) => ({ id: h.id, at: h.at, ...deltaOf(c.id, f.history[i - 1]?.id, h.id), ...(h.restored ? { restored: h.restored } : {}), ...(h.upload ? { size: h.upload.size, lines: h.upload.info.index?.lines ?? 0, upload: uploadView(h.upload) } : {}) })) : [],
      })),
      folders: files.folders(),
      run: run && !run.closed ? snapshotOf(run) : null,
    };
  }

  const imageRoom = new ImageRoom();
  const isImage = (a: Pick<AttachmentRow, "mime">) => a.mime.startsWith("image/");
  /** Those that people sent, and those that tools showed. */
  const imagesOf = (path: readonly MessageRow[]) => newestThatFit(path.flatMap((m) =>
    m.role === "user" ? store.attachmentsOfMessage(m.id).filter(isImage) : (parseSteps(m.steps)?.turns ?? []).flatMap((t) => t.results.flatMap((r) => r.pictures ?? []))));

  /** `next`: the reply to write. `sent`: the images to send along. */
  async function historyFor(path: MessageRow[], next: MessageRow, files: Files, sent: ReadonlySet<string>): Promise<HistoryItem[]> {
    const items: HistoryItem[] = [];
    for (const [i, m] of path.entries()) {
      const atts = m.role === "user" ? store.attachmentsOfMessage(m.id) : [];
      const notes = m.role === "user" ? filesIntro(atts.filter((a) => a.name !== null).map(uploadOf)) + widgetNote(parseWidgetValues(m.widget_values)) + fileNote(files, m.parent_id) : "";
      const item: HistoryItem = { role: m.role, text: m.content + notes, timestamp: m.created_at };
      if (m.role === "user") item.before = clockNote((path[i + 1] ?? next).clock);
      if (m.role === "assistant") {
        item.steps = parseSteps(m.steps);
        for (const r of item.steps?.turns.flatMap((t) => t.results) ?? []) {
          if (r.view?.kind === "chats" && r.view.set) r.content = finder.textOf(m.chat_id, r.view);
          if (!r.pictures?.some((p) => !sent.has(p.id))) continue;
          r.pictures = r.pictures.filter((p) => sent.has(p.id));
          r.content += `\n[Pictures left out: there are too many in this chat by now.${r.name === "view" ? " Use view to see them again." : ""}]`;
        }
      }
      if (m.role === "user") {
        const images = atts.filter(isImage);
        if (images.length) {
          item.images = [];
          item.text += leftOutNote(images.filter((a) => !sent.has(a.id)).length, images.length);
          for (const a of images) {
            if (!sent.has(a.id)) continue;
            if (await Bun.file(join(filesDir, a.file)).exists()) item.images.push({ data: pictureRef(a.id), mimeType: a.mime });
          }
        }
      }
      items.push(item);
    }
    return items;
  }

  /** The chat's files as they stand at the end of a path, and how to change them there (the change belongs to `messageId`). */
  function fileSpace(chat: ChatRow, path: readonly MessageRow[], messageId: string): FileSpace {
    const chatId = chat.id;
    return new FileSpace(filesAt(chatId, path), {
      ...uploads.forUser(chat.user_id),
      add: (c) => {
        const row = store.addFileRow(chatId, messageId, c);
        for (const links of [shares, downloads]) {
          if (row.op === "delete") links.endFiles(chatId, row.path);
          if (row.op === "move") links.moveFiles(chatId, row.path, row.to_path!);
        }
        return row;
      },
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
  function beginRun(chat: ChatRow, a: MessageRow, effort: NodeLevel, widgets: boolean, address: string | null): Run {
    const path = new Tree(store.messagesOf(chat.id)).pathTo(a.parent_id);
    const generate: Generate = async (signal, sink) => {
      return write(signal, sink, performance.now(), imagesOf(path));
    };
    /** The images a node doesn't have yet. There is only room for so many at the same time, while they are sent. */
    const picturesFor = (sink: GenerateSink): Pictures => async (ids, signal) => {
      const files = [...new Set(ids)].map((id) => store.getAttachment(id, chat.user_id)!);
      const done = await imageRoom.take(files.reduce((n, a) => n + a.size, 0), signal, sink.waiting);
      try {
        const data = new Map<string, string>();
        for (const a of files) data.set(a.id, Buffer.from(await Bun.file(join(filesDir, a.file)).arrayBuffer()).toString("base64"));
        return { get: (id) => data.get(id)!, done };
      } catch (err) {
        done();
        throw err;
      }
    };
    const write = async (signal: AbortSignal, sink: GenerateSink, since: number, images: ReturnType<typeof imagesOf>) => {
      const space = fileSpace(chat, path, a.id);
      const history = await historyFor(path, a, space.files, images.sent);
      // open_page may only open links from the user's messages and the search results on this path
      // (and from this reply's own searches, added as they come in).
      const seen = { pictures: node.status().images, room: { left: REQUEST_IMAGES - images.size } };
      const tools = [...makeFileTools(space, seen), makeLinkTool({ downloads, space, person: chat.user_id, chat: chat.id, address })];
      if (!chat.incognito) tools.push(...makeArtifactTools({ artifacts, space, person: chat.user_id, chat: chat.id, message: a.id }));
      if (opts.python) tools.push(makePythonTool({ python: opts.python, space, person: chat.user_id, ...seen, keep: (png) => uploads.keepPicture(png, chat.user_id, a.id), keepFile: (path, bytes, stop) => uploads.keepMade(path, bytes, chat.user_id, a.id, stop) }));
      if (!chat.incognito) tools.push(...makeChatTools({ finder, approvals, person: chat.user_id, chat: chat.id, message: a.id }));
      if (web) {
        const allowed = new AllowedLinks();
        const ids = new SourceIds();
        let breath = performance.now();
        for (const m of path) {
          // A long chat takes a while: others get their turn in between.
          if (performance.now() - breath > 20) {
            await new Promise((go) => setImmediate(go));
            breath = performance.now();
          }
          if (m.role === "user") allowed.addText(m.content);
          else {
            const steps = parseSteps(m.steps);
            for (const u of searchUrlsOf(steps)) allowed.add(u);
            ids.addSteps(steps);
          }
        }
        tools.push(...makeWebTools({ search: web.search, pages: web.pages, copies: web.copies, allowed, ids }));
      }
      if (opts.maps?.now) tools.push(makePlaceTool(opts.maps.places, addresses));
      tools.push(...makeAskTools());
      tools.push(makeToolHelp(topicsFor([...tools.map((t) => t.name), ...(widgets ? ["widgets"] : [])])), makeKnowledge(() => rightNow({ pool: nodes, models, settings, person: chat.user_id })));
      return node.generate({ history, effort, sessionId: chat.id, keep: chat.keep_id, person: chat.user_id, since, signal, sink, pictures: picturesFor(sink), tools, widgets, maps: !!opts.maps?.now });
    };
    const run = runs.start(chat.id, a.id, effort, generate);
    store.insertRun({ id: run.id, chat_id: chat.id, message_id: a.id, effort });
    return run;
  }

  const removeFiles = (files: readonly string[]) => uploads.remove(files);

  function deleteChat(id: string) {
    const from = artifacts.touchedIn(id);
    removeFiles(store.deleteChat(id));
    photos.removeOrphans();
    for (const a of from) artifactFeed.changed(a.user, [a.id]); // they stay, but no longer say from which chat
  }

  function deleteArtifact(id: string) {
    const user = artifacts.ownerOf(id);
    if (user) artifacts.remove(user, [id]);
  }

  /** A state of a file of the chat, wherever in the chat it is. */
  function fileState(chat: ChatRow, id: string) {
    const f = store.fileText(chat.id, id);
    if (!f) return null;
    const message = store.fileRows(chat.id).find((r) => r.id === id)!.message_id;
    const space = fileSpace(chat, new Tree(store.messagesOf(chat.id)).pathTo(message), message);
    const holder = space.files.holderOf(id);
    return { path: holder?.path ?? f.path, title: holder?.title ?? null, content: f.content, states: space.statesOf(id) };
  }

  /** Images of deleted accounts: also those that a stop of the server left behind. */
  function removeLeftFiles() {
    for (const f of accounts.filesToRemove()) {
      try {
        unlinkSync(join(filesDir, f));
      } catch (err) {
        if ((err as { code?: string }).code !== "ENOENT") {
          console.error("an image of a deleted account can't be removed yet:", (err as { code?: string }).code);
          continue;
        }
      }
      accounts.fileRemoved(f);
    }
  }

  function removeAccount(userId: string) {
    const chats = accounts.chatIds(userId);
    accounts.remove(userId);
    for (const id of chats) runs.forget(id);
    sessionsEnded();
    removeLeftFiles();
    photos.removeOrphans();
    store.forget();
  }

  /** What an open stream does when its session has ended, by session. */
  const streams = new Map<() => void, { session: string; user: string; admin?: boolean }>();
  function assertRoomForStream(userId: string) {
    if ([...streams.values()].filter((s) => s.user === userId).length >= STREAMS_AT_ONCE) throw new HttpError(429, "This app is open in too many tabs or windows of yours. Close some, and it goes on here.", undefined, { "Retry-After": "5" });
  }
  function follow(me: Me, close: () => void): () => void {
    assertRoomForStream(me.user.id);
    streams.set(close, { session: me.session, user: me.user.id });
    return () => void streams.delete(close);
  }
  function sessionsEnded() {
    const users = new Map<string, ReturnType<Accounts["sessionUser"]>>();
    for (const [close, { session, admin }] of streams) {
      if (!users.has(session)) users.set(session, accounts.sessionUser(session));
      const user = users.get(session);
      if (!user || (admin && user.role !== "admin")) close();
    }
    keysChanged(); // an account that can't sign in any more has no working API keys either
  }
  function keysChanged() {
    outside.recheck();
    remote.recheck();
    loadStreams.recheck();
  }
  // A session can also end by itself, or by the reset command, which is another process.
  const streamCheck = setInterval(() => (streams.size > 0 || outside.busy || remote.busy || loadStreams.busy) && sessionsEnded(), 2000);

  /** Copies what came with a message, and what was made from it, to another message. `ids`: old id → new one; `nameOf`: a
   * file's path there. Nothing changes a file, so the copy on the disk is the same one under another name. */
  function copyAttachments(fromMessageId: string, toChatId: string, toMessageId: string, ids = new Map<string, string>(), nameOf = (name: string) => name): string[] {
    const files: string[] = [];
    const copy = (a: AttachmentRow, parent: string | null) => {
      const id = newId();
      const file = `${newId()}.${a.file.split(".").pop()}`;
      const [from, to] = [join(filesDir, a.file), join(filesDir, file)];
      try {
        linkSync(from, to);
      } catch {
        copyFileSync(from, to);
      }
      files.push(file);
      ids.set(a.id, id);
      store.insertAttachment({ ...a, id, chat_id: toChatId, message_id: toMessageId, file, created_at: Date.now(), parent_id: parent, name: a.name && nameOf(a.name) });
      return id;
    };
    try {
      for (const a of store.attachmentsOfMessage(fromMessageId)) {
        const id = copy(a, null);
        for (const p of store.partsOf(a.id)) copy(p, id);
      }
    } catch (err) {
      removeFiles(files);
      throw err;
    }
    return files;
  }

  function assertIdle(chatId: string) {
    runs.endNow(chatId);
    if (runs.isBusy(chatId)) throw new HttpError(409, "a reply is still being written");
  }
  function assertRoomForReply(userId: string) {
    if (leaving) throw new HttpError(503, "The server is restarting. Send it again in a moment.");
    if (runs.activeChats().filter((id) => store.chatOfAnyone(id)?.user_id === userId).length >= REPLIES_AT_ONCE) throw new HttpError(429, `${REPLIES_AT_ONCE} replies are being written for you already. Wait until one is finished, or stop one.`);
  }

  // ---- handlers ----

  /** For a new reply after this message. */
  const clockAfter = (chat: ChatRow, id: string | null, device: unknown) =>
    clockFor(new Tree(store.messagesOf(chat.id)).pathTo(id), accounts.user(chat.user_id)?.time_zone ?? null, device);

  function send(chat: ChatRow, { body, req }: Call) {
    assertIdle(chat.id);
    assertRoomForReply(chat.user_id);
    let text = typeof body.text === "string" ? body.text : "";
    const attIds = Array.isArray(body.attachments) ? body.attachments.filter((x): x is string => typeof x === "string").slice(0, UPLOAD_LIMITS.message) : [];
    if (!text.trim() && attIds.length === 0 && !body.answer) throw new HttpError(400, "empty message");
    if (text.length > 400_000) throw new HttpError(413, "message too long");
    const parentId = typeof body.parentId === "string" ? body.parentId : null;
    if (parentId) {
      const p = store.getMessage(parentId);
      if (!p || p.chat_id !== chat.id) throw new HttpError(400, "unknown parent message");
      if (p.role !== "assistant") throw new HttpError(400, "a message must follow a reply");
    } else if (store.messagesOf(chat.id).length > 0 && body.edit !== true) {
      throw new HttpError(400, "parentId is required in a chat with messages");
    }
    let given: ReturnType<typeof readAnswer> | null = null;
    if (body.answer) {
      // Another page of this person may have answered it already.
      if (body.edit !== true && new Tree(store.messagesOf(chat.id)).childrenOf(parentId).length) throw new HttpError(409, "This question was answered already.");
      given = readAnswer(body.answer, text, parentId ? store.getMessage(parentId) : null, chat.location_allowed);
      text = given.text;
      if (!text.trim()) throw new HttpError(400, "empty message");
    }
    const added = [...new Set(attIds)].map((id) => {
      const a = store.getAttachment(id, chat.user_id);
      if (!a || a.message_id || a.parent_id) throw new HttpError(400, "A file isn't here any more: files that weren't sent are removed after an hour. Add it again.");
      return a;
    });
    checkImages(added.filter(isImage));
    // Their names among the chat's files at this point.
    const before = filesAt(chat.id, new Tree(store.messagesOf(chat.id)).pathTo(parentId));
    const taken = new Set<string>();
    const place = (path: string) => {
      const free = freePath(path, (p) => taken.has(p) || before.get(p) !== undefined || before.isFolder(p));
      taken.add(free);
      return free;
    };
    const names = added.map((a) => a.name && place(`${UPLOADS}/${a.name}`));
    if (before.list().length + added.length > LIMITS.files) throw new HttpError(413, `This chat would have more than ${LIMITS.files} files. Delete some, or start a new chat.`);
    const effort = node.pickEffort(body.effort);
    const values = readWidgetValues(body.widgetValues);
    const u = store.insertMessage({
      chat_id: chat.id, parent_id: parentId, role: "user", content: text, thinking: "", thinking_ms: null,
      status: "done", error: null, effort: null, usage: null, widget_values: values && JSON.stringify(values), answer: given && JSON.stringify(given.answer),
    });
    if (given?.allow !== undefined) store.setLocationAllowed(chat.id, given.allow);
    if (added.length) store.attachToMessage(added.map((a) => a.id), chat.user_id, chat.id, u.id, names);
    // Editing a message keeps its images and files.
    const from = typeof body.copyAttachmentsFrom === "string" ? store.getMessage(body.copyAttachmentsFrom) : null;
    if (from && from.chat_id === chat.id && from.role === "user") copyAttachments(from.id, chat.id, u.id, undefined, place);
    const a = store.insertMessage({
      chat_id: chat.id, parent_id: u.id, role: "assistant", content: "", thinking: "", thinking_ms: null,
      status: "streaming", error: null, effort, usage: null, clock: clockAfter(chat, u.id, body.timeZone),
    });
    showLeaf(chat.id, a.id);
    store.touchChat(chat.id, ttl);
    const run = beginRun(chat, a, effort, body.widgets === true, addressOf(req, config.https));
    return json({ userMessageId: u.id, messageId: a.id, runId: run.id }, 202);
  }

  function retry(chat: ChatRow, { body, req }: Call) {
    assertIdle(chat.id);
    assertRoomForReply(chat.user_id);
    const target = typeof body.messageId === "string" ? store.getMessage(body.messageId) : null;
    if (!target || target.chat_id !== chat.id || target.role !== "assistant" || !target.parent_id) {
      throw new HttpError(400, "pick a reply to retry");
    }
    const effort = node.pickEffort(body.effort ?? target.effort);
    const a = store.insertMessage({
      chat_id: chat.id, parent_id: target.parent_id, role: "assistant", content: "", thinking: "", thinking_ms: null,
      status: "streaming", error: null, effort, usage: null, clock: clockAfter(chat, target.parent_id, body.timeZone),
    });
    showLeaf(chat.id, a.id);
    store.touchChat(chat.id, ttl);
    const run = beginRun(chat, a, effort, body.widgets === true, addressOf(req, config.https));
    return json({ messageId: a.id, runId: run.id }, 202);
  }

  function switchVersion(chat: ChatRow, body: Record<string, unknown>) {
    const id = typeof body.messageId === "string" ? body.messageId : "";
    const m = store.getMessage(id);
    if (!m || m.chat_id !== chat.id) throw new HttpError(400, "unknown message");
    const tree = new Tree(store.messagesOf(chat.id));
    showLeaf(chat.id, tree.leafFrom(id));
    store.extendIncognito(chat.id, ttl);
    return json(chatView(store.getChat(chat.id, chat.user_id)!));
  }

  function branch(chat: ChatRow, body: Record<string, unknown>) {
    const id = typeof body.messageId === "string" ? body.messageId : "";
    const m = store.getMessage(id);
    if (!m || m.chat_id !== chat.id) throw new HttpError(400, "unknown message");
    if (m.status === "streaming") throw new HttpError(409, "that reply is still being written");
    const path = new Tree(store.messagesOf(chat.id)).pathTo(id);
    const copy = store.createChat(chat.user_id, chat.incognito === 1, ttl);
    const copied: string[] = [];
    try {
      store.db.transaction(() => {
        let parent: string | null = null;
        const messages = new Map<string, string>();
        const ids = new Map<string, string>();
        // The pictures that tools showed, and the files that a run made, are known by their ids.
        const stepsOf = (steps: string | null) => (steps?.includes('"pictures"') || steps?.includes('"upload"') ? [...ids].reduce((s, [from, to]) => s.replaceAll(from, to), steps) : steps);
        for (const src of path) {
          const row: MessageRow = store.insertMessage({
            chat_id: copy.id, parent_id: parent, role: src.role, content: src.content, thinking: src.thinking,
            thinking_ms: src.thinking_ms, status: src.status, error: src.error, effort: src.effort, usage: src.usage,
            stats: src.stats, steps: stepsOf(src.steps), widget_values: src.widget_values, clock: src.clock, answer: src.answer,
          });
          copied.push(...copyAttachments(src.id, copy.id, row.id, ids));
          // Those that were made in this very reply.
          if (src.role === "assistant" && row.steps) store.setSteps(row.id, stepsOf(src.steps)!);
          parent = row.id;
          messages.set(src.id, row.id);
        }
        store.copyFileRows(chat.id, copy.id, messages, ids);
        photos.copy(chat.id, copy.id, messages);
        finder.copy(chat.id, copy.id, messages);
        if (parent) showLeaf(copy.id, parent);
        if (chat.title) store.setTitle(copy.id, chat.title);
        store.setChatNode(copy.id, chat.node_id); // it knows this conversation too
      })();
    } catch (err) {
      removeFiles(copied);
      deleteChat(copy.id);
      throw err;
    }
    store.touchChat(copy.id, ttl);
    return json({ chat: chatSummary(store.getChat(copy.id, chat.user_id)!) }, 201);
  }

  /** A file's text, by the change that made it (any version of any branch of this chat). As JSON, always: what the
   * model wrote is never served as a page from here. */
  function fileText(chat: ChatRow, id: string) {
    const f = store.fileText(chat.id, id);
    if (!f) throw new HttpError(404, "that version of the file isn't here any more");
    return json({ id, path: f.path, content: f.content });
  }

  /** What the user does with a file or folder: answer "Delete …?", bring a version back, move, delete, make a folder. It belongs to the reply on
   * screen, and the next message tells the model (fileNote). */
  function fileAction(chat: ChatRow, body: Record<string, unknown>) {
    if (runs.active(chat.id)) throw new HttpError(409, "a reply is still being written");
    const tree = new Tree(store.messagesOf(chat.id));
    const path = tree.pathTo(tree.resolveLeaf(chat.current_leaf_id));
    const leaf = path[path.length - 1];
    if (!leaf || leaf.role !== "assistant" || leaf.id !== body.messageId) throw new HttpError(409, "the chat has changed; reload the page");
    const space = fileSpace(chat, path, leaf.id);
    const [name, id] = [String(body.path ?? ""), String(body.id ?? "")];
    try {
      if (body.action === "delete" || body.action === "keep") {
        space.answer(name, id, body.action);
      } else if (body.action === "restore") space.restore(name, id);
      else if (body.action === "move") space.move(name, body.to, true);
      else if (body.action === "remove") space.remove(name);
      else if (body.action === "folder") space.makeFolder(body.path);
      else throw new HttpError(400, "unknown action");
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(409, errorText(err));
    }
    store.extendIncognito(chat.id, ttl);
    return json(chatView(store.getChat(chat.id, chat.user_id)!));
  }

  async function upload(req: Request, me: Me) {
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
    uploads.checkRoom(me.user.id, bytes.length);
    const id = newId();
    const name = `${id}.${kind.ext}`;
    me.check();
    // The page may have made it a PNG or JPEG: its name says so then, too.
    const given = uploadName((file as Blob & { name?: string }).name || "picture");
    const row: AttachmentRow = {
      id, user_id: me.user.id, chat_id: null, message_id: null, mime: kind.mime, size: bytes.length, file: name, created_at: Date.now(), position: 0,
      name: ["png", "jpg", "jpeg"].includes(extOf(given)) ? given : `${given}.${kind.ext}`, info: JSON.stringify(pictureInfo(kind.mime)), parent_id: null, part: null,
    };
    await Bun.write(join(filesDir, name), bytes); // not writeFileSync: a busy disk would hold up everyone
    try {
      me.check();
      store.insertAttachment(row);
    } catch (err) {
      removeFiles([name]);
      throw err;
    }
    return json({ id, url: attachmentUrl(row), mime: kind.mime, size: bytes.length }, 201);
  }

  /** Any other file. Its bytes are the request's body, so that nothing has to hold them all. */
  async function uploadFile(req: Request, name: string, me: Me) {
    const { row, upload: u, secret } = await uploads.receive(req, name.slice(0, 1000) || "file", me);
    return json({ id: row.id, url: attachmentUrl(row), name: row.name, size: row.size, upload: uploadView(u), secret }, 201);
  }

  /** A part of what the model sees in an uploaded file: lines of its text, or bytes. */
  async function uploadPart(id: string, q: URLSearchParams, me: Me) {
    const a = store.getAttachment(id, me.user.id);
    if (!a || a.parent_id || !a.info) throw new HttpError(404, "not found");
    const u = uploadOf(a);
    const from = uploads.forUser(me.user.id);
    const n = (k: string) => (q.has(k) ? Number(q.get(k)) : undefined);
    try {
      if (u.info.way === "document" && u.info.unit !== "document") {
        const d = { unit: u.info.unit!, parts: u.info.parts! };
        const part = Math.min(d.parts.length, Math.max(1, Math.floor(n("part") || 1)));
        if (d.unit === "sheet") {
          const fromRow = Math.max(1, Math.floor(n("offset") || 1));
          const p = await readCells(from.text(u), u.info.index!, d, { sheet: part - 1, fromRow, toRow: Math.max(fromRow, partText(from.text(u), u.info.index!, d, part - 1).index.lines), fromColumn: 0, toColumn: Infinity });
          return json({ text: p.text, note: p.note, next: p.next && { part, ...p.next } });
        }
        const p = await readParts(from.text(u), u.info.index!, d, part, d.parts.length, n("offset"));
        return json({ text: p.text, note: p.note, next: p.nextPart });
      }
      if (u.info.index) {
        const p = await readText(from.text(u), u.info.index, { offset: n("offset"), position: n("position") });
        return json({ text: p.text, note: p.note, next: p.next });
      }
      const p = await readHex(from.original(u), "0-1023");
      return json({ text: p.text, note: p.note, next: null });
    } catch (err) {
      throw new HttpError(400, errorText(err));
    }
  }

  /** A page of an uploaded document as a picture, for the panel: the same one that the model gets. */
  async function uploadLook(id: string, number: string, me: Me): Promise<Response> {
    const a = store.getAttachment(id, me.user.id);
    const u = a && !a.parent_id && a.info ? uploadOf(a) : null;
    const n = Number(number);
    if (u?.info.way === "picture") return json({ url: attachmentUrl(u) });
    if (!u?.info.looks || !(n >= 1 && n <= u.info.looks.count)) throw new HttpError(404, "not found");
    try {
      const [p] = await uploads.looks(u, [n], null, me.user.id);
      me.check();
      return json({ url: attachmentUrl(p!) });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(409, errorText(err));
    }
  }

  /** A site's icon, for a host found in the user's own replies' steps; 204 when there's none (the chip shows a letter). */
  async function siteIcon(raw: string, me: Me): Promise<Response> {
    let host: string;
    try {
      host = checkHost(raw);
    } catch {
      return noIcon("no-store");
    }
    if (config.webTools !== "real") return noIcon("no-store");
    const known = () => store.stepsMentioning(me.user.id, host).some((t) => mentionsHost(t, host));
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
        Vary: "Cookie", // the next person on this browser doesn't get it from the cache
        "Content-Disposition": "inline",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  }
  // 204, not 404: a missing icon is normal (the letter stays), and the browser logs no error for it.
  function noIcon(cache: string): Response {
    return new Response(null, { status: 204, headers: { "Cache-Control": cache, Vary: "Cookie" } });
  }

  /** An image, to be shown; anything else only to be saved: a file that someone uploaded never opens as a page of ours. `show`:
   * what its first bytes say that a browser shows or plays, such as a GIF or a video, as that. */
  async function attachment(req: Request, id: string, me: Me, how: { save: boolean; show: boolean }): Promise<Response> {
    const a = store.getAttachment(id, me.user.id);
    if (!a) return fail(404, "not found");
    const file = Bun.file(join(filesDir, a.file));
    const type = how.show && !how.save ? shownType(await file.slice(0, 64).bytes().catch(() => new Uint8Array(0))) : null;
    // An image never changes, but the browser has to ask each time: whoever is signed in then may not see it.
    const cache = { "Cache-Control": "private, no-cache", ETag: `"${a.id}${type ? "-shown" : ""}"` };
    if (req.headers.get("if-none-match") === cache.ETag) return new Response(null, { status: 304, headers: cache });
    const headers = {
      "Content-Type": type ?? a.mime,
      ...cache,
      "Accept-Ranges": "bytes",
      "Content-Disposition": type || (isImage(a) && !how.save) ? "inline" : saveAs((a.name ?? `picture.${extOf(a.file)}`).split("/").pop()!),
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };
    const ifRange = req.headers.get("if-range");
    const range = ifRange && ifRange !== cache.ETag ? "all" : rangeOf(req.headers.get("range"), file.size);
    if (range === "none") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${file.size}` } });
    if (range === "all") return new Response(file, { headers });
    // As bytes: a file with a range of ours would be cut once more by Bun.
    const to = how.save ? range.to : Math.min(range.to, range.from + PLAYED - 1);
    return new Response(await file.slice(range.from, to + 1).bytes(), { status: 206, headers: { ...headers, "Content-Range": `bytes ${range.from}-${to}/${file.size}` } });
  }

  /** The pictures of one <photos> tag in a reply: waits for them, some seconds at most. */
  async function photosFor(chat: ChatRow, q: URLSearchParams, me: Me): Promise<Response> {
    const m = store.getMessage(q.get("message") ?? "");
    if (!m || m.chat_id !== chat.id || m.role !== "assistant") return fail(404, "not found");
    const run = runs.get(chat.id);
    const items = await photos.get(chat.id, m.id, run?.messageId === m.id ? run.text : m.content, q.get("query") ?? "");
    me.check();
    return json({ items });
  }

  async function photo(req: Request, id: string, n: string, me: Me): Promise<Response> {
    const p = /^\d$/.test(n) ? await photos.picture(id, Number(n), me.user.id) : null;
    me.check();
    if (!p) return fail(404, "not found");
    const cache = { "Cache-Control": "private, no-cache", ETag: `"${id}-${n}"` }; // as for attachments
    if (req.headers.get("if-none-match") === cache.ETag) return new Response(null, { status: 304, headers: cache });
    return new Response(p.body, {
      headers: {
        "Content-Type": p.mime,
        ...cache,
        "Content-Disposition": "inline",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  }

  /**
   * SSE for a chat's run. Reconnects send Last-Event-ID ("<runId>:<seq>"); the missed events are
   * replayed when the run still matches, else the client gets a snapshot. A disconnect only
   * detaches the listener. The end of the session closes it.
   */
  function stream(req: Request, server: Server<unknown>, chat: ChatRow, me: Me): Response {
    server.timeout(req, 0); // Bun closes idle connections after 10 s by default, even mid-stream.
    const url = new URL(req.url);
    const last = parseEventId(req.headers.get("last-event-id") ?? url.searchParams.get("last"));
    const run = runs.get(chat.id);
    if (chat.incognito) store.extendIncognito(chat.id, ttl);
    if (run) assertRoomForStream(me.user.id);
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
          streams.delete(close);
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
          write(`${e.seq ? `id: ${r.id}:${e.seq}\n` : ""}event: ${e.type}\ndata: ${JSON.stringify(e.type === "tool_end" ? withFinds(r.chatId, e.data as { view: StepView | null }) : e.data)}\n\n`);
          if (e.type === "closed") close();
        };
        streams.set(close, { session: me.session, user: me.user.id });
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
          for (const e of [...run.draftEvents(), ...run.stageEvents(), ...run.liveEvents()]) sendEvent(run, e);
        } else {
          write(`id: ${run.id}:${run.seq}\nevent: snapshot\ndata: ${JSON.stringify(snapshotOf(run))}\n\n`);
          for (const e of [...run.stageEvents(), ...run.liveEvents()]) sendEvent(run, e);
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

  /** What the app is called when it's installed, among others: an admin can change the name (settings.ts). */
  const MANIFEST = "app.webmanifest";

  async function staticFile(pathname: string): Promise<Response> {
    let rel: string;
    try {
      rel = normalize(decodeURIComponent(pathname)).replace(/^[/\\]+/, "");
    } catch {
      return fail(400, "bad path");
    }
    const full = resolve(uiRoot, rel);
    if (rel && rel !== "index.html" && rel !== MANIFEST && full.startsWith(uiRoot + sep)) {
      const f = Bun.file(full);
      if (await f.exists()) {
        const immutable = rel.startsWith("assets/");
        return new Response(f, { headers: { "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache" } });
      }
      if (rel.startsWith("assets/")) return fail(404, "not found");
    }
    const name = settings.text("appName");
    if (rel === MANIFEST) {
      const m = await Bun.file(join(uiRoot, MANIFEST)).json().catch(() => null);
      return m ? new Response(JSON.stringify({ ...m, name, short_name: name }), { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache" } }) : fail(404, "not found");
    }
    const index = Bun.file(join(uiRoot, "index.html"));
    if (!(await index.exists())) return new Response("UI not built", { status: 503 });
    const headers: Record<string, string> = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" };
    if (config.google && pathname === SIGN_IN_PATH) headers["Content-Security-Policy"] = signInCsp(config.google.firebase.authDomain);
    else if (!isLink(pathname)) headers["Permissions-Policy"] = "geolocation=(self)"; // a question for the location (ask/)
    // The name that an iPhone suggests for the app on its home screen.
    return new Response((await index.text()).replace(/(<meta name="apple-mobile-web-app-title" content=")[^"]*/, (_, tag: string) => tag + Bun.escapeHTML(name)), { headers });
  }

  const withSecurityHeaders = (res: Response, framed = false) => securityHeaders(config.https, res, framed);

  // ---- request guard: DNS rebinding and cross-site writes ----

  const knownHost = (req: Request) => config.allowedHosts.length === 0 || config.allowedHosts.includes(req.headers.get("host") ?? "");

  function guard(req: Request): Response | null {
    const host = req.headers.get("host") ?? "";
    if (!knownHost(req)) return fail(421, "unknown host");
    if (req.method !== "GET" && req.method !== "HEAD") {
      const origin = req.headers.get("origin");
      if (origin !== null) {
        let same = false;
        try {
          const o = new URL(origin);
          same = o.host === host && (!config.https || o.protocol === "https:");
        } catch {
          same = false;
        }
        if (!same) return fail(403, "cross-site request refused");
      } else if (!["same-origin", "none", null].includes(req.headers.get("sec-fetch-site"))) {
        return fail(403, "cross-site request refused");
      }
    }
    return null;
  }

  /** pi opens a WebSocket; its key comes in the first message. A response: why it can't. */
  function remoteSocket(req: Request, server: Server<unknown>): Response | null {
    try {
      if (leaving) throw restarting();
      const address = addressOf(req, config.https);
      if (!address) throw new ApiError(421, "unknown_host", "This server doesn't answer under this name.");
      remote.upgrade(req, server, clientAddress(req, server.requestIP(req)?.address, config.clientAddressHeader), address);
      return null;
    } catch (err) {
      if (err instanceof ApiError) return err.response();
      throw err;
    }
  }

  // ---- the API's routes ----

  const routes: readonly Route[] = [
    ...accountRoutes({
      config, accounts, cookie, setup, google, clock, appName: () => settings.text("appName"), sessionsEnded, removeAccount, removeLeftFiles, carryOver: (session) => notificationStore.carryOver(session),
      stopReplies: (userId) => accounts.chatIds(userId).forEach((id) => runs.stop(id)),
    }),

    ...keyRoutes({ keys, accounts, changed: keysChanged, models: outside.offers }),
    ...outside.routes,

    ...usageRoutes({ accounts, reports, requests: new Requests(store.db), models, settings, nodes, now: opts.now ?? Date.now }),
    ...electricityRoutes({ accounts, energy, tokens, models, meter, plans, reports, nodes, changes: nodeStore, now: opts.now ?? Date.now }),
    ...nodeRoutes({
      pool: nodes, store: nodeStore, models,
      follow: (me, close) => {
        streams.set(close, { session: me.session, user: me.user.id, admin: true });
        return () => void streams.delete(close);
      },
    }),
    ...downloadRoutes({ store, downloads, file: (name) => Bun.file(join(filesDir, name)) }),
    ...shareRoutes({ config, store, shares, artifacts, accounts, cookie, settings, clock }),
    ...remoteRoutes({
      hub: remote, carry, rows: remoteRows, clock,
      follow,
    }),

    ...notificationRoutes({ notifications, store: notificationStore, clock }),
    ...artifactRoutes({ artifacts, feed: artifactFeed, clock, follow, file: fileState }),

    signedIn("GET", "/api/bootstrap", async () => {
      // Only right after the start is there anything to wait for, and not for long: a node can be dead.
      if (nodes.all().some((n) => n.unknown)) await Promise.race([nodes.look(60_000), Bun.sleep(1500)]);
      const status = node.status();
      return json({ node: { ...status, modelName: status.model && models.nameOf(status.model) }, incognitoTtlS: ttl, voices: (await opts.voice?.voices()) ?? [] });
    }),
    signedIn("GET", "/api/chats", (_c, me) => json({ chats: store.listChats(me.user.id).map(chatSummary) })),
    signedIn("GET", "/api/chats/search", (c, me) => {
      const q = (c.url.searchParams.get("q") ?? "").trim().slice(0, 200);
      if (!q) return json({ results: [] });
      return json({ results: store.searchChats(me.user.id, q).map((r) => ({ ...chatSummary(r), snippet: snippetAround(r.snippet, q) })) });
    }),
    signedIn("POST", "/api/chats", (c, me) => json({ chat: chatSummary(store.createChat(me.user.id, c.body.incognito === true, ttl)) }, 201)),
    signedIn("GET", "/api/site-icon", (c, me) => siteIcon(c.url.searchParams.get("host") ?? "", me)),
    signedIn("POST", "/api/attachments", (c, me) => upload(c.req, me), true),
    signedIn("POST", "/api/uploads", (c, me) => uploadFile(c.req, c.url.searchParams.get("name") ?? "", me), true),
    signedIn("GET", "/api/attachments/:id", (c, me) => attachment(c.req, c.params.id!, me, { save: c.url.searchParams.has("save"), show: c.url.searchParams.has("show") })),
    signedIn("GET", "/api/attachments/:id/part", (c, me) => uploadPart(c.params.id!, c.url.searchParams, me)),
    signedIn("GET", "/api/attachments/:id/looks/:n", (c, me) => uploadLook(c.params.id!, c.params.n!, me)),
    // One that isn't sent yet.
    signedIn("DELETE", "/api/attachments/:id", (c, me) => {
      const files = store.deleteWaiting(c.params.id!, me.user.id);
      if (!files.length) throw new HttpError(404, "not found");
      removeFiles(files);
      return json({ ok: true });
    }),
    signedIn("GET", "/api/photos/:id/:n", (c, me) => photo(c.req, c.params.id!, c.params.n!, me)),

    ownChat("GET", "/api/chats/:chat", (_c, chat) => {
      if (chat.incognito) store.extendIncognito(chat.id, ttl);
      return json(chatView(chat));
    }),
    ownChat("PATCH", "/api/chats/:chat", ({ body }, chat) => {
      if (typeof body.title === "string") {
        const t = body.title.trim().slice(0, 200);
        if (!t) throw new HttpError(400, "empty title");
        store.setTitle(chat.id, t);
      }
      if (typeof body.pinned === "boolean") store.setPinned(chat.id, body.pinned);
      return json({ chat: chatSummary(store.getChat(chat.id, chat.user_id)!) });
    }),
    // `?artifacts=1`: with those that began in it, else they stay (how many: GET .../artifacts).
    ownChat("DELETE", "/api/chats/:chat", (c, chat, me) => {
      runs.forget(chat.id);
      if (c.url.searchParams.get("artifacts") === "1") artifacts.remove(me.user.id, artifacts.begunIn(me.user.id, chat.id));
      deleteChat(chat.id);
      return json({ ok: true });
    }),
    ownChat("POST", "/api/chats/:chat/messages", (c, chat) => send(chat, c)),
    ownChat("POST", "/api/chats/:chat/retry", (c, chat) => retry(chat, c)),
    ownChat("POST", "/api/chats/:chat/switch", (c, chat) => switchVersion(chat, c.body)),
    ownChat("POST", "/api/chats/:chat/branch", (c, chat) => branch(chat, c.body)),
    ownChat("GET", "/api/chats/:chat/files", (c, chat) => fileText(chat, c.url.searchParams.get("id") ?? "")),
    ownChat("GET", "/api/chats/:chat/photos", (c, chat, me) => photosFor(chat, c.url.searchParams, me)),
    ownChat("POST", "/api/chats/:chat/files", (c, chat) => fileAction(chat, c.body)),
    ownChat("POST", "/api/chats/:chat/stop", (_c, chat) => json({ stopped: runs.stop(chat.id) })),
    ...approvalRoutes(approvals),
    ...askRoutes(store.db),
    ...readAloudRoutes(opts.voice),
    ...mapRoutes({ maps: opts.maps, clock }),
    ownChat("GET", "/api/chats/:chat/stream", (c, chat, me) => stream(c.req, c.server, chat, me)),
  ];

  /** Checks who is asking, by the route's rule, and only then runs it. (Not for /v1: outside/api.ts.) */
  async function answer(req: Request, server: Server<unknown>, url: URL): Promise<Response> {
    const match = matchRoute(inApp, req.method, url.pathname);
    if (match === 404) return fail(404, "not found");
    if (match === 405) return fail(405, "method not allowed");
    const { route, params } = match;

    const who = (): Me => {
      const s = accounts.session(cookie.read(req));
      if (!s) throw new HttpError(401, "Your session has ended. Sign in to go on.");
      if (route.rule === "admin" && s.user.role !== "admin") throw new HttpError(403, "Only for admins.");
      return { ...s, check: () => void who() };
    };
    const open = route.rule === "anyone";
    if (!open) who();
    const body = route.raw || !["POST", "PUT", "PATCH"].includes(req.method) ? {} : await readJson(req, open ? 10_000 : config.maxUploadBytes);
    const call = { req, server, url, params, body };
    if (open) return route.run(call, null, null);

    const me = who(); // now, not when the request began: its body can take a long time to arrive
    if (me.user.must_change_password && !route.temporaryPassword) return fail(403, "Choose your own password first.");
    let chat: ChatRow | null = null;
    if (route.rule === "own-chat") {
      chat = store.getChat(params.chat!, me.user.id);
      if (!chat) return fail(404, "chat not found");
    }
    const renewed = accounts.touch(me.user, me.session);
    const res = await route.run(call, me, chat);
    if (renewed && !res.headers.has("Set-Cookie") && accounts.sessionUser(me.session)) res.headers.set("Set-Cookie", cookie.header(cookie.read(req)));
    return res;
  }

  /** The app's own: a session opens these, an API key none of them. */
  const inApp = routes.filter((r) => r.rule !== "api-key");

  removeLeftFiles();
  forgotten.apply(deleteChat, deleteArtifact);

  return {
    store,
    outside,
    carry,
    remote, loadStreams,
    notifications,
    websocket: remote.socket,
    accounts,
    runs,
    node,
    nodes,
    routes,
    async fetch(req, server) {
      const url = URL.parse(req.url); // null: the Host header makes no address
      if (!url) return withSecurityHeaders(fail(400, "bad request"));
      // The container health check calls /healthz on 127.0.0.1, which isn't an allowed host.
      if (url.pathname === "/healthz") return leaving ? json({ status: "restarting" }, 503) : json({ status: "up" });
      if (config.https && cameOverHttp(req)) return withSecurityHeaders(toHttps(req, url, config));
      // Other programs. Their key says who they are and no cookie does, so a page of another site can't misuse anyone's
      // session here, and it doesn't matter where a request comes from (desktop apps send an Origin of their own).
      if (/^\/v1(\/|$)/.test(url.pathname)) {
        if (knownHost(req) && url.pathname === REMOTE_PATH && req.method === "GET") {
          const refused = remoteSocket(req, server);
          // Nothing is what Bun wants for a WebSocket; its type has that only for a server with `websocket`.
          return refused ? withSecurityHeaders(refused) : (undefined as unknown as Response);
        }
        if (knownHost(req)) return withSecurityHeaders(await outside.fetch(req, server, url));
        return withSecurityHeaders(new ApiError(421, "unknown_host", "This server doesn't answer under this name. Use the address shown in the settings, under API keys.").response());
      }
      const blocked = guard(req);
      if (blocked) return withSecurityHeaders(blocked);
      const secured = (r: Response) => withSecurityHeaders(isLink(url.pathname) ? unlisted(r) : r);
      if (url.pathname === "/widget-frame" && req.method === "GET") return withSecurityHeaders(frameResponse(), true);
      const script = req.method === "GET" || req.method === "HEAD" ? connectScript(req, url.pathname, config) : null;
      if (script) return withSecurityHeaders(script);
      try {
        if (url.pathname.startsWith("/api/")) return secured(await answer(req, server, url));
        // The page itself and its files: the same for everyone, nothing of anyone's.
        if (req.method !== "GET" && req.method !== "HEAD") return secured(fail(405, "method not allowed"));
        return secured(await staticFile(url.pathname));
      } catch (err) {
        if (err instanceof HttpError) return secured(fail(err.status, err.message, err.field, err.headers));
        console.error("request failed:", req.method, withoutToken(url.pathname), errorText(err));
        return secured(fail(500, "internal error"));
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
        deleteChat(id);
      }
      for (const id of store.emptyChatsOlderThan(now - 3600_000)) {
        if (!runs.isBusy(id)) deleteChat(id);
      }
      removeFiles(store.deleteOrphanAttachments(now - 3600_000));
      accounts.sweep();
      shares.sweep();
      downloads.sweep();
      removeLeftFiles();
      programs.sweep();
      forgotten.sweep();
      if (opts.documents) void uploads.readAgain(ending.signal);
    },
    goodbye() {
      leaving = true;
      remote.goodbye();
      outside.leave();
    },
    get writing() {
      return outside.writing + runs.activeChats().length;
    },
    cutOff: () => outside.cutOff(),
    async shutdown() {
      ending.abort();
      approvals.shutdown();
      setup?.stop();
      photos.shutdown();
      clearInterval(streamCheck);
      load.stop();
      loadStreams.shutdown();
      remote.shutdown();
      notifications.shutdown();
      artifactFeed.shutdown();
      meter.stop();
      runs.shutdown();
      await nodes.shutdown();
      forgotten.shutdown();
      store.close();
    },
  };
}
