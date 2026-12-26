// The links that the model makes to download one file of a chat (server: web/server/src/downloads/): they work for 24 hours, and
// only for the person whose chat it is.

export const DOWNLOAD_PATH = "/d/";

/** The token of such a link of this site, whole or only its path; null: it's something else. */
export function downloadIn(url: string, origin = window.location.origin): string | null {
  try {
    const u = new URL(url, origin);
    return u.origin === origin ? (/^\/d\/([A-Za-z0-9]{22})\/?$/.exec(u.pathname)?.[1] ?? null) : null;
  } catch {
    return null;
  }
}

export type Found =
  | { kind: "file"; name: string; size: number; until: number }
  /** Ended, wrong, or someone else's: the server doesn't say which. */
  | { kind: "gone" }
  | { kind: "signed-out" }
  | { kind: "failed"; message: string };

/** What is behind a link. Never throws. */
export async function findDownload(token: string): Promise<Found> {
  try {
    const res = await fetch(`/api/downloads/${token}`, { cache: "no-store" });
    if (res.status === 404) return { kind: "gone" };
    if (res.status === 401) return { kind: "signed-out" };
    if (!res.ok) return { kind: "failed", message: res.status === 429 ? "Too many requests. Try again in a moment." : "Something went wrong. Try again in a moment." };
    return { kind: "file", ...((await res.json()) as { name: string; size: number; until: number }) };
  } catch {
    return { kind: "failed", message: "Can't reach the server." };
  }
}

export function saveDownload(token: string) {
  const a = document.createElement("a");
  a.href = `/api/downloads/${token}/file`;
  a.download = "";
  a.click();
}

/** From a link in an answer. When it doesn't work, its page says why. */
export async function startDownload(token: string) {
  if ((await findDownload(token)).kind === "file") saveDownload(token);
  else window.open(`${DOWNLOAD_PATH}${token}`, "_blank", "noopener");
}
