// The API's routes: who may use each one, and what they share. Every route is made by one of the functions below, so none
// comes without a rule; the check itself is in app.ts, before the route's code runs.

import type { Server } from "bun";
import type { UserRow } from "./accounts/store.ts";
import type { ChatRow } from "./db.ts";
import type { KeyRow } from "./keys/store.ts";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

export class HttpError extends Error {
  /** `field`: the form field it's about. `headers`: more for the answer. */
  constructor(readonly status: number, message: string, readonly field?: string, readonly headers: Record<string, string> = {}) {
    super(message);
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}

/** To be saved, whatever is in it: never a page of ours. */
export function asDownload(name: string, body: string | Blob): Response {
  const plain = name.replace(/[^\w.-]/g, "_");
  const full = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return new Response(body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${plain}"; filename*=UTF-8''${full}`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}

export function fail(status: number, message: string, field?: string, headers?: Record<string, string>): Response {
  return json({ error: { message, field } }, status, headers);
}

/** The body as text; null when it is longer than that, which is found out without keeping more of it. */
export async function readText(req: Request, maxBytes: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? "0") > maxBytes) return null;
  if (!req.body) return "";
  const pieces: Uint8Array[] = [];
  let size = 0;
  for await (const p of req.body as unknown as AsyncIterable<Uint8Array>) {
    size += p.length;
    if (size > maxBytes) return null;
    pieces.push(p);
  }
  return Buffer.concat(pieces, size).toString("utf8");
}

export async function readJson(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const ct = req.headers.get("content-type") ?? "";
  if (!ct.startsWith("application/json")) throw new HttpError(415, "send JSON");
  let v: unknown;
  try {
    const text = await readText(req, maxBytes);
    if (text === null) throw new HttpError(413, "too long");
    v = JSON.parse(text);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, "invalid JSON");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, "expected a JSON object");
  return v as Record<string, unknown>;
}

export interface Call {
  req: Request;
  server: Server<unknown>;
  url: URL;
  /** The parts of the path that a route names (":id"). */
  params: Record<string, string>;
  /** POST, PUT and PATCH: the JSON sent ({} for a `raw` route). */
  body: Record<string, unknown>;
}

/** Who is asking. */
export interface Me {
  user: UserRow;
  session: string;
  /** Throws when the session has ended since: call it after waiting for something, before changing anything. */
  check(): void;
}

type Answer = Response | Promise<Response>;
export type Rule = "anyone" | "signed-in" | "own-chat" | "admin" | "api-key";
export interface Route {
  method: string;
  path: string;
  rule: Rule;
  /** It reads the request's body itself. */
  raw?: boolean;
  /** Works also while someone still has to choose their own password. */
  temporaryPassword?: boolean;
  run(c: Call, me: Me | null, chat: ChatRow | null, key?: KeyRow): Answer;
}

/** Also without signing in. */
export const anyone = (method: string, path: string, run: (c: Call) => Answer): Route => ({ method, path, rule: "anyone", run });
/** The code must look only at what belongs to `me.user`. */
export const signedIn = (method: string, path: string, run: (c: Call, me: Me) => Answer, raw = false): Route => ({ method, path, rule: "signed-in", raw, run: (c, me) => run(c, me!) });
/** The path has ":chat": a chat of this person, else 404. */
export const ownChat = (method: string, path: string, run: (c: Call, chat: ChatRow, me: Me) => Answer): Route => ({ method, path, rule: "own-chat", run: (c, me, chat) => run(c, chat!, me!) });
export const admin = (method: string, path: string, run: (c: Call, me: Me) => Answer): Route => ({ method, path, rule: "admin", run: (c, me) => run(c, me!) });

/** For programs, with someone's API key in place of a session: only under /v1, which outside/api.ts checks and answers. No other
 * rule looks at API keys, and this one doesn't look at sessions. */
export const withKey = (method: string, path: `/v1/${string}`, run: (c: Call, key: KeyRow) => Answer): Route => ({ method, path, rule: "api-key", raw: true, run: (c, _me, _chat, key) => run(c, key!) });

/** Also for someone who still has to choose their own password. */
export const withTemporaryPassword = (r: Route): Route => ({ ...r, temporaryPassword: true });

/** The route for a request, or the status to refuse it with. Ids are letters and digits, up to 32; those of models (":model")
 * are as a node or another service names them, still encoded. */
export function matchRoute(routes: readonly Route[], method: string, path: string): { route: Route; params: Record<string, string> } | 404 | 405 {
  const parts = path.split("/");
  let known = false;
  for (const route of routes) {
    const want = route.path.split("/");
    if (want.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const fits = want.every((w, i) => {
      if (!w.startsWith(":")) return w === parts[i];
      params[w.slice(1)] = parts[i]!;
      return w === ":model" ? /^.{1,200}$/.test(parts[i]!) : /^[A-Za-z0-9]{1,32}$/.test(parts[i]!);
    });
    if (!fits) continue;
    if (route.method === method) return { route, params };
    known = true;
  }
  return known ? 405 : 404;
}
