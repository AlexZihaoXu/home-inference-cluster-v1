// The API for other programs (INF-11): /v1, in OpenAI's form, with an API key (keys/store.ts). docs/api.md is what its users read.
//
// A request goes through the same pool and queue as the chats: it waits for its turn, is written in slices and can move to
// another node, and the caller only notices a wait. It gets the bare model: no system prompt, tools or files of ours.
// Nothing of what is asked or answered is stored or logged here; the ledger gets numbers. What a node saves goes after a day
// (forget/programs.ts).

import type { Round } from "../node-queue.ts";
import { clientAddress } from "../accounts/routes.ts";
import { Throttle } from "../accounts/throttle.ts";
import type { Config } from "../config.ts";
import { type Call, matchRoute, type Route, withKey } from "../http.ts";
import { hashOfKey, type KeyRow, type Keys, type NoUse } from "../keys/store.ts";
import type { ProgramNames } from "../forget/programs.ts";
import type { NodeModelInfo } from "../llm.ts";
import { DEFAULT, type Models } from "../models.ts";
import type { NodePool, Reply } from "../nodes/pool.ts";
import { Talk } from "../nodes/threads.ts";
import type { Server } from "bun";
import { later, type Piece, pieces, QUIET, type Quiet, streamed, whole } from "./answer.ts";
import { ENCODINGS, readBody } from "./body.ts";
import { evenly } from "./even.ts";
import { ApiError, bad, fromNode, restarting, threadUnknown } from "./errors.ts";
import { Limits, MAX_BODY } from "./limits.ts";
import { type Asked, bodyForNode, parseBody, readAsked } from "./request.ts";
import { addressOf } from "../connect/scripts.ts";
import { forOpencode, forPi, modelLines, offers, OLD_PROVIDER, piDefault, providerId, type SetupModel, type SetupOf } from "./setup.ts";
import { elementsOf } from "./slices.ts";

export interface OutsideDeps {
  config: Config;
  keys: Keys;
  programs: ProgramNames;
  pool: NodePool;
  models: Models;
  /** ms, never set back. */
  clock: () => number;
  quiet?: Quiet;
  /** More routes for a key. */
  more?: readonly Route[];
}

export const REFUSED: Record<NoUse, string> = {
  unknown: "This API key isn't valid. It may have been deleted.",
  off: "This API key was switched off by an admin.",
  "owner-disabled": "The account this API key belongs to is disabled.",
  "owner-password": "The owner of this API key has to sign in and choose a new password first.",
};
/** How long the first request after a start waits to hear from the nodes. */
const NODE_WAIT_MS = 1500;
/** How old what is known of an offline node may be, when somebody asks for its model. */
const LOOK_AGAIN_MS = 4000;

export class Outside {
  readonly routes: readonly Route[];
  readonly limits = new Limits();
  private readonly throttle: Throttle;
  /** What runs, with the key it came with, and whether anything of the answer was written yet. */
  private readonly running = new Map<AbortController, { key: string; begun: boolean }>();
  private leaving = false;

