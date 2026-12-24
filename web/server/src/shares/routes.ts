// The sharing part of the API (INF-6, INF-24). The owner's routes look only at what is theirs. The two for visitors answer every
// link that doesn't open for them in the same way, whether it exists or not. What they send is JSON or a download, never
// a page: the text was written by a model for someone else, and must not run on this address.

import { clientAddress, type SessionCookie } from "../accounts/routes.ts";
import { type Accounts, checkEmail, emailKey, Refused } from "../accounts/store.ts";
import type { Config } from "../config.ts";
import type { Artifacts } from "../artifacts/store.ts";
import type { ChatRow, Store } from "../db.ts";
import { Files } from "../files/state.ts";
import { anyone, type Call, HttpError, json, type Me, ownChat, type Route, signedIn } from "../http.ts";
import type { Settings } from "../settings.ts";
import { Tree } from "../tree.ts";
import { RateLimit } from "./limit.ts";
import { type Access, type ArtifactShare, type FileShare, LIMITS, type ShareRow, type Shares } from "./store.ts";

const PAGE = "/s/";
const API = "/api/shared/";
/** The page of a link, or what it loads. */
export const isShared = (path: string) => path.startsWith(PAGE) || path.startsWith(API);
/** For the log: whoever has the token can open the file. */
export const withoutToken = (path: string) => (isShared(path) ? path.replace(/^(\/s|\/api\/shared)\/[^/]*/, "$1/…") : path);
/** Nobody keeps a copy: no cache, no search engine. */
export function unlisted(res: Response): Response {
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  return res;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A download, whatever is in it. */
function download(name: string, text: string): Response {
  const plain = name.replace(/[^\w.-]/g, "_");
  const full = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return new Response(text, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${plain}"; filename*=UTF-8''${full}`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}

export interface ShareDeps {
  config: Config;
  store: Store;
  shares: Shares;
  artifacts: Artifacts;
  accounts: Accounts;
  cookie: SessionCookie;
  settings: Settings;
  /** ms, never set back. */
  clock: () => number;
}

export function shareRoutes({ config, store, shares, artifacts, accounts, cookie, settings, clock }: ShareDeps): Route[] {
  const publicLinks = () => settings.get("publicLinks") === 1;

  const both = (s: ShareRow) => ({ id: s.id, token: s.token, access: s.access, people: shares.people(s.id), createdAt: s.created_at });
  const fileView = (s: FileShare) => ({ ...both(s), chatId: s.chat_id, path: s.path, title: s.title, file: s.file_id });
  /** `version`: the one that the link stays on, with the title it has there. */
  const artifactView = (s: ArtifactShare) => {
    const a = artifacts.get(s.user_id, s.artifact_id)!;
    return { ...both(s), artifact: { id: a.id, title: a.title, name: a.name, version: a.version }, version: s.version, title: s.title ?? a.title };
  };
  const view = (s: ShareRow) => (s.artifact_id === null ? fileView(s) : artifactView(s));
  const answer = (s: ShareRow, status = 200) => json({ share: view(shares.get(s.id, s.user_id)!) }, status);

  /** One's own share from the path, else 404. */
  function own(c: Call, me: Me): ShareRow {
    const s = shares.get(c.params.id!, me.user.id);
    if (!s) throw new HttpError(404, "This isn't shared any more.");
    return s;
  }

  /** The id of one's own artifact from the path, else 404. */
  function ownArtifact(c: Call, me: Me): string {
    const a = artifacts.row(me.user.id, c.params.id!);
    if (!a) throw new HttpError(404, "This artifact isn't here any more.");
    return a.id;
  }

  function accessOf(raw: unknown): Access {
    if (raw !== "people" && raw !== "anyone") throw new HttpError(400, "unknown access");
    if (raw === "anyone" && !publicLinks()) throw new HttpError(403, "The admin has turned off links for anyone.");
    return raw;
  }

  /** The chat's files as it shows them now. */
  function filesNow(chat: ChatRow): Files {
    const tree = new Tree(store.messagesOf(chat.id));
    return new Files(store.fileRows(chat.id), tree.pathTo(tree.resolveLeaf(chat.current_leaf_id)).map((m) => m.id));
  }

  /** A state of a file (any version, on any branch of the chat), with the title it had then. */
  function fileOf(chat: ChatRow, id: unknown): { id: string; path: string; title: string | null } {
    const rows = store.fileRows(chat.id);
    const row = rows.find((r) => r.id === id);
    if (!row || !store.fileText(chat.id, row.id)) throw new HttpError(404, "that version of the file isn't here any more");
    const now = filesNow(chat).holderOf(row.id);
    if (now?.deleted) throw new HttpError(409, "This file was deleted. Bring it back to share it.");
    const path = new Tree(store.messagesOf(chat.id)).pathTo(row.message_id).map((m) => m.id);
    return { id: row.id, path: now?.path ?? row.path, title: new Files(rows.filter((r) => r.seq <= row.seq), path).all.get(row.path)?.title ?? null };
  }

  const visits = new RateLimit(120, 2, clock);
  /** The file for whoever asks; every "no" is the same. */
  function visit(c: Call, show: (f: { name: string; title: string | null; content: string }) => Response): Response {
    const wait = visits.take(clientAddress(c.req, c.server.requestIP(c.req)?.address, config.clientAddressHeader));
    if (wait > 0) throw new HttpError(429, "Too many requests. Try again in a moment.", undefined, { "Retry-After": String(wait) });
    const user = accounts.session(cookie.read(c.req))?.user ?? null;
    // With a temporary password nothing works yet, this neither.
    const visitor = user && !user.must_change_password ? user : null;
    const f = shares.open(c.params.token!, visitor, publicLinks());
    // `signedIn` is about the visitor only: whether signing in could help.
    if (!f) return json({ error: { message: "This isn't available" }, signedIn: visitor !== null }, 404);
    return show({ name: nameOf(f.path), title: f.title, content: f.content });
  }

  return [
    // ---- whoever has the link ----
    anyone("GET", `${API}:token`, (c) => visit(c, (f) => json(f))),
    anyone("GET", `${API}:token/download`, (c) => visit(c, (f) => download(f.name, f.content))),

    // ---- the owner ----
    signedIn("GET", "/api/shares", (_c, me) => json({ shares: shares.of(me.user.id).map((s) => (s.artifact_id === null ? { ...fileView(s), chat: store.getChat(s.chat_id, me.user.id)?.title ?? null } : artifactView(s))), publicLinks: publicLinks() })),

    /** With the state each file has now, to see whether it has changed since. */
    ownChat("GET", "/api/chats/:chat/shares", (_c, chat) => {
      const list = shares.ofChat(chat.id);
      const now = list.length ? filesNow(chat) : null;
      return json({ shares: list.map((s) => ({ ...fileView(s), now: now?.get(s.path)?.id ?? null })), publicLinks: publicLinks() });
    }),

    ownChat("POST", "/api/chats/:chat/shares", ({ body }, chat, me) => {
      if (chat.incognito) throw new HttpError(409, "Files of an incognito chat can't be shared.");
      const access = accessOf(body.access);
      const f = fileOf(chat, body.file);
      if (shares.of(me.user.id).length >= LIMITS.shares) throw new HttpError(409, `You share ${LIMITS.shares} files already. Turn one off first.`);
      const s = shares.add({ user_id: me.user.id, chat_id: chat.id, path: f.path, title: f.title, file_id: f.id, access });
      if (!s) throw new HttpError(409, "This file is shared already.");
      return answer(s, 201);
    }),

    signedIn("GET", "/api/artifacts/:id/share", (c, me) => {
      const s = shares.ofArtifact(ownArtifact(c, me));
      return json({ share: s && artifactView(s), publicLinks: publicLinks() });
    }),

    signedIn("POST", "/api/artifacts/:id/share", (c, me) => {
      const id = ownArtifact(c, me);
      const access = accessOf(c.body.access);
      if (shares.of(me.user.id).length >= LIMITS.shares) throw new HttpError(409, `You have ${LIMITS.shares} shared links already. Turn one off first.`);
      const s = shares.addArtifact(me.user.id, id, access);
      if (!s) throw new HttpError(409, "This artifact is shared already.");
      return answer(s, 201);
    }),

    signedIn("PATCH", "/api/shares/:id", (c, me) => {
      const s = own(c, me);
      const { access, file, version } = c.body;
      const to = access === undefined ? null : accessOf(access);
      if (s.artifact_id !== null) {
        if (file !== undefined || (to === null && version === undefined)) throw new HttpError(400, "nothing to change");
        if (version !== undefined && version !== null && !(Number.isInteger(version) && (version as number) > 0)) throw new HttpError(400, "unknown version");
        if (version !== undefined && !shares.stayOn(s, version as number | null)) throw new HttpError(404, "That version isn't here any more.");
        if (to) shares.setAccess(s.id, to);
        return answer(s);
      }
      if (version !== undefined || (to === null && file === undefined)) throw new HttpError(400, "nothing to change");
      const f = file === undefined ? null : fileOf(store.getChat(s.chat_id, me.user.id)!, file);
      if (f && f.path !== s.path) throw new HttpError(400, "another file");
      if (to) shares.setAccess(s.id, to);
      if (f) shares.setFile(s.id, f.id, f.title);
      return answer(s);
    }),

    signedIn("DELETE", "/api/shares/:id", (c, me) => {
      shares.end(own(c, me).id);
      return json({ ok: true });
    }),

    // Whether the address has an account isn't said: nobody can find out here who else uses the app.
    signedIn("POST", "/api/shares/:id/people", (c, me) => {
      const s = own(c, me);
      let email: string;
      try {
        email = checkEmail(c.body.email);
      } catch (err) {
        if (err instanceof Refused) throw new HttpError(400, err.message, err.field);
        throw err;
      }
      if (emailKey(email) === me.user.email_key) throw new HttpError(400, "That's you. You can always open it.", "email");
      if (shares.people(s.id).length >= LIMITS.people) throw new HttpError(409, `At most ${LIMITS.people} people.`, "email");
      if (!shares.addPerson(s.id, email, emailKey(email))) throw new HttpError(409, "Already on the list.", "email");
      return answer(s);
    }),

    signedIn("DELETE", "/api/shares/:id/people/:person", (c, me) => {
      const s = own(c, me);
      shares.removePerson(s.id, c.params.person!);
      return answer(s);
    }),
  ];
}
