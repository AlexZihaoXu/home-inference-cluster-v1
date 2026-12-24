// What is read of an answer, and in which pieces it's made (docs/read-aloud.md). Read: normal text, headings and list items. Not
// read: code blocks, tables, widgets, pictures, long formulas, addresses, source marks. No React here, so it can be tested with bun test.

import { findMarkers, isSiteLabel } from "@/lib/citations";
import { scanMath } from "@/lib/math";
import { parseAnswer } from "@/widgets/parse";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { isEnglish, spoken } from "./spoken";

/** A sentence and the silence after it, in seconds. */
export interface Sentence {
  text: string;
  pause: number;
}
export interface Script {
  sentences: Sentence[];
  /** False: there is text, but in another language, which the voice can't read. */
  english: boolean;
}

/** Like the voice's own between two sentences; then longer ones. */
const AFTER = { word: 0, comma: 0.1, sentence: 0.22, item: 0.35, paragraph: 0.5, heading: 0.5 };

type Md = { type: string; value?: string; url?: string; children?: Md[] };
const parser = unified().use(remarkParse).use(remarkGfm);

/** Around a link that is only a site's name: it may be a source mark. */
const [SITE, END] = ["\ue000", "\ue001"];
const SITES_IN_PARENS = new RegExp(`\\(\\s*(?:${SITE}[^${END}]*${END}[\\s,;]*)+\\)`, "g");
const ADDRESS = /^(?:https?:\/\/|www\.)\S*$|^[\w-]+(?:\.[\w-]+)+(?:\/\S*)?$/i;
const IN_TEXT = /\b(?:https?:\/\/|www\.)[^\s)>\]]*[^\s)>\].,;:!?]/gi;

function inline(n: Md): string {
  switch (n.type) {
    case "text":
      return n.value ?? "";
    case "inlineCode":
      return code(n.value ?? "");
    case "link": {
      const text = (n.children ?? []).map(inline).join("");
      if (n.url?.startsWith("mailto:")) return text;
      return isSiteLabel(text, n.url ?? "") ? `${SITE}${text}${END}` : ADDRESS.test(text.trim()) ? "" : text;
    }
    case "break":
      return " ";
    case "html":
      return /^<br\b/i.test(n.value ?? "") ? " " : "";
    case "image": case "imageReference": case "footnoteReference":
      return "";
    default:
      return (n.children ?? []).map(inline).join("");
  }
}

