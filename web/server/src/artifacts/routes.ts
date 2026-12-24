// The artifacts of the person who asks, for the pages and for programs with their key (docs/artifacts.md). A program can't delete
// any, and isn't told what the person's chats are called.

import { type Call, HttpError, json, type Me, ownChat, readText, type Route, signedIn, withKey } from "../http.ts";
import type { ChatRow } from "../db.ts";
import { ApiError, bad } from "../outside/errors.ts";
import { id as idOf, isObject, line, sessionName } from "../remote/check.ts";
import { deviceId } from "../remote/rows.ts";
import { RateLimit } from "../shares/limit.ts";
import type { ArtifactFeed } from "./feed.ts";
import { ARTIFACT_LIMITS, ArtifactError, type Artifacts, type ArtifactView, NewerVersion, type Source, type VersionView } from "./store.ts";

/** A text as JSON is a bit longer than itself, one of odd characters up to six times. */
const MAX_BODY = 3 * ARTIFACT_LIMITS.text;

export interface ArtifactDeps {
  artifacts: Artifacts;
  feed: ArtifactFeed;
  clock: () => number;
  /** As in remote/routes.ts. */
  follow(me: Me, close: () => void): () => void;
  /** A state of a chat's file: its text, and those it came from, the newest first; null: it isn't there. */
  file(chat: ChatRow, id: string): { path: string; title: string | null; content: string; states: string[] } | null;
}

const inWords = <T>(run: () => T): T => {
  try {
    return run();
  } catch (err) {
    if (err instanceof ArtifactError) throw new HttpError(err.status, err.message);
    throw err;
  }
};
const versionIn = (raw: unknown): number | undefined => (raw === null || raw === undefined || raw === "" ? undefined : Number.isInteger(Number(raw)) && Number(raw) > 0 ? Number(raw) : NaN);

export function artifactRoutes({ artifacts, feed, clock, follow, file }: ArtifactDeps): Route[] {
  const opens = new RateLimit(30, 1, clock);
  const own = (c: Call, me: Me): ArtifactView => {
    const a = artifacts.get(me.user.id, c.params.id!);
    if (!a) throw new HttpError(404, "This artifact isn't here any more.");
    return a;
  };
  return [
    signedIn("GET", "/api/artifacts", (_c, me) => json({ artifacts: artifacts.list(me.user.id) })),
    signedIn("GET", "/api/artifacts/stream", (c, me) => {
      const wait = opens.take(me.user.id);
      if (wait > 0) throw new HttpError(429, "Too many requests. Try again in a moment.", undefined, { "Retry-After": String(wait) });
      let close = () => {};
      const over = follow(me, () => close());
      const out = feed.follow(me.user.id, artifacts.list(me.user.id), over);
      close = () => out.close();
      c.server.timeout(c.req, 0);
      return out.response();
    }),
    signedIn("GET", "/api/artifacts/:id", (c, me) => json({ artifact: own(c, me), versions: artifacts.versions(me.user.id, c.params.id!) })),
    /** Always as JSON: what a model wrote is never served as a page from here. */
    signedIn("GET", "/api/artifacts/:id/text", (c, me) => json(inWords(() => artifacts.text(me.user.id, own(c, me).id, versionIn(c.url.searchParams.get("v")))))),
    signedIn("PATCH", "/api/artifacts/:id", (c, me) => json({ artifact: inWords(() => artifacts.rename(me.user.id, own(c, me).id, { title: c.body.title, name: c.body.name })) })),
    signedIn("POST", "/api/artifacts/:id/restore", (c, me) => json({ artifact: inWords(() => artifacts.restore(me.user.id, own(c, me).id, versionIn(c.body.version) ?? NaN)) })),
    signedIn("DELETE", "/api/artifacts/:id", (c, me) => {
      artifacts.remove(me.user.id, [own(c, me).id]);
      return json({ ok: true });
    }),
    // How many began in a chat, for the question when it's deleted.
    ownChat("GET", "/api/chats/:chat/artifacts", (_c, chat, me) => json({ begun: artifacts.begunIn(me.user.id, chat.id).length })),
    // "Save to artifacts" on a chat's file. The same file again is the next version of the same artifact; when that has a newer
    // version from elsewhere, the person is asked (`over`: that version, `anew`: as one of its own).
    ownChat("POST", "/api/chats/:chat/artifacts", (c, chat, me) => {
      if (chat.incognito) throw new HttpError(409, "An incognito chat leaves nothing behind, so its files can't be saved to your artifacts. Download the file instead.");
      const f = file(chat, String(c.body.file ?? ""));
      if (!f) throw new HttpError(404, "That version of the file isn't here any more.");
      const change = { content: f.content, name: f.path, source: { kind: "hand" as const, chat: chat.id }, file: f.states[0]! };
      const link = c.body.anew === true ? null : artifacts.linkOf(f.states);
      return inWords(() => {
        if (!link) {
          const artifact = artifacts.create(me.user.id, { ...change, title: f.title ?? undefined });
          return json({ artifact, created: true }, 201);
        }
        try {
          return json(artifacts.update(me.user.id, link.artifact, versionIn(c.body.over) ?? link.n, change));
        } catch (err) {
          if (err instanceof NewerVersion) return json({ newer: err.artifact }, 200);
          throw err;
        }
      });
    }),
  ];
}

