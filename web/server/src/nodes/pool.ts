// All nodes together: which one writes a reply, what happens when it can't, and pausing, stopping and removing nodes
// without cutting replies off.
//
// A reply stays on the node it began on, with all its slices and tool turns. When its node fails before anything was
// written, the next one gets it, each once.

import type { NodeModelInfo } from "../llm.ts";
import type { Models } from "../models.ts";
import { type Caller, CUT_OFF_BY_ADMIN, type Failed, leave as letGo, Out, type Turn } from "../node-queue.ts";
import { Entry, type Open } from "../usage/entry.ts";
import type { ProxyNode } from "../web/node-proxy.ts";
import type { FetchFn } from "./link.ts";
import { type After, ComputeNode, type Guest, type NodeTimes } from "./node.ts";
import type { NodeChange, NodeStore, StoredNode } from "./store.ts";
import { knownAs, NOT_KNOWN, type Size, Talk } from "./threads.ts";

// What a reply says when no node can write it. The UI shows them as they are.
const SAVED = "Your message is saved; use Retry when it's back.";
/** No node can be reached: they're off, or the way to them is. */
export const NODE_OFFLINE = `The model is offline right now. ${SAVED}`;
export const NODE_PAUSED = `The model is paused right now. ${SAVED}`;
export const NODE_LOADING = "The model is being loaded right now. Your message is saved; use Retry in a minute or two.";
export const NO_NODE = "There is no model here yet: an admin has to add a node first. Your message is saved.";

/** How much longer (in seconds) than elsewhere a chat waits for the node that knows it, besides what reading it anew takes. */
const SPARE_S = 5;
/** What was heard from a node less than this ago counts as now. */
const FRESH_MS = 2000;
/** Errors that are the request's own fault: another node would say the same. */
const OWN_FAULT = /^(invalid_|images_|remote_image|unsupported_|image_role|payload_too_large|conversation_deleted$)/;
const TOO_LONG = "context_length_exceeded";

export interface PoolDeps {
  store: NodeStore;
  models: Models;
  /** Tokens a reply writes before others get a turn. */
  slice: () => number;
  /** How many people each node answers at the same time. */
  people?: () => number;
  count?: Open;
  /** Which node wrote in a chat last. */
  lastNode: (chat: string) => string | null;
  setLastNode: (chat: string, node: string) => void;
  fetch?: FetchFn;
  times?: NodeTimes;
}

/** One reply, or one piece of short work, on its node. `end` it when it's over. */
export interface Reply {
  /** For all its requests to /v1/chat/completions, whatever host they name. */
  fetch: typeof fetch;
  /** The same for one that is taken apart already. */
  send(talk: Talk, init: RequestInit): Promise<Response>;
  /** Why no node could write it; null when a node did, or said itself what was wrong. */
  readonly refused: string | null;
  /** It waits for its person, perhaps for minutes: others get its place among those who are answered. Its next request takes one anew. */
  rest(): void;
  end(): void;
}

export class NodePool {
  private readonly nodes = new Map<string, ComputeNode>();
  private readonly log = (n: ComputeNode, text: string) => console.log(`node ${n.name}: ${text}`);
  private closed = false;
  /** Told when something changed at a node that those who watch it see: its state, or who has or waits for a slot. It may be in the
   * middle of that. */
  moved: () => void = () => {};

  constructor(private readonly d: PoolDeps) {
    for (const row of d.store.all()) {
      if (!row.removing) {
        this.admit(row);
        continue;
      }
      // The last reply it waited for ended with the server.
      d.store.remove(row.id);
      d.store.note(null, { id: row.id, name: row.name || new URL(row.address).hostname }, "Removed");
    }
  }

  private admit(row: StoredNode): ComputeNode {
    let state = "";
    const n = new ComputeNode(row, {
      slice: this.d.slice, people: this.d.people, fetch: this.d.fetch, times: this.d.times,
      changed: (n) => {
        const now = n.problem ? `can't be used: ${n.problem.message}` : `answers, engine ${n.engine}`;
        if (now !== state) this.log(n, (state = now));
        this.changed(n);
        this.moved();
      },
    });
    n.queue.turns.onChange = () => this.moved();
    if (row.lost.length) this.log(n, `its ${row.lost.join(" and ")} key can't be read with this server's key file; enter it again in the settings`);
    this.nodes.set(row.id, n);
    void n.look();
    return n;
  }

