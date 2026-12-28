// The nodes part of the API (INF-10), for admins only: the list, adding, changing, pausing and removing, and the few calls
// of a node's admin API that the settings need. Nothing else can be reached at a node from here, and the keys never come
// back out: only whether each one is set.

import { normalized } from "../files/unicode.ts";
import { admin, type Call, HttpError, json, type Me, type Route } from "../http.ts";
import type { Models } from "../models.ts";
import { checkAddress, placeOf } from "./address.ts";
import { checkKey, type Found, inspect } from "./check.ts";
import { NodeError } from "./link.ts";
import type { ComputeNode } from "./node.ts";
import type { NodePool } from "./pool.ts";
import { KEY_KINDS, type Keys } from "./secrets.ts";
import type { NodeStore } from "./store.ts";

/** How long a page waits for a node before it shows what was known. */
const PAGE_WAIT_MS = 1200;
const MAX_NAME = 60;
const LOG_LINES = 500;

export interface NodeDeps {
  pool: NodePool;
  store: NodeStore;
  models: Models;
  /** Registers an open stream of an admin; returns what forgets it. */
  follow: (me: Me, close: () => void) => () => void;
}

/** A node's state in one word; the words people read are the UI's. */
export type NodeState = "checking" | "ready" | "loading" | "finishing" | "stopped" | "failed" | "watchdog" | "paused" | "unreachable" | "refused" | "web";

function stateOf(n: ComputeNode): NodeState {
  if (n.closing && n.guests.size > 0) return "finishing";
  if (n.row.paused) return "paused";
  if (n.unknown) return "checking";
  if (n.problem) return n.problem.problem === "unreachable" ? "unreachable" : "refused";
  if (n.engine === "none" || !n.row.keys.inference) return "web";
  return ({ ready: "ready", starting: "loading", draining: "finishing", stopping: "finishing", stopped: "stopped", failed: "failed", tripped: "watchdog" } as const)[n.engine];
}

const words = (list: string[]) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

