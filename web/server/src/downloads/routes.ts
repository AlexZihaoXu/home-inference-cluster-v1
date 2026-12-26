// The page behind a download link (/d/…) asks these two (INF-37): what the file is, and the file, as a download and never as a
// page. Every "no" is the same, whether the link has ended, is someone else's or never was one.

import type { Store } from "../db.ts";
import { asDownload, type Call, HttpError, json, type Me, type Route, signedIn } from "../http.ts";
import type { Downloads } from "./store.ts";

export interface DownloadDeps {
  store: Store;
  downloads: Downloads;
  /** What is stored under this name on the disk. */
  file: (name: string) => Blob;
}

export function downloadRoutes({ store, downloads, file }: DownloadDeps): Route[] {
  function open(c: Call, me: Me): { name: string; until: number; body: Blob } {
    const d = downloads.open(c.params.token!, me.user.id);
    const a = d?.upload_id ? store.getAttachment(d.upload_id, me.user.id) : null;
    const text = d?.file_id ? store.fileText(d.chat_id, d.file_id) : null;
    if (!d || !(a || text)) throw new HttpError(404, "This link has ended, or isn't yours.");
    return { name: d.path.slice(d.path.lastIndexOf("/") + 1), until: d.expires_at, body: a ? file(a.file) : new Blob([text!.content]) };
  }
  return [
    signedIn("GET", "/api/downloads/:token", (c, me) => {
      const f = open(c, me);
      return json({ name: f.name, size: f.body.size, until: f.until });
    }),
    signedIn("GET", "/api/downloads/:token/file", (c, me) => {
      const f = open(c, me);
      return asDownload(f.name, f.body);
    }),
  ];
}