  all(): ComputeNode[] {
    return [...this.nodes.values()];
  }

  get(id: string): ComputeNode | null {
    return this.nodes.get(id) ?? null;
  }

  // ---- models ----

  /** What to call a node in what it did, whether or not it's still here. */
  nameOf(id: string): string {
    return this.get(id)?.name ?? this.d.store.lastName(id) ?? "Removed node";
  }

  /** The nodes that count for what the models can do: those an admin hasn't taken out. */
  private get serving(): ComputeNode[] {
    return this.all().filter((n) => !n.row.paused && !n.row.removing && n.row.keys.inference);
  }

  /** The models of all nodes, in the order they became known. One that several have can do what all of them can. */
  models(): NodeModelInfo[] {
    const by = new Map<string, NodeModelInfo[]>();
    for (const n of this.serving) for (const m of n.models) by.set(m.id, [...(by.get(m.id) ?? []), m]);
    return this.d.models.sorted([...by.keys()]).map((id) => together(by.get(id)!));
  }

  /** The names of the nodes that have a model. */
  nodesOf(model: string): string[] {
    return this.serving.filter((n) => n.model(model)).map((n) => n.name);
  }

  /** The model replies use: the admin's choice; without one, the first that can be used now, else the first known. */
  current(): NodeModelInfo | null {
    const all = this.models();
    return all.find((m) => m.id === this.d.models.chosen) ?? all.find((m) => this.canUse(m.id)) ?? all.find((m) => m.status === "ready") ?? all[0] ?? null;
  }

  canUse(model: string): boolean {
    return this.all().some((n) => n.canWrite(model));
  }

  get empty(): boolean {
    return this.nodes.size === 0;
  }

  /** How fast one reply is written, as far as it's known. */
  get tokensPerS(): number | null {
    const all = this.all().map((n) => n.queue.tokensPerS).filter((s) => s !== null);
    return all.length ? all.reduce((a, b) => a + b, 0) / all.length : null;
  }

  /** Asks all nodes how they are; what is known from less than `maxAge` ms ago is good enough. */
  async look(maxAge = FRESH_MS): Promise<void> {
    await Promise.all(this.all().map((n) => n.look(maxAge)));
  }

  /** The nodes the web tools may use. */
  readonly proxies = (): ProxyNode[] => this.all().filter((n) => n.proxy && !n.row.paused && !n.row.removing).map((n) => n.proxy!);

  /** Why nobody can write with this model now. */
  why(model: string | null): string {
    if (this.empty) return NO_NODE;
    const nodes = this.all().filter((n) => n.row.keys.inference && (!model || n.model(model) || n.unknown || n.models.length === 0));
    if (nodes.some((n) => !n.row.paused && !n.row.removing && !n.problem && (n.after?.what === "restart" || n.engine === "starting" || n.engine === "draining"))) return NODE_LOADING;
    return nodes.length > 0 && nodes.every((n) => n.row.paused || n.row.removing) ? NODE_PAUSED : NODE_OFFLINE;
  }

  // ---- choosing ----

  /**
   * The node for a reply. The one that wrote in the chat last still knows the conversation: it's the best one as long as
   * waiting there doesn't take longer than reading everything anew elsewhere. Else the one where it's soonest its turn,
   * and among those the emptiest.
   */
  choose(model: string, o: { chat?: string; person?: string; skip?: ReadonlySet<ComputeNode>; input?: number; longerThan?: number; talk?: Talk } = {}): ComputeNode | null {
    let able = this.all().filter((n) => n.canWrite(model) && !o.skip?.has(n) && (n.model(model)?.max_context ?? 0) > (o.longerThan ?? 0));
    if (able.length === 0) return null;
    // Not to where they would have to wait in line, if they'd be let in elsewhere.
    const { person } = o;
    const open = person === undefined ? able : able.filter((n) => n.queue.turns.letsIn(person));
    if (open.length > 0) able = open;
    const best = able.reduce((a, b) => ((b.waitS - a.waitS || b.fullness - a.fullness) < 0 ? b : a));
    const lastId = o.chat ? this.d.lastNode(o.chat) : null;
    const last = (o.talk?.needs && able.find((n) => o.talk!.isKnownTo(n.queue.known))) || able.find((n) => n.id === lastId);
    return last && last.waitS <= best.waitS + (o.input ?? 0) / best.readsPerS + SPARE_S ? last : best;
  }

