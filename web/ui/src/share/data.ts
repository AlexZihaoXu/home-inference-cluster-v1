// Shared files (server: web/server/src/shares/): what the owner sees and changes, and the link.

import { call } from "@/lib/api";

/** Who may open it, besides the owner. */
export type Access = "people" | "anyone";
export interface Share {
  id: string;
  token: string;
  chatId: string;
  path: string;
  title: string | null;
  /** The version it shows (FileInfo.id). */
  file: string;
  access: Access;
  /** Whom the owner chose. Kept also while anyone may open it. */
  people: Array<{ id: string; email: string }>;
  createdAt: number;
}
/** `now`: the version the chat has now; null when the file isn't in the part of the chat that is shown. */
export type ChatShare = Share & { now: string | null };
/** `chat`: the chat's title. */
export type ListedShare = Share & { chat: string | null };

export const shares = {
  all: () => call<{ shares: ListedShare[]; publicLinks: boolean }>("GET", "/api/shares"),
  ofChat: (chatId: string) => call<{ shares: ChatShare[]; publicLinks: boolean }>("GET", `/api/chats/${chatId}/shares`),
  start: (chatId: string, file: string, access: Access) => call<{ share: Share }>("POST", `/api/chats/${chatId}/shares`, { file, access }),
  change: (id: string, c: { access?: Access; file?: string }) => call<{ share: Share }>("PATCH", `/api/shares/${id}`, c),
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
