// open_page's reader: a fetched HTML page → readable Markdown (title, final URL, main text).
// HTML goes through linkedom (a DOM without a browser) and Mozilla Readability (the article part),
// then Turndown (HTML → Markdown). Plain text passes through. Everything else is refused: no PDFs,
// images or other binaries.
//
// The pipeline (linkedom → Readability → Turndown with atx headings and fenced code) follows
// pi-web-access 0.49.0 (extract.ts), MIT License, Copyright (c) 2025 Nico Bailon; see
// web/server/NOTICE. Left out: its other fetchers (curl, browser cookies, remote readers, Jina,
// Gemini), its spoofed browser headers, PDF/video/GitHub handling and config files.

import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

export const MAX_MARKDOWN_CHARS = 20_000;

/** null when the type is fine, else the reason to give the model. */
export function checkContentType(contentType: string): string | null {
  const mime = contentType.split(";", 1)[0]!.trim();
  if (mime === "" || mime === "text/html" || mime === "application/xhtml+xml" || mime === "text/plain") return null;
  if (mime === "application/pdf") return "the link is a PDF; open_page reads web pages and plain text only";
  return `unsupported content type ${mime}; open_page reads web pages and plain text only`;
}

/** Decode with the charset from the header, else a <meta charset> near the top, else UTF-8. */
export function decodeBody(body: Uint8Array, contentType: string): string {
  let charset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType)?.[1];
  if (!charset) {
    const head = new TextDecoder("latin1").decode(body.subarray(0, 4096));
    charset = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder((charset || "utf-8") as "utf-8").decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

let td: TurndownService | null = null;
function turndown(): TurndownService {
  if (td) return td;
  td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
  // Images, media and embeds say nothing to a text model; keep an image's alt text only.
  td.addRule("img", { filter: "img", replacement: (_c, node) => {
    const alt = (node.getAttribute?.("alt") ?? "").trim();
    return alt ? `[image: ${alt.slice(0, 120)}]` : "";
  } });
  td.remove(["script", "style", "noscript", "iframe", "object", "embed", "video", "audio", "canvas", "svg", "form", "button", "input", "select", "textarea"]);
  return td;
}

/** Links that are no use to the model (javascript:, data:) become plain text. */
function cleanMarkdown(md: string): string {
  return md
    .replace(/\[([^\]]*)\]\((?:javascript|data|vbscript):[^)]*\)/gi, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface Extracted {
  title: string;
  markdown: string;
  /** Characters before the cap. */
  fullChars: number;
  cut: boolean;
}

/** HTML → title and Markdown. Falls back to the whole body when Readability finds no article. */
export function htmlToMarkdown(html: string, maxChars = MAX_MARKDOWN_CHARS): Extracted {
  const { document } = parseHTML(html);
  const docTitle = (document.title ?? "").trim();
  let title = docTitle;
  let md = "";
  try {
    const article = new Readability(document as never, { charThreshold: 200 }).parse();
    if (article && typeof article.content === "string") {
      title = (article.title ?? "").trim() || docTitle;
      md = cleanMarkdown(turndown().turndown(article.content));
    }
  } catch {
    // fall back below
  }
  if (md.length < 200) {
    // Readability changes the document: parse again for the fallback.
    const { document: fresh } = parseHTML(html);
    for (const el of fresh.querySelectorAll("script,style,noscript,template,svg,nav,header,footer,aside,form")) el.remove();
    const body = fresh.body?.innerHTML ?? "";
    const whole = cleanMarkdown(turndown().turndown(body));
    if (whole.length > md.length) md = whole;
  }
  return capMarkdown(title.slice(0, 300), md, maxChars);
}

export function capMarkdown(title: string, md: string, maxChars = MAX_MARKDOWN_CHARS): Extracted {
  if (md.length <= maxChars) return { title, markdown: md, fullChars: md.length, cut: false };
  // Cut at a paragraph or line end near the cap when there is one.
  let at = md.lastIndexOf("\n\n", maxChars);
  if (at < maxChars * 0.8) at = md.lastIndexOf("\n", maxChars);
  if (at < maxChars * 0.8) at = maxChars;
  return { title, markdown: md.slice(0, at).trimEnd(), fullChars: md.length, cut: true };
}

/** A fetched body → Extracted, by content type (already checked with checkContentType). */
export function extractPage(body: Uint8Array, contentType: string, maxChars = MAX_MARKDOWN_CHARS): Extracted {
  const text = decodeBody(body, contentType);
  const mime = contentType.split(";", 1)[0]!.trim();
  if (mime === "text/plain") return capMarkdown("", text.replace(/\r\n?/g, "\n").trim(), maxChars);
  // An empty type: treat it as HTML only when it looks like HTML.
  if (mime === "" && !/^\s*(<!doctype html|<html|<head|<body)/i.test(text.slice(0, 1000))) {
    if (/[\u0000-\u0008\u000e-\u001f]/.test(text.slice(0, 2000))) throw new Error("the page is not text");
    return capMarkdown("", text.trim(), maxChars);
  }
  return htmlToMarkdown(text, maxChars);
}