  /** The same, and it has just answered. Counted in its `coming`, for the caller to take back. */
  private async find(model: string, o: Parameters<NodePool["choose"]>[1] & object, signal: AbortSignal): Promise<ComputeNode | null> {
    for (;;) {
      const n = this.choose(model, o);
      if (n) {
        n.coming++;
        await orAbort(n.look(FRESH_MS), signal).catch((err) => {
          n.coming--;
          throw err;
        });
        if (n.canWrite(model)) return n;
        n.coming--;
        continue;
      }
      // Perhaps one is back that was down when it was last asked.
      const old = this.all().filter((n) => !n.closing && n.row.keys.inference && !o.skip?.has(n) && n.age >= FRESH_MS);
      if (old.length === 0) return null;
      // The first good one will do: another may be dead and take its time.
      await orAbort(new Promise<void>((done) => {
        void Promise.all(old.map((n) => n.look(FRESH_MS).then(() => n.canWrite(model) && done()))).then(() => done());
      }), signal);
    }
  }

  /** What there is to say when no node can write: null while nothing is known yet. */
  get trouble(): "starting" | "offline" | null {
    if (this.why(this.current()?.id ?? null) === NODE_LOADING) return "starting";
    return this.all().some((n) => n.unknown) ? null : "offline";
  }

  /** The node that a person's requests are at, or that the next one would go to. */
  nodeOf(person: string): ComputeNode | null {
    const at = this.all().map((n) => ({ n, has: n.queue.turns.of(person) })).reduce((a, b) => (b.has > a.has ? b : a), { n: null as ComputeNode | null, has: 0 }).n;
    if (at) return at;
    const model = this.current();
    return model && this.choose(model.id, { person });
  }

  // ---- replies ----

  /** How much of a person's conversation has this name, if a node that can be used now still has it. */
  knows(person: string, name: Buffer, model: string): Size | null {
    for (const n of this.all()) {
      const size = n.canWrite(model) && n.queue.known.get(knownAs(person), name);
      if (size) return size;
    }
    return null;
  }

  /** The row of a request. */
  private entry(c: Caller, model: string): Entry {
    return new Entry(this.d.count, { person: c.person, category: c.category ?? "chat", key: c.key, model, since: c.since });
  }

  /** A request that can't be sent at all, because no node has a model. */
  unsent(c: Caller) {
    this.entry(c, this.d.models.chosen ?? "").end({ outcome: "failed", error: "no_node" });
  }