  constructor(private readonly d: OutsideDeps) {
    this.throttle = new Throttle(d.clock);
    this.routes = [
      withKey("GET", "/v1/models", async () => {
        const list = (await this.models()).map((m) => this.card(m, this.d.models.publicId(m.id))), now = this.now();
        return Response.json({ object: "list", data: now ? [this.card(now, DEFAULT), ...list] : list }, { headers: NO_STORE });
      }),
      withKey("GET", "/v1/models/:model", async (c) => { const id = decoded(c.params.model!); await this.isBack(id); return Response.json(this.card(await this.model(id), id), { headers: NO_STORE }); }),
      withKey("POST", "/v1/chat/completions", (c, key) => this.complete(c, key)),
      // For the scripts that set up a coding agent (connect/). `?details`: more columns. `?ids`: the models' other ids too.
      // `?default=`: a model's id. `?provider=host`: the provider under the name of this host.
      withKey("GET", "/v1/setup/models", async (c) => new Response(modelLines(offers(await this.setupModels(), this.d.config.maxOutputTokens), c.url.searchParams.has("details"), c.url.searchParams.has("ids")), { headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } })),
      // `?also=`: an id from before, for who still has it in their settings; as often as needed. One that isn't known is left out.
      withKey("GET", "/v1/setup/pi", async (c) => {
        const list = await this.setupModels(), more = [...new Set(c.url.searchParams.getAll("also"))].slice(0, 20).flatMap((id) => {
          const m = list.some((x) => x.id === id) ? undefined : list.find((x) => x.id !== DEFAULT && x.info.id === this.d.models.meant(id));
          return m ? [{ ...m, id }] : [];
        });
        return settings(forPi([...list, ...more], this.setupOf(c)));
      }),
      withKey("GET", "/v1/setup/pi/default", async (c) => settings(piDefault(this.setupOf(c).id, this.chosenOf(c, await this.setupModels()) ?? missingDefault()))),
      withKey("GET", "/v1/setup/opencode", async (c) => { const list = await this.setupModels(); return settings(forOpencode(list, this.setupOf(c), this.chosenOf(c, list))); }),
      ...(d.more ?? []),
    ];
  }

  /** Answers a request to /v1, whatever is wrong with it. */
  async fetch(req: Request, server: Server<unknown>, url: URL): Promise<Response> {
    const id = `req_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
    let res: Response;
    try {
      res = await this.answer(req, server, url);
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(`api: ${id} failed: ${where(err)}`);
      res = (err instanceof ApiError ? err : new ApiError(500, "internal_error", "Something went wrong on the server.")).response();
    }
    res.headers.set("X-Request-Id", id);
    res.headers.set("Accept-Encoding", ENCODINGS); // what a request may be packed as
    return res;
  }

  private answer(req: Request, server: Server<unknown>, url: URL): Response | Promise<Response> {
    const match = matchRoute(this.routes, req.method, url.pathname);
    if (match === 404) throw new ApiError(404, "unknown_url", "There is nothing at this address. This API has GET /v1/models, POST /v1/chat/completions, /v1/artifacts and /v1/notifications.");
    if (match === 405) throw new ApiError(405, "method_not_allowed", "This address doesn't take this method.");
    const key = this.keyOf(req, server);
    return match.route.run({ req, server, url, params: match.params, body: {} }, null, null, key);
  }

  /**
   * The key a request came with, if it works. A right one is never held up. Wrong ones are, more and more: not to stop
   * guessing, which is hopeless anyway, but so that a script with an old key doesn't keep the server busy. Each wrong key
   * counts for itself, and only wrong ones are held up for others at the same address.
   */
  private keyOf(req: Request, server: Server<unknown>): KeyRow {
    const given = /^Bearer +(\S{1,512}) *$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!given) throw new ApiError(401, "missing_api_key", "Send your API key in a header: Authorization: Bearer YOUR_KEY");
    return this.keyFor(given, clientAddress(req, server.requestIP(req)?.address, this.d.config.clientAddressHeader));
  }

  /** The same for one that came another way (remote/). */
  keyFor(given: string, address: string): KeyRow {
    const found = this.d.keys.find(given);
    if (typeof found !== "string") return found;
    const t = this.throttle.begin(hashOfKey(given), address);
    if (t.waitMs > 0) throw new ApiError(429, "too_many_wrong_keys", "Too many tries with keys that don't work. Check the key, then try again later.", null, Math.ceil(t.waitMs / 1000));
    throw new ApiError(401, "invalid_api_key", REFUSED[found]);
  }

  /** A key was deleted or switched off, or an account changed: what runs with a key that no longer works ends. */
  recheck() {
    for (const [stop, { key }] of this.running) {
      const k = this.d.keys.stillWorks(key);
      if (typeof k === "string") stop.abort(new ApiError(401, "invalid_api_key", REFUSED[k]));
    }
  }

  get busy(): boolean {
    return this.running.size > 0;
  }

  /** The server stops soon: no new answers, and those that nothing was written of yet end. */
  leave() {
    this.leaving = true;
    for (const [stop, r] of this.running) if (!r.begun) stop.abort(restarting());
  }

  /** Answers being written. */
  get writing(): number {
    return this.running.size;
  }

  /** It can't wait for them any longer. */
  cutOff() {
    for (const stop of this.running.keys()) stop.abort(restarting());
  }

  // ---- models ----

  /** Every model there is, also while its node is off or loading: a program that keeps the list shouldn't lose it then. */
  private async models(): Promise<NodeModelInfo[]> {
    const { pool } = this.d;
    if (pool.all().some((n) => n.unknown)) await Promise.race([pool.look(60_000), Bun.sleep(NODE_WAIT_MS)]);
    return pool.models();
  }

  /** The model "default" stands for, the same as the chats use; null: none, or a node has a model of its own with that id. */
  private now = (): NodeModelInfo | null => (this.d.models.has(DEFAULT) ? null : this.d.pool.current());
  /** The model a program means. */
  private meant = (asked: string): string | null => (asked === DEFAULT && !this.d.models.has(DEFAULT) ? (this.now()?.id ?? this.d.models.chosen) : this.d.models.meant(asked));

  /** Who asks for a model that is offline waits for it (pi does): its node is asked anew, as it's seldom asked while it's down. */
  private async isBack(asked: string): Promise<void> {
    const { pool } = this.d, id = this.meant(asked);
    if (id !== null && !pool.canUse(id)) await Promise.race([pool.look(LOOK_AGAIN_MS), Bun.sleep(NODE_WAIT_MS)]);
  }

  /** By any of its ids. */
  private async model(asked: string): Promise<NodeModelInfo> {
    const list = await this.models();
    const id = this.meant(asked);
    const m = list.find((m) => m.id === id);
    if (m) return m;
    // Known from before: its node can't be asked, is paused or was removed.
    if (id !== null) throw fromNode({ code: "no_node" }, this.d.pool.why(id));
    if (asked === DEFAULT) throw noModel();
    throw new ApiError(404, "model_not_found", `There is no model "${asked.slice(0, 100)}". GET /v1/models lists them.`, "model");
  }

  /** OpenAI's four fields, and what helps to choose. */
  private card(m: NodeModelInfo, id: string) {
    const levels = m.thinking?.levels ?? [], stands = id === DEFAULT && m.id !== DEFAULT;
    return {
      id, object: "model", created: typeof (m as { created?: unknown }).created === "number" ? (m as unknown as { created: number }).created : 0, owned_by: "inference",
      name: stands ? DEFAULT_NAME : this.d.models.nameOf(m.id), ...(stands ? { stands_for: this.d.models.publicId(m.id) } : {}), available: this.d.pool.canUse(m.id), context_length: m.max_context,
      images: m.capabilities?.images === true, tools: m.capabilities?.tools === true,
      reasoning_efforts: levels, default_reasoning_effort: levels.length ? (m.thinking?.default ?? null) : null,
    };
  }

  // ---- setting up a coding agent ----

  private named = (list: NodeModelInfo[]): SetupModel[] => list.map((info) => {
    const { models } = this.d;
    return { info, id: models.publicId(info.id), name: models.nameOf(info.id), prices: models.prices(info.id), others: models.otherIds(info.id) };
  });

  /** The models as an agent gets them, for the settings page. */
  offers = () => offers(this.named(this.d.pool.models()), this.d.config.maxOutputTokens).map(({ others: _, ...m }) => m);

  private async setupModels(): Promise<SetupModel[]> {
    const list = this.named(await this.models()), now = this.now();
    if (!list.length) throw noModel();
    // First, as it's the one to suggest. The scripts know its id too.
    return now ? [{ info: now, id: DEFAULT, name: DEFAULT_NAME, prices: this.d.models.prices(now.id), others: [] }, ...list] : list;
  }

  private chosenOf(c: Call, list: readonly SetupModel[]): string | null {
    const asked = c.url.searchParams.get("default");
    if (asked === null) return null;
    const id = this.d.models.meant(asked);
    const m = list.find((m) => m.id === asked) ?? list.find((m) => m.info.id === id && m.id !== DEFAULT);
    if (!m) throw new ApiError(404, "model_not_found", `There is no model "${asked.slice(0, 100)}". GET /v1/setup/models lists them.`, "default");
    return m.id;
  }

  private setupOf(c: Call): SetupOf {
    const address = addressOf(c.req, this.d.config.https);
    if (!address) throw new ApiError(421, "unknown_host", "This server doesn't answer under this name.");
    return { id: c.url.searchParams.get("provider") === "host" ? providerId(address) : OLD_PROVIDER, product: this.d.config.productName, base: `${address}/v1`, maxOutput: this.d.config.maxOutputTokens };
  }

  // ---- answers ----

  /** What a request asks, checked and in the node's form. Nothing of the body itself is kept. */
  private async read(c: Call, key: KeyRow, take: (bytes: number) => void): Promise<{ asked: Asked; talk: Talk; bodyAt: number }> {
    const { pool, config } = this.d;
    if (!/^application\/json\b/i.test(c.req.headers.get("content-type") ?? "")) throw new ApiError(415, "unsupported_media_type", "Send JSON, with Content-Type: application/json.");
    const bytes = await readBody(c.req, MAX_BODY, take);
    const bodyAt = performance.now();
    // From here on it may be silent for as long as it takes: Bun would end the connection after its idle timeout.
    c.server.timeout(c.req, 0);
    const sent = parseBody(bytes.toString("utf8"));
    const asked = readAsked(sent);
    const model = await this.model(asked.model);
    const name = asked.thread?.base;
    const size = name ? pool.knows(key.user_id, name, model.id) : null;
    if (name && !size) throw threadUnknown(); // at once, not after a wait for its turn
    const body = bodyForNode(sent, model, config.maxOutputTokens, size);
    const raw = asked.thread && body.messages.length ? elementsOf(bytes, "messages") : null;
    if (raw && raw.length !== body.messages.length) throw bad("messages", "messages must be there once.");
    const talk = new Talk({ ...body, stream: true, stream_options: { include_usage: true } }, { person: key.user_id, ...(raw ? { raw } : {}), ...(name ? { base: { name, size: size! } } : {}) });
    if (size && talk.size.bytes > MAX_BODY) throw new ApiError(413, "payload_too_large", `A conversation can be at most ${MAX_BODY / 1024 / 1024} MiB, images included.`);
    return { asked, talk, bodyAt };
  }

  private async complete(c: Call, key: KeyRow): Promise<Response> {
    if (this.leaving) throw restarting();
    const since = performance.now();
    const { keys, pool } = this.d;
    const seat = this.limits.enter(key.id, key.user_id);
    const stop = new AbortController();
    let reply: Reply | null = null;
    let round: Round | null = null;
    let ended = false;
    const over = () => {
      if (ended) return;
      ended = true;
      this.running.delete(stop);
      c.req.signal.removeEventListener("abort", left);
      reply?.end();
      seat.leave();
    };
    /** The caller has gone. (Then nobody may ever read or cancel the stream they were to get.) */
    const left = () => {
      stop.abort();
      over();
    };
    /** Why it stopped; null: the caller is gone. */
    const failed = (err: unknown): ApiError | null => {
      if (stop.signal.aborted) return stop.signal.reason instanceof ApiError ? stop.signal.reason : null;
      if (c.req.signal.aborted) return null;
      if (err instanceof ApiError) return err;
      if (reply?.refused) return fromNode({ code: "no_node" }, reply.refused);
      console.error(`api: an answer failed: ${where(err)}`);
      return new ApiError(502, "engine_error", "The model's node didn't answer.");
    };
    try {
      const { asked, talk, bodyAt } = await this.read(c, key, seat.take);
      if (this.leaving) throw restarting(); // the body can have taken a while
      const still = keys.stillWorks(key.id);
      if (typeof still === "string") throw new ApiError(401, "invalid_api_key", REFUSED[still]);
      keys.used(still);
      c.req.signal.throwIfAborted();
      c.req.signal.addEventListener("abort", left, { once: true });
      const mine = { key: key.id, begun: false };
      this.running.set(stop, mine);

      // All requests of a key are one "chat" for the queue: they take turns with each other, after its owner's own chats.
      reply = pool.open({
        chat: `key:${key.id}`, person: key.user_id, category: "key", since, keep: this.d.programs.of(key.id),
        // Asked each time: it can be renamed while this runs. A deleted key keeps its last name.
        key: { id: key.id, get name() { return keys.nameOf(key.id) ?? still.name; } },
        onRound: (r) => (round = r),
      });
      const { send } = reply;
      /** What the program can go on from, if it asked. */
      const named = () => ({ ...NO_STORE, ...(asked.thread && talk.kept ? { "X-Thread": talk.name } : {}) });
      const why = () => reply?.refused ?? null;
      const begin = async () => {
        const res = await send(talk, { method: "POST", headers: { "Content-Type": "application/json" }, signal: stop.signal });
        if (!res.ok || !res.body) throw fromNode(((await res.json().catch(() => null)) as { error?: Record<string, unknown> } | null)?.error ?? {}, why());
        return noted(pieces(res.body), () => (mine.begun = true));
      };
      if (asked.stream) {
        const out = streamed(evenly(await begin(), () => (round && keys.evenFor(key.user_id) ? round : null)), asked, { why, left, over, failed });
        return new Response(out, { headers: { ...named(), "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" } });
      }
      const quiet = this.d.quiet ?? QUIET;
      const work = begin().then((from) => whole(from, asked.model, why));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const long = new Promise<null>((r) => (timer = setTimeout(() => r(null), bodyAt + quiet.afterMs - performance.now())));
      const done = await Promise.race([work, long]).finally(() => clearTimeout(timer));
      if (!done) return new Response(later(work, quiet.everyMs, { left, over, failed }), { headers: { ...named(), "Content-Type": "application/json;charset=utf-8", "X-Accel-Buffering": "no" } });
      const answer = Response.json(done, { headers: named() });
      over();
      return answer;
    } catch (err) {
      const e = failed(err);
      over();
      if (e) throw e;
      return new Response(null, { status: 499 }); // nobody is there to read it
    }
  }
}

/** The same, and `begun` is called at the first word of the answer. */
async function* noted(from: AsyncGenerator<Piece>, begun: () => void): AsyncGenerator<Piece> {
  for await (const p of from) {
    const d = typeof p === "string" ? undefined : p.chunk.choices?.[0]?.delta;
    if (d?.content || d?.reasoning_content || d?.tool_calls) begun();
    yield p;
  }
}

const DEFAULT_NAME = "Default model";
const noModel = () => new ApiError(503, "model_unavailable", "There is no model to use right now. Try again later.", null, 30);

const NO_STORE = { "Cache-Control": "no-store" };

/** Settings as a file has them: a script can save them as they are. */
const settings = (v: object) => new Response(`${JSON.stringify(v, null, 2)}\n`, { headers: { ...NO_STORE, "Content-Type": "application/json; charset=utf-8" } });
const missingDefault = () => { throw bad("default", "Name a model with ?default=. GET /v1/setup/models lists them.", "missing_required_parameter"); };

function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** An unexpected error for the log: what kind and where. Not its message, which could repeat something of the request. */
function where(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const at = (err.stack ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("at ")).slice(0, 4);
  return [err.name, ...at].join(" ");
}