// ---- programs with a key ----

const outsideVersion = (v: VersionView) => ({
  version: v.n, name: v.name, created_at: Math.floor(v.at / 1000), note: v.note, size: v.size, lines: v.lines,
  source: v.source.kind === "session" ? { kind: "session", computer: v.source.session!.computer, name: v.source.session!.name, folder: v.source.session!.folder }
    : v.source.kind === "key" ? { kind: "key", name: v.source.key ?? null }
    : { kind: v.source.kind, ...(v.source.restored ? { restored: v.source.restored } : {}) },
});
const outsideArtifact = (a: ArtifactView) => {
  const { version, name: _name, created_at, ...latest } = outsideVersion(a.latest);
  return { object: "artifact", id: a.id, title: a.title, name: a.name, version, created_at: Math.floor(a.createdAt / 1000), updated_at: created_at, ...latest };
};

/** `refused`: why a key doesn't work any more, or null. */
export function artifactKeyRoutes({ artifacts, clock, refused }: Pick<ArtifactDeps, "artifacts" | "clock"> & { refused(keyId: string): string | null }): Route[] {
  const asks = new RateLimit(60, 2, clock);
  const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  const run = (key: { user_id: string }, f: () => Response): Response => {
    try {
      return f();
    } catch (err) {
      if (err instanceof NewerVersion) {
        const e = new ApiError(409, "newer_version", `${err.message} Get the newest version, make the change there, and send it with base_version ${err.artifact.version}.`, "base_version");
        return answer({ ...e.body, artifact: outsideArtifact(err.artifact) }, 409);
      }
      if (err instanceof ArtifactError) throw new ApiError(err.status, err.status === 404 ? "not_found" : err.status === 413 ? "too_large" : "invalid_value", err.message);
      throw err;
    }
  };
  const mayAsk = (key: { user_id: string }) => {
    const wait = asks.take(key.user_id);
    if (wait > 0) throw new ApiError(429, "too_many_requests", "Too many requests. Try again in a moment.", null, wait);
  };
  const own = (key: { user_id: string }, id: string): ArtifactView => {
    const a = artifacts.get(key.user_id, id);
    if (!a) throw new ApiError(404, "not_found", "There is no artifact with this id.");
    return a;
  };
  async function sent(c: Call, key: { id: string; user_id: string }) {
    const text = await readText(c.req, MAX_BODY);
    const why = refused(key.id); // the body can take a while
    if (why !== null) throw new ApiError(401, "invalid_api_key", why);
    if (text === null) throw new ApiError(413, "too_large", "This is too large for an artifact: its text can have 2 MB.");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ApiError(400, "invalid_json", "The body isn't valid JSON.");
    }
    if (!isObject(body)) throw new ApiError(400, "invalid_json", "The body has to be a JSON object.");
    if (typeof body.content !== "string") throw bad("content", "content is needed: the whole text.");
    let source: Source = { kind: "key", key: key.id };
    if (body.session !== undefined && body.session !== null) {
      const s = body.session;
      const [device, session] = isObject(s) && isObject(s.device) ? [idOf(s.device.id), idOf(s.id)] : [];
      if (!isObject(s) || !isObject(s.device) || device === undefined || session === undefined) throw bad("session", "session needs an id, and a device with an id.");
      source = { kind: "session", key: key.id, session: { device: deviceId(key.user_id, device), computer: line(s.device.name, 80) || "Computer", session, name: sessionName(s.name) ?? "", folder: line(s.folder, 500) ?? "" } };
    }
    return { body, change: { content: body.content, title: body.title ?? undefined, name: body.name ?? undefined, note: body.note, source } };
  }

  return [
    withKey("GET", "/v1/artifacts", (c, key) => {
      mayAsk(key);
      return answer({ object: "list", data: artifacts.list(key.user_id, (c.url.searchParams.get("q") ?? "").slice(0, 200)).map(outsideArtifact) });
    }),
    withKey("GET", "/v1/artifacts/:id", (c, key) => {
      mayAsk(key);
      const a = own(key, c.params.id!);
      const n = versionIn(c.url.searchParams.get("version"));
      return run(key, () => {
        const { n: of, content } = artifacts.text(key.user_id, a.id, n);
        return answer({ ...outsideArtifact(a), content, content_version: of, versions: artifacts.versions(key.user_id, a.id).map(outsideVersion) });
      });
    }),
    withKey("POST", "/v1/artifacts", async (c, key) => {
      mayAsk(key);
      const { change } = await sent(c, key);
      return run(key, () => answer(outsideArtifact(artifacts.create(key.user_id, change)), 201));
    }),
    withKey("POST", "/v1/artifacts/:id", async (c, key) => {
      mayAsk(key);
      own(key, c.params.id!);
      const { body, change } = await sent(c, key);
      if (!Number.isInteger(body.base_version)) throw bad("base_version", "base_version is needed: the number of the version that this was made from.");
      return run(key, () => {
        const { artifact, same } = artifacts.update(key.user_id, c.params.id!, body.base_version as number, change);
        return answer({ ...outsideArtifact(artifact), ...(same ? { unchanged: true } : {}) });
      });
    }),
  ];
}