  open(c: Omit<Caller, "elsewhere" | "gone">): Reply {
    let gone = new AbortController();
    const turn: Turn = { left: 0 };
    let node: ComputeNode | null = null;
    let begun = false;
    let over = false;
    let since = c.since; // its first request began with the message, the ones after a tool on their own
    const guest: Guest = { end: () => gone.abort() };
    const leave = () => {
      const n = node;
      if (!n) return;
      letGo(turn);
      n.guests.delete(guest);
      this.settle(n);
    };
    const enter = (n: ComputeNode) => {
      if (n === node) return;
      leave();
      node = n;
      gone = new AbortController();
      n.guests.add(guest);
    };
    const ask = (talk: Talk, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const out = new Out(resolve, c.onWait, this.entry({ ...c, since }, String(talk.fields.model)));
        since = undefined;
        write(init, talk, out).then((failed) => failed && out.refuse(failed, reject), (err) => (out.fail(err, init.signal?.aborted), reject(err))).finally(() => out.wait(false));
      });
    const reply = {
      refused: null as string | null,
      send: ask,
      fetch: ((_input: string | URL | Request, init: RequestInit) =>
        ask(new Talk(JSON.parse(init.body as string) as { model: string }, c.short ? {} : { person: c.person, pictures: c.pictures }), init)) as typeof fetch,
      rest: () => {
        turn.left = 0;
        letGo(turn);
      },
      end: () => {
        over = true;
        leave();
      },
    };
    const send = async (n: ComputeNode, init: RequestInit, talk: Talk, out: Out, elsewhere?: () => boolean): Promise<Failed | null> => {
      out.entry.node = n.id;
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${n.row.keys.inference}`);
      talk.kept = n.canRemember;
      let written = true;
      try {
        const failed = await n.queue.write({ ...c, gone: gone.signal, elsewhere }, turn, `${n.row.address}/v1/chat/completions`, { ...init, headers }, talk, out);
        written = failed === null;
        // Whoever asked reads the node's words: not with its key in them, should it repeat that.
        if (failed && typeof failed.error.message === "string" && n.row.keys.inference) failed.error.message = failed.error.message.replaceAll(n.row.keys.inference, "…");
        return failed;
      } finally {
        if (written) {
          begun = true;
          if (!c.short && !over) this.d.setLastNode(c.chat, n.id);
        }
      }
    };
    const write = async (init: RequestInit, talk: Talk, out: Out): Promise<Failed | null> => {
      reply.refused = null;
      if (begun) {
        const failed = await send(node!, init, talk, out);
        if (failed?.cause !== undefined) reply.refused = gone.signal.aborted ? CUT_OFF_BY_ADMIN : NODE_OFFLINE;
        return failed;
      }
      const signal = init.signal ? AbortSignal.any([init.signal, out.closed]) : out.closed;
      const skip = new Set<ComputeNode>();
      const model = String(talk.fields.model);
      const input = talk.tokens;
      let longerThan = 0;
      let last: Failed | null = null;
      for (;;) {
        const n = await this.find(model, { chat: c.chat, person: c.short ? undefined : (c.person ?? c.chat), skip, input, longerThan, talk }, signal);
        if (!n) break;
        enter(n);
        n.coming--;
        // This one would be the better place, but it doesn't have the conversation, and neither does this server.
        if (talk.needs && !talk.isKnownTo(n.queue.known)) return { error: NOT_KNOWN, status: 409 };
        const failed = await send(n, init, talk, out, () => this.choose(model, { skip: new Set([...skip, n]), longerThan }) !== null);
        if (!failed) return null;
        if (failed.moved) continue; // that node takes nothing new: it isn't found again
        if (failed.error === NOT_KNOWN) return failed;
        skip.add(n);
        last = failed;
        const code = String(failed.error.code ?? "");
        if (code === TOO_LONG) longerThan = n.model(model)?.max_context ?? longerThan;
        else if (failed.cause === undefined && OWN_FAULT.test(code)) break;
        else {
          this.log(n, `didn't take a reply (${failed.status ?? "no answer"} ${code})`);
          n.doubt();
        }
      }
      // What a node said about the request itself, or about its own trouble, is worth reading; that it can't be used isn't.
      const said = last && last.cause === undefined && last.error.code !== "engine_unavailable" && ![401, 403].includes(last.status ?? 0);
      if (said) return last;
      // What they are up to now.
      await orAbort(Promise.race([Promise.all([...skip].map((n) => n.look(FRESH_MS))), Bun.sleep(FRESH_MS)]), signal);
      reply.refused = this.why(model);
      return { error: { code: "no_node", type: "server_error", message: reply.refused }, status: 503 };
    };
    return reply;
  }

  // ---- what changes ----

  /** An admin changed how many people are answered at the same time. */
  limitsChanged() {
    for (const n of this.all()) n.queue.turns.changed();
  }

  /** A node's state is known anew, or an admin changed something. */
  private changed(n: ComputeNode) {
    if (this.closed) return;
    this.d.models.seen(this.models());
    // Those who wait there go elsewhere. Without another node they stay, unless this one is really gone.
    if (!n.usable && (n.models.some((m) => this.canUse(m.id)) || (!n.closing && n.failures >= 3))) n.queue.turns.sendAway();
  }

  add(n: Parameters<NodeStore["add"]>[0]): ComputeNode {
    return this.admit(this.d.store.add(n));
  }

  change(n: ComputeNode, c: NodeChange) {
    n.update(this.d.store.change(n.id, c));
    this.changed(n);
    if (n.unknown) void n.look();
  }

  /**
   * Does something to a node that ends its replies: once they're all written (`now`: at once). Until then it takes
   * nothing new. `false`: it has to wait.
   */
  async when(n: ComputeNode, what: After["what"], now: boolean, by: string | null): Promise<boolean> {
    n.trouble = null;
    n.after = { what, by };
    if (what === "remove") n.update(this.d.store.change(n.id, { removing: true }));
    if (now) for (const g of [...n.guests]) g.end();
    this.changed(n);
    if (what === "remove") {
      if (n.guests.size > 0) return false;
      this.drop(n);
      return true;
    }
    if (n.guests.size > 0 && !now) return false;
    await this.act(n, now);
    return true;
  }

  /** Never mind: it goes on as before. */
  cancel(n: ComputeNode) {
    if (n.after?.what === "remove") n.update(this.d.store.change(n.id, { removing: false }));
    n.after = null;
    this.changed(n);
  }

  /** A reply on it is over: was that the last one something waited for? */
  private settle(n: ComputeNode) {
    if (!n.after || n.guests.size > 0 || this.closed || !this.nodes.has(n.id)) return;
    if (n.after.what === "remove") return this.drop(n);
    const { what, by } = n.after;
    this.act(n, false).catch((err: Error) => {
      n.trouble = `${what === "stop" ? "Stopping" : "Restarting"} the engine didn't work. ${err.message}`;
      this.d.store.note(by, n, n.trouble);
    });
  }

  /** Stops or restarts the engine now. What others run there may finish, unless `now`. */
  private async act(n: ComputeNode, now: boolean) {
    const what = n.after!.what;
    try {
      await n.link.json(`/v1/admin/engine/${what}${now ? "?drain_timeout_s=0" : ""}`, { method: "POST", key: n.row.keys.admin });
      n.engine = "draining"; // until it says more
      n.stopped = what === "stop";
    } finally {
      n.after = null;
      setTimeout(() => n.doubt(), 400).unref?.();
    }
  }

  private drop(n: ComputeNode) {
    this.d.store.remove(n.id);
    this.d.store.note(n.after?.by ?? null, n, "Removed");
    this.nodes.delete(n.id);
    this.log(n, "removed");
    void n.close();
    this.d.models.seen(this.models());
  }

  async shutdown() {
    this.closed = true;
    await Promise.all(this.all().map((n) => n.close()));
  }
}

