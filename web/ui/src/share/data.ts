// Shared files and artifacts (server: web/server/src/shares/): what the owner sees and changes, and the link.

import { call } from "@/lib/api";

/** Who may open it, besides the owner. */
export type Access = "people" | "anyone";
interface AnyShare {
  id: string;
  token: string;
  title: string | null;
  access: Access;
  /** Whom the owner chose. Kept also while anyone may open it. */
  people: Array<{ id: string; email: string }>;
  createdAt: number;
  /** The link turns itself off then. Null: it stays until someone does. */
  until: number | null;
}
export interface FileShare extends AnyShare {
  artifact?: undefined;
  chatId: string;
  path: string;
  /** The version it shows (FileInfo.id). */
  file: string;
}
export interface ArtifactShare extends AnyShare {
  /** As it is now. */
  artifact: { id: string; title: string; name: string; version: number };
  /** The link stays on this one, with the title it had (`title`). Null: it shows the newest. */
  version: number | null;
}
export type Share = FileShare | ArtifactShare;
/** `now`: the version the chat has now; null when the file isn't in the part of the chat that is shown. */
export type ChatShare = FileShare & { now: string | null };
/** `chat`: the chat's title. */
export type ListedShare = (FileShare & { chat: string | null }) | ArtifactShare;
/** What the window is about: `file` is the version that would be shared, null if there's none; `old`: an older one. */
export type Subject =
  | { kind: "file"; chatId: string; file: string | null; old?: boolean }
  | { kind: "artifact"; id: string; title: string; /** The newest. */ version: number };

export const shares = {
  all: () => call<{ shares: ListedShare[]; publicLinks: boolean }>("GET", "/api/shares"),
  ofChat: (chatId: string) => call<{ shares: ChatShare[]; publicLinks: boolean }>("GET", `/api/chats/${chatId}/shares`),
  start: (chatId: string, file: string, access: Access) => call<{ share: Share }>("POST", `/api/chats/${chatId}/shares`, { file, access }),
  ofArtifact: (id: string) => call<{ share: ArtifactShare | null; publicLinks: boolean }>("GET", `/api/artifacts/${id}/share`),
  startArtifact: (id: string, access: Access) => call<{ share: Share }>("POST", `/api/artifacts/${id}/share`, { access }),
  change: (id: string, c: { access?: Access; file?: string; version?: number | null; /** From now; null: no end. Goes alone. */ hours?: 24 | null }) => call<{ share: Share }>("PATCH", `/api/shares/${id}`, c),
  /** The link is gone for good. */
  end: (id: string) => call<{ ok: true }>("DELETE", `/api/shares/${id}`),
  addPerson: (id: string, email: string) => call<{ share: Share }>("POST", `/api/shares/${id}/people`, { email }),
  removePerson: (id: string, person: string) => call<{ share: Share }>("DELETE", `/api/shares/${id}/people/${person}`),
};

export const linkOf = (s: Pick<Share, "token">, origin = window.location.origin) => `${origin}/s/${s.token}`;
export const SHARED_PATH = "/s/";
/** The token in the address of a shared file. One that can't be right is still asked about, so that the page is the same. */
export const tokenIn = (path: string) => /^\/s\/([A-Za-z0-9]{1,32})\/?$/.exec(path)?.[1] ?? "none";

/** Who can open it, in a few words. `open`: links for anyone are allowed here. */
export function reach(s: Pick<Share, "access" | "people">, open: boolean): string {
  if (s.access === "anyone") return open ? "Anyone with the link" : "Only you for now";
  return s.people.length === 0 ? "Only you so far" : s.people.length === 1 ? "1 person" : `${s.people.length} people`;
}

/** What there is to say when the link doesn't show what is there now; null: it does. */
export function behind(s: Share | null, of: Subject): string | null {
  if (!s) return null;
  if (of.kind === "file") return of.file === null || s.artifact || s.file === of.file ? null : of.old ? "The link shows another version, not the one you have open." : "The file has changed since then.";
  if (!s.artifact || s.version === null) return null;
  return s.version !== of.version ? `There is a newer version, ${of.version}.` : s.title !== of.title ? "It has another title by now." : null;
}

export interface SharedFile { name: string; title: string | null; content: string }
export type Opened =
  | { kind: "file"; file: SharedFile }
  /** Off, wrong, or not for this visitor: the server doesn't say which. */
  | { kind: "closed"; signedIn: boolean }
  | { kind: "failed"; message: string };

/** What is behind a link, for whoever opens it. Never throws. */
export async function openShared(token: string): Promise<Opened> {
  try {
    const res = await fetch(`/api/shared/${token}`, { cache: "no-store" });
    if (res.status === 404) return { kind: "closed", signedIn: ((await res.json()) as { signedIn?: boolean }).signedIn === true };
    if (!res.ok) return { kind: "failed", message: res.status === 429 ? "Too many requests. Try again in a moment." : "Something went wrong. Try again in a moment." };
    return { kind: "file", file: (await res.json()) as SharedFile };
  } catch {
    return { kind: "failed", message: "Can't reach the server." };
  }
}
/** The same file as a download: asked for again, because the link may be off by now. Null: it can't be had. */
export async function downloadShared(token: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/shared/${token}/download`, { cache: "no-store" });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}
