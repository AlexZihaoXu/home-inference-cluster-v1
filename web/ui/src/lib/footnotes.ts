// Footnotes in a text that's drawn in parts (components/Segments.tsx). Markdown numbers them over the whole text and puts
// what they say at its end, but each part is parsed alone. So a part gets a stand-in for every footnote it mentions, its
// numbers are put right afterwards, and one last part has all mentions in order and the real footnotes, of which only the
// section at the end is kept.

import type { Part, Piece } from "./split";
import { labelOf } from "./split";

export interface Notes {
  /** By label: the footnote's number, in the order they are first mentioned. */
  numbers: ReadonlyMap<string, number>;
  /** The Markdown of the section at the end. */
  section: string;
  /** Changes when the numbers do. */
  key: string;
}

type HNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HNode[] };

const REF = /(?<!\\)\[\^([^\s\]]+)\](?!:)/g;
const CODE = /(?<!`)(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;
const FENCED = /^[ \t>]*(`{3,}|~{3,})[\s\S]*?(?:^[ \t>]*\1|$(?![\s\S]))/gm;

/** Labels mentioned in a text, in order, as written. */
function mentions(text: string): string[] {
  if (!text.includes("[^")) return [];
  return [...text.replace(FENCED, "").replace(CODE, "").matchAll(REF)].map((m) => m[1]!);
}

const cache = new WeakMap<Piece, string[]>();

export function notesOf(groups: Part[][]): Notes | null {
  const defined = new Set<string>();
  let notes = "";
  const parts = groups.flat();
  for (const p of parts) {
    if (p.kind !== "note") continue;
    const text = p.pieces[0]!.text;
    const label = /^ {0,3}\[\^([^\s\]]+)\]:/.exec(text)?.[1];
    if (label) defined.add(labelOf(label));
    notes += text;
  }
  if (defined.size === 0) return null;
  const numbers = new Map<string, number>();
  const all: string[] = [];
  for (const part of parts) {
    if (part.kind === "note" || part.kind === "code") continue;
    for (const piece of part.pieces) {
      let found = cache.get(piece);
      if (!found) cache.set(piece, (found = mentions(piece.text)));
      for (const label of found) {
        const id = labelOf(label);
        if (!defined.has(id)) continue;
        all.push(`[^${label}]`);
        if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
      }
    }
  }
  return { numbers, section: `${all.join(" ")}\n\n${notes}`, key: [...numbers].join() };
}

/** What a block that mentions footnotes needs: the stand-ins after its text, and the real numbers of its first, second, … */
export function noteRefs(text: string, notes: Notes): { after: string; numbers: number[] } | null {
  const own = new Map<string, string>();
  for (const label of mentions(text)) if (notes.numbers.has(labelOf(label)) && !own.has(labelOf(label))) own.set(labelOf(label), label);
  if (own.size === 0) return null;
  return { after: `\n\n${[...own.values()].map((l) => `[^${l}]: x`).join("\n")}`, numbers: [...own.keys()].map((id) => notes.numbers.get(id)!) };
}

const isSection = (n: HNode) => n.tagName === "section" && n.properties?.dataFootnotes !== undefined;

/** A rehype step: the real numbers in a part's mentions; with null, only the section at the end stays. */
export const numberNotes = (numbers: readonly number[] | null) => () => (tree: HNode) => {
  tree.children = (tree.children ?? []).filter((n) => isSection(n) === (numbers === null));
  if (!numbers) return;
  const walk = (n: HNode) => {
    if (n.properties?.dataFootnoteRef !== undefined) {
      const t = n.children?.[0];
      if (t?.type === "text") t.value = String(numbers[Number(t.value) - 1] ?? t.value);
      return;
    }
    n.children?.forEach(walk);
  };
  walk(tree);
};
