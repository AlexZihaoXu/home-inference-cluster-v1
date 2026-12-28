// The files of a chat on the browser's side (INF-6): what kind they are, what a card says, and the state while a
// reply is still running. No React here, so it can be tested with bun test.

import type { FileCardInfo, FileDraft, FileInfo, FileStepView, Step, UploadView } from "@/lib/api";

export type Kind = "page" | "document" | "drawing" | "table" | "code" | "text";

const KINDS: Record<Kind, { label: string }> = {
  page: { label: "Page" }, document: { label: "Document" }, drawing: { label: "Drawing" }, table: { label: "Table" }, code: { label: "Code" }, text: { label: "Text" },
};
/** Extension → the highlighter's language. */
const LANGS: Record<string, string> = {
  html: "html", htm: "html", md: "markdown", markdown: "markdown", svg: "xml", xml: "xml", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx",
  css: "css", scss: "scss", json: "json", yml: "yaml", yaml: "yaml", toml: "toml", py: "python", go: "go", rs: "rust", rb: "ruby", java: "java", kt: "kotlin", swift: "swift", c: "c", h: "c",
  cpp: "cpp", hpp: "cpp", cs: "csharp", php: "php", sh: "bash", bash: "bash", zsh: "bash", fish: "fish", ps1: "powershell", sql: "sql", lua: "lua", r: "r", tex: "latex", vue: "vue", svelte: "svelte",
};
const extOf = (path: string) => /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const langOf = (path: string) => (nameOf(path).toLowerCase() === "dockerfile" ? "docker" : (Object.hasOwn(LANGS, extOf(path)) ? LANGS[extOf(path)]! : ""));

export function kindOf(path: string): Kind {
  const e = extOf(path);
  if (e === "html" || e === "htm") return "page";
  if (e === "md" || e === "markdown") return "document";
  if (e === "svg") return "drawing";
  if (e === "csv" || e === "tsv") return "table";
  return langOf(path) ? "code" : "text";
}
/** What can be heard or seen, by its name: for a file of which only that is known. */
export type Media = "video" | "audio";
export const mediaOf = (path: string): Media | null => (/^(?:mp4|m4v|mov|webm|mkv|ogv)$/.test(extOf(path)) ? "video" : /^(?:mp3|m4a|aac|wav|ogg|oga|opus|flac)$/.test(extOf(path)) ? "audio" : null);
export const labelOf = (path: string) => ({ video: "Video", audio: "Audio" })[mediaOf(path) as Media] ?? KINDS[kindOf(path)].label;
/** How an uploaded file is shown that the model has only as bytes: by its label, which comes from them. */
export function playsAs(path: string, u: Pick<UploadView, "way" | "label"> | undefined): Media | "picture" | null {
  if (u?.way !== "binary") return null;
  if (/^(?:GIF|WebP|AVIF) picture$/.test(u.label)) return "picture";
  if (u.label === "Video" || u.label === "Audio") return u.label === "Video" ? "video" : "audio";
  // (Ogg can be both. And an MP3 without anything before it had no label once.)
  return u.label === "Audio or video" ? (mediaOf(path) ?? "audio") : u.label === "Binary file" ? mediaOf(path) : null;
}
/** Has something to show besides its text. */
export const hasPreview = (path: string) => ["page", "document", "drawing"].includes(kindOf(path));

