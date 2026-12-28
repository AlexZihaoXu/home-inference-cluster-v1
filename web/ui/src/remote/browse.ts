// What a page sees at a path of the session's folder: pi sends changes to it (docs/remote-sessions.md). No React here, so it can be tested.

export interface Listed { name: string; dir?: boolean; size?: number }
export type Why = "missing" | "outside" | "secret" | "denied" | "large" | "other" | "failed";
export type Shown =
  | { kind: "folder"; list: Listed[]; more: boolean }
  /** `whole`: nothing is on its way. `cut`: the file goes on. */
  | { kind: "text"; text: string; size: number; whole: boolean; cut: boolean }
  | { kind: "picture"; size: number; v: string }
  | { kind: "media"; size: number; v: string; type: string }
  | { kind: "none"; why: Why; size?: number };
/** `file` of the stream, one of these. */
export interface Told {
  folder?: { list?: Listed[]; more?: boolean };
  text?: { from: number; del: number; add: string; size: number; fresh?: boolean; whole?: boolean; cut?: boolean };
  picture?: { size: number; v: string };
  media?: { size: number; v: string; type: string };
  none?: { why: Why; size?: number };
}
/** `coming`: a text that begins anew while the old one is still shown. */
export interface Held { shown: Shown | null; coming: string | null }
export const NOTHING: Held = { shown: null, coming: null };

export function told(was: Held, m: Told): Held {
  if (m.folder) return { shown: { kind: "folder", list: m.folder.list ?? [], more: !!m.folder.more }, coming: null };
  if (m.picture) return { shown: { kind: "picture", ...m.picture }, coming: null };
  if (m.media) return { shown: { kind: "media", ...m.media }, coming: null };
  if (m.none) return { shown: { kind: "none", ...m.none }, coming: null };
  if (!m.text) return was;
  const { from, del, add, size, fresh, whole = false, cut = false } = m.text;
  const old = was.shown?.kind === "text" ? was.shown : null;
  const base = fresh ? "" : (was.coming ?? old?.text ?? "");
  const text = base.slice(0, from) + add + base.slice(from + del);
  // A text that was there already stays until all of the new one is.
  if (!whole && old && (fresh || was.coming !== null)) return { shown: old, coming: text };
  return { shown: { kind: "text", text, size, whole, cut }, coming: null };
}

/** Any file of the session's folder: to save it, or (without `save`) to play it. pi's package has this since 1.30.0. */
export const rawOf = (session: string, path: string, save: boolean, v = "") => `/api/remote/${encodeURIComponent(session)}/raw?path=${encodeURIComponent(path)}${save ? "&save" : `&v=${encodeURIComponent(v)}`}`;
const PICTURES = /\.(?:png|jpe?g|gif|webp|avif)$/i;
export const isPicture = (path: string) => PICTURES.test(path);
export const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
export const inside = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