/** One model as several nodes have it: what every one of them can do. */
export function together(list: NodeModelInfo[]): NodeModelInfo {
  const [first, ...more] = list as [NodeModelInfo, ...NodeModelInfo[]];
  if (more.length === 0) return first;
  const every = (what: "thinking" | "tools" | "images") => list.every((m) => m.capabilities?.[what] === true);
  const levels = (first.thinking?.levels ?? []).filter((l) => more.every((m) => m.thinking?.levels?.includes(l)));
  const defaults = list.map((m) => m.thinking?.default).filter((d): d is string => !!d && levels.includes(d));
  const usual = defaults.sort((a, b) => defaults.filter((d) => d === b).length - defaults.filter((d) => d === a).length)[0];
  const least = (n: Array<number | undefined>) => n.reduce((a, b) => (a === undefined ? b : b === undefined ? a : Math.min(a, b)));
  return {
    ...first,
    status: list.some((m) => m.status === "ready") ? "ready" : first.status,
    max_context: least(list.map((m) => m.max_context))!,
    capabilities: { thinking: every("thinking") && levels.length > 0, tools: every("tools"), images: every("images") },
    thinking: { levels, default: usual ?? levels[0], can_disable: levels.includes("none") },
    defaults: { ...first.defaults, max_tokens: least(list.map((m) => m.defaults?.max_tokens)) },
  };
}

function orAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
