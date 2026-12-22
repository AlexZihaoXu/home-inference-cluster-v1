// What is found at an address with some keys, before a node is saved. Nothing is stored here.

import { HttpError } from "../http.ts";
import { type FetchFn, NodeError, NodeLink, oneLine } from "./link.ts";
import type { EngineState } from "./node.ts";
import type { KeyKind, Keys } from "./secrets.ts";

export interface Found {
  /** What the node calls itself. */
  name: string;
  version: string | null;
  engine: { name: string | null; version: string | null; state: EngineState | string } | null;
  models: Array<{ id: string; maxContext: number; slots: number | null; images: boolean; tools: boolean }>;
  /** What each key that was given may do. */
  keys: Partial<Record<KeyKind, true>>;
  /** The node offers web access, and a key that was given may use it. */
  web: { offered: boolean; allowed: boolean };
  /** Tells a node from every other one: its name and when it started. */
  self: string | null;
}

const LABEL: Record<KeyKind, string> = { inference: "inference key", admin: "admin key", web: "web key" };

export function checkKey(raw: unknown, kind: KeyKind): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!key) return undefined;
  if (!/^[\x21-\x7e]{16,512}$/.test(key)) throw new HttpError(400, "This doesn't look like a key. Copy all of it, without spaces.", kind);
  return key;
}

/** Throws an HttpError with the field that is wrong. */
export async function inspect(address: string, keys: Keys, opt: { fetch?: FetchFn; timeoutMs?: number } = {}): Promise<Found> {
  const link = new NodeLink(address, opt.fetch);
  const { timeoutMs } = opt;
  const main = (["inference", "web", "admin"] as const).find((k) => keys[k]);
  if (!main) throw new HttpError(400, "Enter the inference key.", "inference");
  /** Whose fault it is: the address, or the key that was tried. */
  const wrong = (err: unknown, kind: KeyKind): HttpError => {
    if (!(err instanceof NodeError)) throw err;
    if (err.problem === "key") return new HttpError(400, `The node doesn't know this ${LABEL[kind]}.`, kind);
    if (err.problem === "rights") return new HttpError(400, kind === "admin" ? "The node knows this key, but it isn't an admin key." : `This ${LABEL[kind]} isn't allowed to do that.`, kind);
    return new HttpError(400, err.message, "address");
  };
  const ask = (path: string, kind: KeyKind) => link.json(path, { key: keys[kind], timeoutMs }).catch((err) => {
    throw wrong(err, kind);
  });

  const info = await ask("/v1/node/info", main);
  if (info.object !== "node.info") throw new HttpError(400, "Something answers at this address, but it isn't a node.", "address");
  const found: Found = {
    name: typeof info.name === "string" ? oneLine(info.name, 60) : "",
    version: typeof info.version === "string" ? info.version.slice(0, 60) : null,
    engine: info.adapter === "none" || !info.engine ? null : { name: String(info.engine.name ?? "").slice(0, 60) || null, version: String(info.engine.version ?? "").slice(0, 60) || null, state: String(info.engine.state ?? "").slice(0, 20) },
    models: [], keys: { [main]: true }, web: { offered: info.capabilities?.web_fetch === true, allowed: false },
    self: typeof info.name === "string" && typeof info.started_at === "string" ? `${info.name} ${info.started_at}` : null,
  };
  const list = await ask("/v1/models", main);
  found.models = (Array.isArray(list.data) ? list.data : []).filter((m: any) => typeof m?.id === "string" && typeof m.max_context === "number").slice(0, 100).map((m: any) => ({
    id: m.id.slice(0, 200), maxContext: m.max_context, slots: typeof m.slots === "number" ? m.slots : null, images: m.capabilities?.images === true, tools: m.capabilities?.tools === true,
  }));
  if (keys.admin) {
    await ask("/v1/admin/engine", "admin");
    found.keys.admin = true;
  }
  if (keys.web) {
    if (main !== "web") await ask("/v1/node/info", "web");
    found.keys.web = true;
  }
  const webKind = keys.web ? "web" : "inference";
  if (found.web.offered && keys[webKind]) {
    // Asks for no page at all: a key that may use web access is told so (400), one that may not gets 403.
    const err = await link.json("/v1/web/fetch", { method: "POST", key: keys[webKind], body: { url: "" }, timeoutMs }).then(() => null, (e: NodeError) => e);
    found.web.allowed = err === null || (err.problem === "refused" && err.o.status !== 404);
    if (keys.web && !found.web.allowed) throw new HttpError(400, "The node knows this key, but it isn't allowed web access.", "web");
  }
  return found;
}
