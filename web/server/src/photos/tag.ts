// The tag the model writes for pictures, on a line of its own: <photos query="red panda in a tree" count="2"/>.
// The page reads the same tag (ui/src/lib/photos.ts); both are tested with dev/photo-cases.ts, because the query is
// how the page asks for the pictures.

export interface PhotoTag {
  query: string;
  count: number;
}

export const MAX_COUNT = 4;
const DEFAULT_COUNT = 2;
/** Tags of one answer that get pictures. */
export const MAX_TAGS = 4;

const TAG = /^ {0,3}<(?:photos?|images?)(?=[\s/>])((?:"[^"\n]*"|'[^'\n]*'|[^"'>\n])*)>/i;
const FENCE = /^[ \t]*(?:(?:[-*+]|\d+[.)]|>)[ \t]*)*(`{3,}|~{3,})(.*)$/;

function attr(src: string, name: string): string {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:\\{\\s*)?(?:"([^"]*)"|'([^']*)'|([^\\s"'{}/>]+))`, "i").exec(src);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
}

/** The tag at the start of a line, or null: not one, unfinished, or without a query. */
export function readPhotoTag(line: string): PhotoTag | null {
  const m = TAG.exec(line.slice(0, 2000));
  const query = m ? attr(m[1]!, "query").slice(0, 200).trim() : "";
  if (!query) return null;
  const n = Math.round(Number(attr(m![1]!, "count") || DEFAULT_COUNT));
  return { query, count: Number.isFinite(n) ? Math.min(MAX_COUNT, Math.max(1, n)) : DEFAULT_COUNT };
}

/** The tags in an answer (it may still be growing), not those in code blocks. One query counts once. */
export function photoTags(text: string): PhotoTag[] {
  const out: PhotoTag[] = [];
  let fence = "";
  for (const line of text.split("\n")) {
    const f = FENCE.exec(line.slice(0, 2000)); // (no longer one is a fence or a tag)
    if (f) {
      const mark = f[1]!;
      if (!fence) {
        if (!(mark[0] === "`" && f[2]!.includes("`"))) fence = mark;
      } else if (mark[0] === fence[0] && mark.length >= fence.length && !f[2]!.trim()) fence = "";
      continue;
    }
    const tag = fence ? null : readPhotoTag(line);
    if (tag && !out.some((t) => t.query === tag.query)) out.push(tag);
    if (out.length === MAX_TAGS) break;
  }
  return out;
}