export const linesLabel = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "line" : "lines"}`;
export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(bytes < 10_000 ? 1 : 0)} kB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Whether there is anything to show. Pictures alone are in the messages. */
export const hasFiles = (files: readonly FileInfo[], folders: readonly string[]) => files.some((f) => f.upload?.way !== "picture") || folders.some((f) => f !== "uploads");

/** What an uploaded file is, in short: "Table, 151 kB, 3,000 lines". */
export const aboutUpload = (f: Pick<FileInfo, "size" | "lines" | "upload">, lines = true): string =>
  [f.upload!.label, fileSize(f.size), !lines ? "" : f.upload!.unit && f.upload!.unit !== "document" ? `${f.upload!.count!.toLocaleString("en-US")} ${f.upload!.unit}${f.upload!.count === 1 ? "" : "s"}` : f.lines ? linesLabel(f.lines) : ""].filter(Boolean).join(", ");

type Change = Pick<FileStepView, "path" | "title" | "size" | "lines" | "versions" | "v" | "created" | "added" | "removed"> & { id: string; /** Not a text. */ upload?: UploadView; /** A copy: of which file. */ from?: string };

/** The files that a step wrote. */
function changesOf(s: Step): Change[] {
  const v = s.view;
  if (s.status !== "done") return [];
  // (All there is to know about it comes with the saved reply.)
  if (v?.kind === "python") return (v.made ?? []).map(({ upload, label = "File", way = "binary", ...m }) => ({ ...m, ...(upload ? { upload: { id: upload, way, label, about: "", mime: "" } } : {}) }));
  if (v?.kind !== "file" || v.error || !v.id) return [];
  if (v.op === "copy") return [{ ...v, id: v.id, path: v.to ?? v.path, created: true, ...(v.label ? { from: v.path } : {}) }];
  return v.op === "write" || v.op === "edit" ? [{ ...v, id: v.id }] : [];
}

/** A file as it was in one of its versions, which may have been of another kind. */
export function atVersion(f: FileInfo, id: string | null): FileInfo {
  const h = id === null || id === f.id ? undefined : f.history.find((x) => x.id === id);
  return h ? { ...f, size: h.size ?? f.size, lines: h.lines ?? f.lines, upload: h.upload } : f;
}

/** A step that moved a file or a folder: takes what was under the old names to the new ones. */
function moved<T extends { path: string }>(s: Step, all: Map<string, T>): boolean {
  const m = s.view;
  if (s.status !== "done" || m?.kind !== "file" || m.op !== "move" || !m.to || m.error) return false;
  for (const [path, x] of [...all]) {
    if (path !== m.path && !path.startsWith(`${m.path}/`)) continue;
    all.delete(path);
    const to = m.to + path.slice(m.path.length);
    all.set(to, { ...x, path: to });
  }
  return true;
}

/** The chat's files with what the running reply has done so far on top. */
export function withSteps(files: readonly FileInfo[], steps: readonly Step[]): FileInfo[] {
  const out = new Map(files.map((f) => [f.path, f]));
  for (const s of steps) {
    if (moved(s, out)) continue;
    for (const v of changesOf(s)) {
      const old = out.get(v.path);
      if (old?.id === v.id) continue;
      const at = v.v ?? 1;
      const versions = v.versions ?? old?.versions ?? false;
      const history = (old?.history ?? []).slice(0, at - 1);
      const size = v.size ?? 0, lines = v.lines ?? 0;
      const upload = v.from ? out.get(v.from)?.upload : v.upload;
      out.set(v.path, {
        path: v.path, title: v.title ?? old?.title ?? null, id: v.id, size, lines, versions, v: at, ask: null, deleted: false, at: 0,
        history: versions ? [...history, { id: v.id, at: 0, ...(v.added !== undefined ? { added: v.added, removed: v.removed } : {}), ...(upload ? { size, lines, upload } : {}) }] : [],
        ...(upload ? { upload } : {}),
      });
    }
  }
  return [...out.values()];
}

/** The cards of a reply that is still running, from its steps (once it's saved, the server sends them). */
export function cardsOf(steps: readonly Step[]): FileCardInfo[] {
  const out = new Map<string, FileCardInfo>();
  for (const s of steps) {
    if (moved(s, out)) continue;
    for (const v of changesOf(s)) {
      const old = out.get(v.path);
      const created = v.created === true || old?.action === "created";
      const counts = created || (v.added === undefined && old?.added === undefined) ? {} : { added: (old?.added ?? 0) + (v.added ?? 0), removed: (old?.removed ?? 0) + (v.removed ?? 0) };
      out.set(v.path, { path: v.path, action: created ? "created" : "edited", id: v.id, v: v.v ?? 1, ...counts });
    }
  }
  return [...out.values()];
}

export interface CardRow {
  key: string;
  path: string;
  card: FileCardInfo | null;
  draft: FileDraft | null;
  /** The draft that's growing now; one before it is whole and only waits to be saved. */
  growing: boolean;
}
/** One row for each file: those written so far, and those being written (a file that's being changed again keeps its row). */
export function cardRows(cards: readonly FileCardInfo[], drafts: readonly FileDraft[]): CardRow[] {
  const rows: CardRow[] = cards.map((card) => ({ key: card.path, path: card.path, card, draft: null, growing: false }));
  for (const d of drafts) {
    if (!d.path && !d.text) continue; // the name comes in a moment
    const row = d.path ? rows.find((r) => r.path === d.path) : undefined;
    const growing = d === drafts[drafts.length - 1];
    if (row) Object.assign(row, { draft: d, growing });
    else rows.push({ key: d.path || `draft-${d.id}`, path: d.path, card: null, draft: d, growing });
  }
  return rows;
}

/** What the panel shows: a file as it is now (`id: null`), or one of its older versions. */
export interface Target {
  path: string;
  id: string | null;
}
export const sameTarget = (a: Target | null, b: Target | null) => !!a && !!b && a.path === b.path && a.id === b.id;

/** What a card opens: the version its reply left, if the file keeps versions; else the file as it is now. */
export function targetOf(card: Pick<FileCardInfo, "path" | "id">, files: readonly FileInfo[]): Target {
  const f = files.find((x) => x.path === card.path);
  return { path: card.path, id: f && f.versions && f.id !== card.id && f.history.some((h) => h.id === card.id) ? card.id : null };
}

/** What comes first in the line under a title: the file's name, if the title isn't that already; else what kind it is. */
export const under = (path: string, title: string | null | undefined) => (title ? nameOf(path) : labelOf(path));

/** The line under a card's title. */
export function cardLine(card: FileCardInfo, file: FileInfo | undefined): string {
  const parts = [file?.upload?.label ?? under(card.path, file?.title), card.action];
  if (file?.versions && card.v > 1) parts.push(`version ${card.v}`);
  if (file?.deleted) parts.push("deleted since");
  return parts.join(", ");
}
