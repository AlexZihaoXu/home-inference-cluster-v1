// The tag for pictures in an answer, on a line of its own: <photos query="red panda in a tree" count="2"/>. The server
// reads the same tag (server/src/photos/tag.ts) and looks for the pictures; the page asks for them by the query. Both are
// tested with dev/photo-cases.ts.

import { mdText, mdUrl } from "./citations";

export interface PhotoTag {
  query: string;
  count: number;
}

/** One picture. Title and page are the search's, not the model's; `src` is on our server. */
export interface Photo {
  src: string;
  title: string;
  page: string;
  width: number;
  height: number;
}

export interface PhotoSet {
  query: string;
  items: Photo[];
}

const MAX_COUNT = 4;
const DEFAULT_COUNT = 2;

export const PHOTO_TAGS = ["photos", "photo", "images", "image"];
const TAG = /^ {0,3}<(?:photos?|images?)(?=[\s/>])((?:"[^"\n]*"|'[^'\n]*'|[^"'>\n])*)>(?:\s*<\/(?:photos?|images?)>)?/i;

function attr(src: string, name: string): string {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*\\{?\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'{}/>]+))`, "i").exec(src);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
}

/** The tag at the start of a line and where it ends there, or null: not one, unfinished, or without a query. */
export function readPhotoTag(line: string): (PhotoTag & { end: number }) | null {
  const m = TAG.exec(line);
  const query = m ? attr(m[1]!, "query").slice(0, 200).trim() : "";
  if (!query) return null;
  const n = Math.round(Number(attr(m![1]!, "count") || DEFAULT_COUNT));
  return { query, count: Number.isFinite(n) ? Math.min(MAX_COUNT, Math.max(1, n)) : DEFAULT_COUNT, end: m![0].length };
}

/** For copying: each picture's title with a link to its page. */
export const photosMarkdown = (items: Photo[]) => items.map((p) => `- Picture: [${mdText(p.title)}](${mdUrl(p.page)})`).join("\n");