export function nodeRoutes(d: NodeDeps): Route[] {
  const { pool, store, models } = d;

  const nodeOf = (c: Call): ComputeNode => {
    const n = pool.get(c.params.id!);
    if (!n) throw new HttpError(404, "This node isn't here any more.");
    return n;
  };
  const named = (n: ComputeNode) => ({ id: n.id, name: n.name });

  function view(n: ComputeNode) {
    const has = (k: keyof Keys) => n.row.keys[k] !== undefined;
    const known = !n.unknown && !n.problem;
    return {
      id: n.id, name: n.row.name, ownName: n.ownName, address: n.row.address, createdAt: n.row.createdAt,
      state: stateOf(n),
      /** Why it can't be used, or what went wrong last. */
      why: n.problem?.message ?? ((n.engine === "failed" || n.engine === "tripped") && n.lastError ? sentence(n.lastError.replace(/^stopped by the watchdog: /, "")) : null),
      trouble: n.trouble,
      /** New settings didn't start: it runs with the ones before. */
      rolledBack: known && n.engine === "ready" && !!n.lastError,
      paused: n.row.paused, after: n.after?.what ?? null, ours: n.guests.size,
      keys: { inference: has("inference"), admin: has("admin"), web: has("web") }, lost: n.row.lost,
      web: { on: n.row.web, offered: known ? n.info.capabilities?.web_fetch === true : null },
      models: n.models.map((m) => ({ id: m.id, name: models.nameOf(m.id), maxContext: m.max_context })),
      engine: { state: known ? n.engine : null, name: (n.info.engine?.name as string | undefined) || null, version: (n.info.engine?.version as string | undefined) || null },
      version: typeof n.info.version === "string" ? n.info.version : null,
      slots: known ? n.slots : null, slotList: known && n.engine !== "stopped" ? n.slotList : null, ...(known ? n.busy : { running: null, waiting: null }),
      tokensPerS: known ? n.tokensPerS : null, machine: known ? n.machine : null,
    };
  }

  /** Each as fresh as it can be in a short time: one that is dead doesn't hold up the page. */
  const fresh = (nodes: ComputeNode[]) => Promise.race([Promise.all(nodes.map((n) => n.live())), Bun.sleep(PAGE_WAIT_MS)]);
  const list = () => ({ nodes: pool.all().map(view) });

  /** What a node said no to, for the page. Its status isn't passed on: a 401 there isn't one here. */
  const explain = (err: unknown): HttpError => {
    if (!(err instanceof NodeError)) throw err;
    if (err.problem === "unreachable") return new HttpError(502, `The node can't be reached. ${err.message}`);
    if (err.problem === "key" || err.problem === "rights") return new HttpError(502, "The node doesn't accept the admin key any more. Enter it again under Connection.");
    if (err.problem === "refused") return new HttpError(409, sentence(err.message));
    return new HttpError(502, err.message);
  };
  const adminKey = (n: ComputeNode): string => {
    const key = n.row.keys.admin;
    if (!key) throw new HttpError(409, "This node has no admin key here, so it can't be configured.");
    return key;
  };

  function nameIn(raw: unknown): string {
    const name = typeof raw === "string" ? normalized(raw, "NFC").replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim() : "";
    if ([...name].length > MAX_NAME) throw new HttpError(400, `Use at most ${MAX_NAME} characters.`, "name");
    return name;
  }
  function keysIn(raw: unknown): Keys {
    const given = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    return Object.fromEntries(KEY_KINDS.map((k) => [k, checkKey(given[k], k)]).filter(([, v]) => v !== undefined)) as Keys;
  }
  const publicly = ({ self: _, ...found }: Found) => found;
  /** Said before anything is asked there. */
  function notHere(address: string, except?: ComputeNode) {
    const twin = pool.all().find((n) => n !== except && placeOf(n.row.address) === placeOf(address));
    if (twin) throw new HttpError(400, twin.row.removing ? "The node at this address is still being removed." : `This node is already here, as ${twin.name}.`, "address");
  }
  /** The same node under another address. */
  function notTwice(found: Found, except?: ComputeNode) {
    const twin = found.self && pool.all().find((n) => n !== except && !n.row.removing && `${n.info.name} ${n.info.started_at}` === found.self);
    if (twin) throw new HttpError(400, `This is the same node as ${twin.name}, at another address.`, "address");
  }
  function usableFor(found: Found, keys: Keys, web: boolean) {
    if (web && !found.web.offered) throw new HttpError(400, "This node doesn't offer web access: it's switched off in its config.", "web");
    if (web && !found.web.allowed) throw new HttpError(400, "For web access the node needs a key that allows it.", "web");
    if (!keys.inference && !web) throw new HttpError(400, "Enter the inference key.", "inference");
  }

  async function logs(c: Call, me: Me): Promise<Response> {
    const n = nodeOf(c);
    const source = c.url.searchParams.get("source") === "node" ? "node" : "engine";
    const stop = new AbortController();
    const query = `source=${source}&tail=${LOG_LINES}`;
    const line = (l: any) => ({ seq: Number(l?.seq) || 0, time: String(l?.time ?? "").slice(0, 40), text: String(l?.text ?? "").slice(0, 9000) });
    if (c.url.searchParams.get("follow") !== "1") {
      const r = await n.link.json(`/v1/admin/logs?${query}`, { key: adminKey(n) }).catch((err) => { throw explain(err); });
      return json({ lines: (Array.isArray(r.data) ? r.data : []).map(line) });
    }
    // The node sends headers at once, so a dead one is noticed in time.
    const patience = setTimeout(() => stop.abort(new DOMException("too slow", "TimeoutError")), 5000);
    const res = await n.link.open(`/v1/admin/logs?${query}&follow=true`, { key: adminKey(n), signal: stop.signal }).catch((err) => { throw explain(err); }).finally(() => clearTimeout(patience));
    c.server.timeout(c.req, 0);
    const enc = new TextEncoder();
    let forget = () => {};
    let ping: ReturnType<typeof setInterval> | undefined;
    const close = () => {
      forget();
      clearInterval(ping);
      stop.abort();
    };
    return new Response(new ReadableStream<Uint8Array>({
      async start(out) {
        const write = (s: string) => {
          try {
            out.enqueue(enc.encode(s));
          } catch {
            close();
          }
        };
        forget = d.follow(me, close);
        ping = setInterval(() => write(": ping\n\n"), 15_000);
        write("retry: 3000\n\n");
        void (async () => {
          try {
            let rest = "";
            const dec = new TextDecoder();
            for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
              const rows = (rest + dec.decode(bytes, { stream: true })).split("\n");
              rest = rows.pop()!.slice(0, 100_000);
              // Only lines of the log, in our own words: nothing the node sends goes through as it is.
              for (const row of rows) if (row.startsWith("data:")) write(`data: ${JSON.stringify(line(JSON.parse(row.slice(5))))}\n\n`);
            }
          } catch {
            // the node or the reader is gone
          }
          close();
          try {
            out.close();
          } catch {
            // closed already
          }
        })();
      },
      cancel: close,
    }), { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
  }

  const settingsView = (s: any) => ({
    /** What each token of a slot's size takes, and each slot besides, in bytes; null: the node doesn't say. */
    memory: s.memory?.token_bytes > 0 ? { token: Number(s.memory.token_bytes), slot: Number(s.memory.slot_bytes) || 0 } : null,
    version: Number(s.version) || 0, active: s.active ?? {}, pending: s.pending ?? null, schema: s.schema?.properties ?? {},
    failed: s.last_failed ? { settings: s.last_failed.settings ?? {}, error: String(s.last_failed.error ?? "").slice(0, 500), at: Date.parse(s.last_failed.time) || null } : null,
  });

  async function engine(n: ComputeNode, action: string, now: boolean, me: Me) {
    const key = adminKey(n);
    if (action === "start") {
      await n.link.json("/v1/admin/engine/start", { method: "POST", key }).catch((err) => { throw explain(err); });
      n.trouble = null;
      n.engine = "starting";
      n.stopped = false;
      setTimeout(() => n.doubt(), 400).unref?.();
      return store.note(me.user.id, named(n), "Started the engine");
    }
    if (action !== "stop" && action !== "restart") throw new HttpError(400, "unknown action");
    const waits = now ? 0 : n.guests.size;
    const word = action === "stop" ? "Stopped" : "Restarted";
    store.note(me.user.id, named(n), `${word} the engine${now && n.guests.size ? ` without waiting for ${n.guests.size} running` : waits ? `, once ${waits} running ${waits === 1 ? "reply is" : "replies are"} done` : ""}`);
    await pool.when(n, action, now, me.user.id).catch((err) => { throw explain(err); });
  }

  return [
    admin("GET", "/api/admin/nodes", async (_c, me) => {
      await fresh(pool.all());
      me.check();
      return json(list());
    }),

    admin("GET", "/api/admin/node-changes", (c) => {
      const node = c.url.searchParams.get("node");
      return json({ changes: store.changes(node, 100) });
    }),

    // What is there, without saving anything. `node`: a stored one, whose keys count where none are given, but only at its
    // own address.
    admin("POST", "/api/admin/node-check", async (c, me) => {
      const address = checkAddress(c.body.address);
      const n = typeof c.body.node === "string" ? pool.get(c.body.node) : null;
      const keys = { ...(n?.row.address === address ? n.row.keys : {}), ...keysIn(c.body.keys) };
      notHere(address, n ?? undefined);
      const found = await inspect(address, keys);
      me.check();
      notTwice(found, n ?? undefined);
      return json({ address, found: publicly(found) });
    }),

    admin("POST", "/api/admin/nodes", async (c, me) => {
      const [name, address, keys, web] = [nameIn(c.body.name), checkAddress(c.body.address), keysIn(c.body.keys), c.body.web === true];
      notHere(address);
      const found = await inspect(address, keys);
      usableFor(found, keys, web);
      me.check();
      notTwice(found);
      const n = pool.add({ name, address, web, keys });
      await n.look();
      store.note(me.user.id, named(n), `Added, at ${address}${web ? ", also for web access" : ""}`);
      return json({ ...list(), id: n.id }, 201);
    }),

    admin("GET", "/api/admin/nodes/:id", async (c, me) => {
      const n = nodeOf(c);
      await fresh([n]);
      me.check();
      return json({ node: view(n) });
    }),

    admin("PATCH", "/api/admin/nodes/:id", async (c, me) => {
      const n = nodeOf(c);
      const change: Parameters<NodePool["change"]>[1] = {};
      const notes: string[] = [];
      if (c.body.name !== undefined) {
        change.name = nameIn(c.body.name);
        if (change.name !== n.row.name) notes.push(change.name ? `Renamed to ${change.name}` : "Its own name again");
      }
      const address = c.body.address === undefined ? n.row.address : checkAddress(c.body.address);
      const moved = address !== n.row.address;
      if (moved) notHere(address, n);
      const given = keysIn(c.body.keys);
      // Keys are only ever sent to the address they were entered for: whoever changes that has to know them.
      const kept = moved ? {} : n.row.keys;
      const taken = KEY_KINDS.filter((k) => (c.body.keys as Record<string, unknown> | undefined)?.[k] === null);
      const keys: Keys = { ...kept, ...given };
      for (const k of taken) delete keys[k];
      if (moved && !Object.keys(given).length) throw new HttpError(400, "Enter the keys again: they are only sent to the address they were entered for.", "inference");
      const web = typeof c.body.web === "boolean" ? c.body.web : n.row.web;
      if (moved || Object.keys(given).length || (web && !n.row.web)) {
        const found = await inspect(address, keys);
        me.check();
        nodeOf(c);
        notTwice(found, n);
        usableFor(found, keys, web);
      } else if (!keys.inference && !(web && (keys.web ?? keys.inference))) throw new HttpError(400, "Without this key the node is of no use. Remove the node instead.", "inference");
      if (moved) {
        change.address = address;
        notes.push(`Moved to ${address}`);
      }
      const changed = moved ? KEY_KINDS.filter((k) => keys[k] ?? n.row.keys[k]) : [...(Object.keys(given) as Array<keyof Keys>), ...taken];
      if (changed.length) {
        change.keys = Object.fromEntries(changed.map((k) => [k, keys[k] ?? null]));
        const set = changed.filter((k) => keys[k]);
        const gone = changed.filter((k) => !keys[k]);
        if (set.length) notes.push(`New ${words(set)} key`);
        if (gone.length) notes.push(`Took away the ${words(gone)} key`);
      }
      if (web !== n.row.web) {
        change.web = web;
        notes.push(web ? "Web access switched on" : "Web access switched off");
      }
      if (typeof c.body.paused === "boolean" && c.body.paused !== n.row.paused) {
        change.paused = c.body.paused;
        notes.push(change.paused ? "Paused" : "Resumed");
      }
      const before = named(n);
      pool.change(n, change);
      if (n.unknown) await n.look();
      for (const note of notes) store.note(me.user.id, before, note);
      return json({ node: view(n) });
    }),

    // Goes once its running replies are written; `?now=1`: at once.
    admin("DELETE", "/api/admin/nodes/:id", async (c, me) => {
      const n = nodeOf(c);
      const now = c.url.searchParams.get("now") === "1";
      const running = n.guests.size;
      if (running) store.note(me.user.id, named(n), now ? `Removing it without waiting for ${running} running` : `Removing it, once ${running} running ${running === 1 ? "reply is" : "replies are"} done`);
      await pool.when(n, "remove", now, me.user.id);
      return json(list());
    }),

    // What waits for the last reply doesn't happen after all.
    admin("POST", "/api/admin/nodes/:id/cancel", (c, me) => {
      const n = nodeOf(c);
      if (n.after) store.note(me.user.id, named(n), n.after.what === "remove" ? "Kept it after all" : `Didn't ${n.after.what} the engine after all`);
      pool.cancel(n);
      return json({ node: view(n) });
    }),

    admin("POST", "/api/admin/nodes/:id/engine", async (c, me) => {
      const n = nodeOf(c);
      await engine(n, String(c.body.action ?? ""), c.body.now === true, me);
      return json({ node: view(n) }, 202);
    }),

    admin("GET", "/api/admin/nodes/:id/settings", async (c, me) => {
      const n = nodeOf(c);
      const s = await n.link.json("/v1/admin/settings", { key: adminKey(n) }).catch((err) => { throw explain(err); });
      me.check();
      return json(settingsView(s));
    }),

    admin("PATCH", "/api/admin/nodes/:id/settings", async (c, me) => {
      const n = nodeOf(c);
      const key = adminKey(n);
      const { settings, version } = c.body;
      if (!settings || typeof settings !== "object" || Array.isArray(settings) || !Number.isInteger(version)) throw new HttpError(400, "send the settings and their version");
      const old = settingsView(await n.link.json("/v1/admin/settings", { key }).catch((err) => { throw explain(err); }));
      me.check();
      let saved: ReturnType<typeof settingsView>;
      try {
        saved = settingsView(await n.link.json("/v1/admin/settings", { method: "PUT", key, headers: { "If-Match": `"${version}"` }, body: { settings } }));
      } catch (err) {
        if (err instanceof NodeError && err.o.status === 412) throw new HttpError(409, "These settings were changed somewhere else meanwhile. Look at them again before you save.");
        if (err instanceof NodeError && err.o.code === "invalid_settings" && err.o.details?.length) {
          return json({ error: { message: "The node doesn't accept these settings.", fields: Object.fromEntries(err.o.details.map((x) => [x.field, sentence(x.message)])) } }, 400);
        }
        throw explain(err);
      }
      const [from, to] = [old.pending ?? old.active, saved.pending ?? saved.active];
      const diff = Object.keys(to).filter((k) => JSON.stringify(to[k]) !== JSON.stringify(from[k])).map((k) => `${k} from ${JSON.stringify(from[k])} to ${JSON.stringify(to[k])}`);
      if (diff.length) store.note(me.user.id, named(n), `Engine settings: ${diff.join(", ")}`);
      return json(saved);
    }),

    admin("GET", "/api/admin/nodes/:id/logs", logs),
  ];
}

const sentence = (s: string) => `${s.replace(/^\p{Ll}/u, (c) => c.toUpperCase()).replace(/[.\s]+$/, "")}.`;
