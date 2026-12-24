// Requests to one node, other than replies: short, limited in time and size, and never led elsewhere by a redirect. What
// goes wrong is said in plain words; what an unknown server sends never gets further than here.

import { errorText } from "../runs.ts";

export type Problem =
  | "unreachable" // nothing answers, or not in time
  | "key" // it doesn't know the key
  | "rights" // the key may not do this
  | "address" // it doesn't let this server in
  | "stranger" // something else answers there
  | "refused"; // it said no, for its own reasons

export class NodeError extends Error {
  constructor(
    readonly problem: Problem,
    message: string,
    readonly o: { status?: number; code?: string; details?: Array<{ field: string; message: string }> } = {},
  ) {
    super(message);
  }
}

type Json = Record<string, any>;
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;
export interface Ask {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  key?: string;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export const TIMEOUT_MS = 5000;
const MAX_BYTES = 4 * 1024 * 1024;

const codeOf = (err: unknown): string => {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return String(e?.code ?? e?.cause?.code ?? "");
};

function unreachable(err: unknown, timeoutMs: number): NodeError {
  const name = (err as Error)?.name;
  const why = `${codeOf(err)} ${errorText(err)}`;
  const text =
    name === "TimeoutError" || name === "AbortError" ? `No answer within ${Math.max(1, Math.round(timeoutMs / 1000))} seconds.`
    : /cert|ssl|tls/i.test(why) ? "A secure connection isn't possible. Check the certificate, or whether the address needs http instead of https."
    : /resolve|ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(why) ? "There is no such address."
    : "Nothing answers at this address.";
  return new NodeError("unreachable", text);
}

const STRANGER = "Something answers at this address, but it isn't a node.";

/** A node's words, fit for a log line and a page. */
export const oneLine = (s: string, max = 300) => s.replace(/\p{C}+/gu, " ").trim().slice(0, max);

/** The answer's text, unless there is too much of it. */
async function textOf(res: Response): Promise<string> {
  if (!res.body) return "";
  const parts: Uint8Array[] = [];
  let n = 0;
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    n += part.length;
    if (n > MAX_BYTES) throw new NodeError("stranger", STRANGER);
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** The node's own error, or what its answer means. */
async function refusal(res: Response, key = ""): Promise<NodeError> {
  const raw = await textOf(res);
  const text = key ? raw.replaceAll(key, "…") : raw; // a node that repeats the key doesn't get it shown
  let e: Json | null = null;
  try {
    e = (JSON.parse(text) as Json).error ?? null;
  } catch {
    // not a node's
  }
  if (!e || typeof e.code !== "string") return new NodeError("stranger", STRANGER, { status: res.status });
  const o = {
    status: res.status, code: e.code,
    details: Array.isArray(e.details) ? (e.details as Json[]).slice(0, 100).map((d) => ({ field: String(d?.field ?? "").slice(0, 100), message: oneLine(String(d?.message ?? "")) })) : undefined,
  };
  if (res.status === 401) return new NodeError("key", "The node doesn't know this key.", o);
  if (e.code === "source_not_allowed") return new NodeError("address", "The node doesn't let this server in: its address is missing from allowed_sources in the node's config.", o);
  if (res.status === 403) return new NodeError("rights", "This key isn't allowed to do that.", o);
  return new NodeError("refused", oneLine(String(e.message ?? e.code)), o);
}

export class NodeLink {
  constructor(readonly address: string, private readonly fetch: FetchFn = (u, i) => globalThis.fetch(u, i)) {}

  /** The answer, still open. `signal` instead of a time limit: for a stream. */
  async open(path: string, a: Ask & { signal?: AbortSignal }): Promise<Response> {
    const timeoutMs = a.timeoutMs ?? TIMEOUT_MS;
    let res: Response;
    try {
      res = await this.fetch(`${this.address}${path}`, {
        method: a.method ?? "GET",
        headers: { ...(a.key ? { Authorization: `Bearer ${a.key}` } : {}), ...(a.body === undefined ? {} : { "Content-Type": "application/json" }), ...a.headers },
        body: a.body === undefined ? undefined : JSON.stringify(a.body),
        redirect: "manual",
        signal: a.signal ?? AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw await refusal(res, a.key);
    } catch (err) {
      throw err instanceof NodeError ? err : unreachable(err, timeoutMs);
    }
    return res;
  }

  async json(path: string, a: Ask = {}): Promise<Json> {
    const res = await this.open(path, a);
    let text: string;
    try {
      text = await textOf(res);
    } catch (err) {
      throw err instanceof NodeError ? err : unreachable(err, a.timeoutMs ?? TIMEOUT_MS);
    }
    try {
      const v = JSON.parse(text);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {
      // not JSON
    }
    throw new NodeError("stranger", STRANGER);
  }
}