/** Code in a sentence: a name or a short command is read, without the signs in it; anything else is for the eye. */
function code(s: string): string {
  const words = s.replace(/[_/\\.:=(){}[\]<>"'`$|;,*&#@!?+~^%\s-]+/g, " ").trim();
  return s.length <= 40 && words.length >= s.length * 0.6 ? words : "";
}

/** A formula in a sentence: "n", "x = 5", "2n + 1" are read; what is written with commands or brackets isn't. */
function formula(s: string): string {
  const t = s.trim();
  if (t.length > 24 || !/^[A-Za-z0-9\s.,+=<>-]+$/.test(t) || /[A-Za-z]{2}/.test(t)) return "";
  return t.replace(/(\d)(?=[A-Za-z])/g, "$1 ").replace(/([+=])/g, " $1 ").replace(/</g, " is less than ").replace(/>/g, " is more than ").replace(/(?<=[\w])\s*-\s*/g, " minus ").replace(/-/g, "minus ");
}

/** Formulas are taken out before Markdown is read: to it they're text. */
function withoutFormulas(md: string): string {
  let out = "", at = 0;
  for (const f of scanMath(md, true).spans) {
    const inner = md.slice(f.start + f.delim, f.end - f.delim);
    const alone = /(?:^|\n)[ \t]*$/.test(md.slice(0, f.start)) && /^[ \t]*(?:\n|$)/.test(md.slice(f.end));
    out += md.slice(at, f.start) + (f.kind === "\\[" || (f.kind === "$$" && alone) ? "" : formula(inner));
    at = f.end;
  }
  return out + md.slice(at);
}

function clean(line: string): string {
  let s = line;
  for (const m of findMarkers(s).reverse()) s = s.slice(0, m.start).trimEnd() + s.slice(m.end);
  return s.replace(SITES_IN_PARENS, "").replaceAll(SITE, "").replaceAll(END, "").replace(IN_TEXT, "");
}

export function scriptOf(answer: string): Script {
  const lines: Array<{ text: string; pause: number }> = [];
  const line = (n: Md, pause: number) => {
    const text = clean(inline(n));
    if (/[\p{L}\p{N}]/u.test(text)) lines.push({ text, pause });
  };
  const walk = (n: Md, item: boolean) => {
    if (n.type === "heading") line(n, AFTER.heading);
    else if (n.type === "paragraph") line(n, item ? AFTER.item : AFTER.paragraph);
    else if (n.type === "list") {
      const before = lines.length;
      n.children?.forEach((c) => walk(c, true));
      if (!item && lines.length > before) lines[lines.length - 1]!.pause = AFTER.paragraph;
    } else if (n.type === "root" || n.type === "blockquote" || n.type === "listItem") n.children?.forEach((c) => walk(c, item));
  };
  for (const s of parseAnswer(answer, true)) if (s.kind === "md") walk(parser.parse(withoutFormulas(s.text)) as Md, false);

  const english = isEnglish(lines.map((l) => l.text).join("\n"));
  const sentences: Sentence[] = [];
  if (english) {
    for (const l of lines) {
      const all = spoken(l.text).split(/(?<=[.!?…])\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t));
      all.forEach((text, i) => sentences.push(i < all.length - 1 ? { text, pause: AFTER.sentence } : { text: /[.!?…:]$/.test(text) ? text : `${text}.`, pause: l.pause }));
    }
  }
  return { sentences, english };
}

/** A line of at least three words that is nothing but text. */
const PLAIN = /^(?:#{1,6} |[-*+] |\d+[.)] )?[*_"(]*\p{L}{2,}(?:[ ,'’*_-]+\p{L}{2,}){2,}[^|\n]*$/mu;

/** Whether anything of the answer can be read, or could if it were in English. Quick, since it's asked for every answer of a chat. */
export function hasScript(answer: string): boolean {
  if (!/[\p{L}\p{N}]/u.test(answer)) return false;
  const plain = parseAnswer(answer, true).some((s) => s.kind === "md" && !/^[ \t>]*(?:```|~~~)/m.test(s.text) && PLAIN.test(s.text));
  if (plain) return true;
  const { sentences, english } = scriptOf(answer);
  return sentences.length > 0 || !english;
}

// ---------------------------------------------------------------------------------------------------
// Pieces

/** What goes to the server at once. */
export const MOST = 240;
/** The first piece is short, so that the voice begins soon. */
const FIRST = 70;
/** From here on the first is long enough to end with its sentence: while it's heard, the next can be made. */
const ENOUGH = 40;
/** Nothing is cut shorter than this. */
const SHORTEST = 25;
/** How fast it speaks and is made, on the careful side: letters a second, and seconds for a piece of `n` letters. */
const spokenIn = (n: number) => n / 17;
const madeIn = (n: number) => 0.4 + n * 0.031;

/** Cuts `text` near `most` letters, but not before `from`: at a comma or the like, else before a word that begins a part, else at a space. */
function cut(text: string, most: number, from = Math.max(SHORTEST, most * 0.35)): [string, string, number] | null {
  const at = (re: RegExp) => [...text.matchAll(re)].map((m) => m.index + m[0].length).filter((i) => i >= from && text.length - i >= 12);
  const [commas, words] = [at(/[,;:—]\s/g), at(/\s(?=(?:and|but|or|because|which|that|so|while|where|when|if|than|with|for|from|in|on|at|to|of|by)\s)/g)];
  const last = (l: number[]) => l.filter((i) => i <= most).pop();
  const comma = last(commas);
  if (comma) return [text.slice(0, comma).trim(), text.slice(comma), AFTER.comma];
  // Nothing before `most`: the next place after it, as long as that isn't far.
  const word = last(words) ?? (text.length > MOST ? last(at(/\s/g)) : undefined) ?? [...commas, ...words].sort((a, b) => a - b).find((i) => i <= Math.max(most * 2, 50));
  return word ? [text.slice(0, word).trim(), text.slice(word), commas.includes(word) ? AFTER.comma : AFTER.word] : null;
}

/** The pieces in which it's made. Each is only as long as what was made before it takes to be heard, so there is no gap. */
export function piecesOf(sentences: readonly Sentence[]): Sentence[] {
  const left = sentences.map((s) => ({ ...s })).reverse();
  const out: Sentence[] = [];
  /** Seconds of sound that are ready when the last piece is. */
  let lead = 0;
  while (left.length) {
    const room = out.length ? Math.min(MOST, Math.max(SHORTEST, Math.floor((lead - madeIn(0)) / (madeIn(1) - madeIn(0))))) : FIRST;
    const p = left.pop()!;
    if (p.text.length > room * 1.15) {
      const c = cut(p.text, Math.min(room, MOST));
      if (c) {
        left.push({ text: c[1], pause: p.pause });
        [p.text, , p.pause] = c;
      }
    } else {
      // Sentences of one paragraph, and items of a list, are said in one go; a pause that has to be longer stays between pieces.
      // Only a very short beginning goes with what follows: alone it leaves no time to make that.
      for (let next = left.at(-1); next && (out.length || p.text.length < ENOUGH) && p.text.length + next.text.length < room && (p.pause < AFTER.paragraph || (!out.length && p.text.length < SHORTEST)); next = left.at(-1)) {
        p.text += ` ${next.text}`;
        p.pause = left.pop()!.pause;
      }
      const next = left.at(-1);
      if (!out.length && next && p.text.length < ENOUGH) {
        const c = cut(next.text, FIRST - p.text.length, 8);
        if (c) {
          p.text += ` ${c[0]}`;
          p.pause = c[2];
          next.text = c[1].trim();
        }
      }
    }
    lead = Math.max(0, lead - (out.length ? madeIn(p.text.length) : 0)) + spokenIn(p.text.length) + p.pause;
    out.push(p);
  }
  return out;
}
