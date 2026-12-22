// Draws a Markdown text part by part (lib/split.ts), inside one Streamdown: its settings and contexts, its Block for each
// piece of Markdown, but not its own cutting, which reads the whole text again for every new letter. Only the last part
// changes while a reply is written; finished ones are never parsed or drawn again.
//
// A long text that is there from the start is filled in bit by bit (lib/fill): empty room until then.
//
// The page holds the same elements as if the text was drawn in one go. A long list, table, quote or paragraph is one
// <ol>, <table>, <blockquote> or <p> too: the first piece makes it, with an <md-rest> at its end, where the other pieces
// put only what they have inside theirs. All that's added is a plain <div> around every few parts (.md-group, and in
// long lists): when the last line grows, the browser goes over a few of those instead of thousands of blocks. Margins
// collapse through it, so nothing moves.
// That it all comes out the same is proven in segments-check.tsx.

import { BlockCode } from "@/components/CodeView";
import { FadeBlock } from "@/components/FadeBlock";
import { fenceMarkers } from "@/lib/citations";
import { type Box, useBox, useBoxed } from "@/lib/box";
import { type Fill, heightOf, whenNear } from "@/lib/fill";
import { noteRefs, notesOf, numberNotes, type Notes } from "@/lib/footnotes";
import { literalStars } from "@/lib/literal-stars";
import { normalizeMath } from "@/lib/math";
import { loadMath } from "@/lib/math-loader";
import { animateLetters, type FadeClock } from "@/lib/smooth";
import { labelOf, type Part, type Piece } from "@/lib/split";
import { createContext, Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import remend from "remend";
import { type BlockProps, parseMarkdownIntoBlocks } from "streamdown/core";

/** What the text looks like now. Changes with every new letter. */
export interface SegmentsValue {
  groups: Part[][];
  /** Link definitions by label, and which footnotes there are ("^LABEL"). */
  definitions: ReadonlyMap<string, string>;
  clock: FadeClock | null;
  /** Index of the text's first character in the clock's text. */
  offset: number;
  /** It's still being written. */
  live: boolean;
  /** KaTeX is there. */
  math: boolean;
  /** Null: draw everything at once. */
  fill: Fill | null;
  /** The element around Streamdown's. */
  page: RefObject<HTMLElement | null>;
}
export const SegmentsContext = createContext<Box<SegmentsValue> | null>(null);

const noSubscribe = () => () => {};

/** What all parts share. Stays the same while the text grows. */
interface Shared {
  block: Pick<BlockProps, "components" | "rehypePlugins" | "remarkPlugins">;
  offset: number;
  math: boolean;
  /** Link definitions by label. */
  links: ReadonlyMap<string, string>;
  notes: Notes | null;
  fill: Fill | null;
  page: RefObject<HTMLElement | null>;
}

/** After each render, start the fade of letters that just got their element. */
function useFades(clock: FadeClock | null, page: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const md = page.current?.firstElementChild;
    if (clock && md) animateLetters(md, clock);
  });
}

type Plugins = NonNullable<BlockProps["rehypePlugins"]>;
type Node = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; spread?: boolean; children?: Node[] };

// ---------------------------------------------------------------------------------------------------
// Steps for the pieces of one block

const WRAPS = new Set(["ol", "ul", "blockquote", "table", "p"]);
const isEl = (n: Node | undefined, tag?: string): n is Node => n?.type === "element" && (!tag || n.tagName === tag);
/** The element whose children the pieces share: the list, the quote, the paragraph, or the table's body. */
function inner(tree: Node): Node | null {
  const el = tree.children?.find((c) => isEl(c) && WRAPS.has(c.tagName!));
  if (el?.tagName !== "table") return el ?? null;
  return el.children?.find((c) => isEl(c, "tbody")) ?? null;
}
/** The first piece: room for the others at its end. */
const withRest = () => (tree: Node) => void inner(tree)?.children?.push({ type: "element", tagName: "md-rest", properties: {}, children: [] });
/** The others: without the element around them (and the line break it starts with; between rows there are none). */
const unwrapped = () => (tree: Node) => {
  const el = inner(tree);
  if (el?.children) tree.children = el.children.filter((c, i) => c.type !== "text" || c.value !== "\n" || (i > 0 && el.tagName !== "tbody"));
};
/** One empty line between two items gives all of the list's items their paragraphs. */
const loose = () => (tree: Node) => {
  if (tree.children?.[0]?.type === "list") tree.children[0].spread = true;
};
/** The items after a piece that isn't there yet keep their numbers, and needn't be numbered again when it comes. */
const numbered = (n: number) => () => (tree: Node) => {
  const li = tree.children?.find((c) => isEl(c, "li"));
  if (li) li.properties = { ...li.properties, value: n };
};
/** Which columns hold only numbers depends on all rows (lib/table-cells looked at this piece's). */
const numeric = (flags: string) => () => (tree: Node) => {
  const table = tree.children?.find((c) => isEl(c, "table"));
  const rows = (table?.children ?? []).flatMap((s) => s.children ?? []).filter((r) => isEl(r, "tr")).map((r) => (r.children ?? []).filter((c) => isEl(c)));
  [...flags].forEach((flag, k) => {
    const column = rows.map((r) => r[k]).filter((c): c is Node => !!c);
    if (column.some((c) => c.properties?.align || c.properties?.style)) return;
    for (const c of column) {
      const names = ((c.properties?.className as string[] | undefined) ?? []).filter((n) => n !== "cell-num");
      if (flag === "1") names.unshift("cell-num");
      const { className: _, ...rest } = c.properties ?? {};
      c.properties = names.length ? { ...rest, className: names } : rest;
    }
  });
};

/** `base` with more steps at its end: the same array for the same steps, or every block would be drawn again. */
const extended = new WeakMap<object, Map<string, Plugins>>();
function extend(base: BlockProps["rehypePlugins"], key: string, make: () => Plugins): Plugins | undefined {
  if (!key || !base) return base as Plugins | undefined;
  let made = extended.get(base);
  if (!made) extended.set(base, (made = new Map()));
  let list = made.get(key);
  if (!list) {
    if (made.size > 1000) made.clear();
    made.set(key, (list = [...base, ...make()]));
  }
  return list;
}

// ---------------------------------------------------------------------------------------------------
// One piece of Markdown

/** literalStars, fenceMarkers and normalizeMath, with one map back to the text as received. */
export function normalize(t: string): { text: string; hasMath: boolean; toSource: ((i: number) => number) | null } {
  const s = literalStars(t);
  const f = fenceMarkers(s.text);
  const m = normalizeMath(f.text);
  if (f.inserted.length === 0 && s.inserted.length === 0) return m;
  // Position in a fixed text → in the one before: minus what was inserted before it.
  const minus = (ins: readonly number[], i: number) => {
    let n = 0;
    while (n < ins.length && ins[n]! < i) n++;
    return i - n;
  };
  const back = (i: number) => minus(s.inserted, minus(f.inserted, i));
  const toMath = m.toSource;
  return { ...m, toSource: toMath ? (i: number) => back(toMath(i)) : back };
}

// The end of the text may be unfinished ("**bold", "[a link"): Streamdown's repair completes it. But no completing of an
// unclosed $$: smooth streaming waits for the closing one instead (lib/math mathHold), and one that's never closed stays text.
const REPAIR = { katex: false } as const;
/** Finished parts: only what doesn't depend on the end ("20~25" isn't struck through). */
const TIDY = { ...REPAIR, bold: false, boldItalic: false, italic: false, inlineCode: false, strikethrough: false, links: false, images: false, htmlTags: false, setextHeadings: false } as const;

/** A code fence is still open at the end (as Streamdown looks for it). */
function fenceOpen(block: string): boolean {
  if (!block.includes("```") && !block.includes("~~~")) return false;
  let open = "";
  for (const line of block.split("\n")) {
    const run = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!run) continue;
    if (!open) open = run;
    else if (run[0] === open[0] && run.length >= open.length) open = "";
  }
  return open !== "";
}

const LABEL = /\[((?:[^[\]\\]|\\.)+)\]/g;
/** The link definitions this text uses, to put after it. */
function linksIn(text: string, links: ReadonlyMap<string, string>): string {
  if (links.size === 0 || !text.includes("[")) return "";
  const used = new Set<string>();
  for (const m of text.matchAll(LABEL)) {
    const def = links.get(labelOf(m[1]!));
    if (def) used.add(def);
  }
  return used.size ? `\n\n${[...used].join("\n")}` : "";
}

type Role = "md" | "one" | "first" | "next";

interface MarkdownProps {
  piece: Piece;
  /** md: several blocks. The others are one: whole, or its first piece, or one of the next. */
  role: Role;
  /** The end of the text. */
  last: boolean;
  live: boolean;
  clock: FadeClock | null;
  shared: Shared;
  loose?: boolean;
  /** Table columns with only numbers, as "0101". */
  numbers?: string;
  /** The number of the first item, for lists that are filled in bit by bit. */
  value?: number;
}

const Markdown = memo(function Markdown({ piece, role, last, live, clock, shared, loose: isLoose = false, numbers = "", value = 0 }: MarkdownProps) {
  const { text: source, lead, start } = piece;
  const norm = useMemo(() => normalize(lead + source), [lead, source]);
  const blocks = useMemo(() => {
    const text = remend(norm.text, last ? REPAIR : TIDY);
    return role === "md" ? parseMarkdownIntoBlocks(text) : [text];
  }, [norm, last, role]);
  // KaTeX loads on demand; formulas drawn before it was there showed their source, so they're drawn anew.
  const wantsMath = norm.hasMath && !shared.math;
  useEffect(() => {
    if (wantsMath) loadMath().catch(() => {});
  }, [wantsMath]);

  const remarkPlugins = isLoose && (role === "first" || role === "next") ? extend(shared.block.remarkPlugins, "loose", () => [loose] as unknown as Plugins) : shared.block.remarkPlugins;
  let from = 0;
  return (
    <Fragment key={norm.hasMath && shared.math ? "math" : "text"}>
      {blocks.map((content, i) => {
        const at = from;
        from += content.length;
        const refs = shared.notes ? noteRefs(content, shared.notes) : null;
        const rehypePlugins = extend(shared.block.rehypePlugins, `${role === "md" || role === "one" ? "" : `${role} ${numbers} ${value}`}${refs ? ` ${refs.numbers.join()}` : ""}`, () => [
          ...(numbers && role !== "one" ? [numeric(numbers)] : []),
          ...(role === "first" ? [withRest] : role === "next" ? [unwrapped] : []),
          ...(value && role === "next" ? [numbered(value)] : []),
          ...(refs ? [numberNotes(refs.numbers)] : []),
        ] as unknown as Plugins);
        return (
          <FadeBlock
            key={i}
            {...shared.block}
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            index={i}
            content={content}
            after={linksIn(content, shared.links) + (refs?.after ?? "")}
            isIncomplete={live && i === blocks.length - 1 && fenceOpen(content)}
            shouldParseIncompleteMarkdown={false}
            shouldNormalizeHtmlIndentation={false}
            clock={clock}
            toClock={(k) => shared.offset + start + Math.max(0, (norm.toSource ? norm.toSource(at + k) : at + k) - lead.length)}
          />
        );
      })}
    </Fragment>
  );
});

// ---------------------------------------------------------------------------------------------------
// Parts

interface PartProps {
  part: Part;
  last: boolean;
  live: boolean;
  clock: FadeClock | null;
  shared: Shared;
}

/** The pieces after the first, for <md-rest>. */
const RestContext = createContext<Box<PartProps> | null>(null);

/** Pieces of a list that share a <div>, once there are more than this. */
const IN_LIST = 8;

function Rest() {
  const p = useBoxed(useContext(RestContext)!);
  const { part } = p;
  // These are drawn after the text around them, so its fades have been started already.
  useFades(p.clock, p.shared.page);
  const pieces = part.pieces.slice(1).map((piece, i) => (
    <Fragment key={piece.start}>
      {part.kind === "wall" ? " " : null}
      <Filled part={part} piece={piece} fill={p.shared.fill}>
        <PieceView {...p} piece={piece} at={i + 1} />
      </Filled>
    </Fragment>
  ));
  if (part.kind !== "list" || pieces.length < IN_LIST) return pieces;
  const out: ReactNode[] = pieces.slice(0, IN_LIST - 1);
  for (let i = IN_LIST - 1; i < pieces.length; i += IN_LIST) out.push(<div key={i} role="none">{pieces.slice(i, i + IN_LIST)}</div>);
  return out;
}

const firstNumber = (part: Part) => Number(/^ {0,3}(\d{1,9})[.)]/.exec(part.pieces[0]!.text)?.[1] ?? 1);

function PieceView({ part, piece, at, last, live, clock, shared }: PartProps & { piece: Piece; at: number }) {
  const n = part.pieces.length;
  return (
    <Markdown
      piece={piece}
      role={n === 1 ? "one" : at === 0 ? "first" : "next"}
      last={last && at === n - 1}
      live={live}
      clock={clock && shared.offset + piece.end > clock.youngFrom ? clock : null}
      shared={shared}
      loose={part.loose}
      value={shared.fill && part.kind === "list" ? firstNumber(part) + piece.items : undefined}
      numbers={n > 1 ? part.numeric?.map((x) => (x ? "1" : "0")).join("") : undefined}
    />
  );
}

/** What's inside, or empty room until it's its turn. */
function Filled({ part, piece, fill, children }: { part: Part; piece: Piece | null; fill: Fill | null; children: ReactNode }) {
  const { start, end } = piece ?? part;
  const drawn = useSyncExternalStore(fill ? fill.subscribe : noSubscribe, () => !fill || fill.has(start, end));
  return drawn ? children : <Room part={part} pieces={piece ? [piece] : part.pieces} fill={fill!} start={start} />;
}

function Room({ part, pieces, fill, start }: { part: Part; pieces: Piece[]; fill: Fill; start: number }) {
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    fill.room(start, el);
    const stop = [whenNear(el, () => fill.near(start)), whenNear(el, () => fill.now(start), 100)];
    return () => {
      stop.forEach((f) => f());
      fill.room(start, null);
    };
  }, [fill, start]);
  const inside = pieces.length < part.pieces.length;
  const setting = useSyncExternalStore(fill.subscribe, () => fill.setting);
  const height = pieces.reduce((n, p) => n + heightOf(part, p, setting), 0);
  if (inside && part.kind === "table") return <tr ref={ref} aria-hidden><td style={{ height, border: 0 }} /></tr>;
  if (inside && part.kind === "list") return <li ref={ref} aria-hidden style={{ height, listStyle: "none" }} />;
  // In a paragraph: a line break before and after.
  if (inside && part.kind === "wall") return <span ref={ref} aria-hidden style={{ display: "block", height }} />;
  return <div ref={ref} aria-hidden style={{ height }} />;
}

const samePart = (a: Part, b: Part) =>
  a === b ||
  (a.kind === b.kind && a.start === b.start && a.end === b.end && a.loose === b.loose && a.code?.closed === b.code?.closed && a.code?.text === b.code?.text && a.code?.meta === b.code?.meta &&
    a.code?.lang === b.code?.lang && a.pieces.length === b.pieces.length && a.pieces.every((p, i) => p === b.pieces[i]) && a.numeric?.join() === b.numeric?.join());

function Pieces(props: PartProps) {
  const box = useBox(props);
  return (
    <RestContext.Provider value={box}>
      <PieceView {...props} piece={props.part.pieces[0]!} at={0} />
    </RestContext.Provider>
  );
}

const PartView = memo(
  function PartView(props: PartProps) {
    const { part, last, live, clock, shared } = props;
    if (part.kind === "note") return null;
    if (part.kind === "code") {
      const { lang, meta, closed } = part.code!;
      // A space at the very end waits for what follows it, as in all other text (remend).
      const all = part.code!.text;
      const text = last && !closed && all.endsWith(" ") && !all.endsWith("  ") ? all.slice(0, -1) : all;
      return (
        <div>
          <BlockCode className={lang ? `language-${lang}` : undefined} language={lang} meta={meta} code={text} incomplete={live && last && !closed} />
        </div>
      );
    }
    if (part.kind === "md") return <Markdown piece={part.pieces[0]!} role="md" last={last} live={live && last} clock={clock} shared={shared} />;
    return <Pieces {...props} />;
  },
  (a, b) => samePart(a.part, b.part) && a.last === b.last && a.live === b.live && a.clock === b.clock && a.shared === b.shared,
);

/** `last`: the text's last part is in it. */
const Group = memo(function Group({ parts, last, live, clock, shared }: { parts: Part[]; last: boolean; live: boolean; clock: FadeClock | null; shared: Shared }) {
  return (
    <div className="md-group space-y-4">
      {parts.map((part, i) => <Fading key={part.start} part={part} last={last && i === parts.length - 1} live={live && last && i === parts.length - 1} clock={clock} shared={shared} />)}
    </div>
  );
});

/** Only parts with letters that still fade hear from the clock. */
function Fading(props: PartProps) {
  const { clock, part, shared } = props;
  const end = shared.offset + part.end;
  const young = useSyncExternalStore(clock ? clock.subscribe : noSubscribe, () => !!clock && clock.youngFrom < end);
  return (
    <Filled part={part} piece={null} fill={shared.fill}>
      <PartView {...props} clock={young ? clock : null} />
    </Filled>
  );
}

/** Streamdown's BlockComponent: the only "block" it knows of. */
export function Segments({ components, rehypePlugins, remarkPlugins }: BlockProps) {
  const { groups, definitions, clock, offset, live, math, fill, page } = useBoxed(useContext(SegmentsContext)!);
  useFades(clock, page);
  const block = useMemo(() => ({ components: { ...components, "md-rest": Rest } as BlockProps["components"], rehypePlugins, remarkPlugins }), [components, rehypePlugins, remarkPlugins]);
  const links = useMemo(() => new Map([...definitions].filter(([, def]) => def)), [definitions]);
  const hasNotes = definitions.size > links.size;
  const notes = hasNotes ? notesOf(groups) : null;
  const sameNotes = useMemo(() => notes, [notes?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const shared = useMemo<Shared>(() => ({ block, offset, math, links, notes: sameNotes, fill, page }), [block, offset, math, links, sameNotes, fill, page]);
  const out: ReactNode[] = groups.map((parts, i) => {
    const last = i === groups.length - 1;
    // Letters only get older: a group behind the fading ones is done with the clock.
    const fades = !!clock && offset + parts[parts.length - 1]!.end > clock.youngFrom;
    return <Group key={i} parts={parts} last={last} live={live} clock={last || fades ? clock : null} shared={shared} />;
  });
  if (notes) out.push(<div key="notes" className="md-group space-y-4"><FadeBlock {...block} rehypePlugins={extend(rehypePlugins, "notes", () => [numberNotes(null)] as unknown as Plugins)} index={0} content={remend(notes.section, REPAIR)} after={linksIn(notes.section, links)} isIncomplete={false} shouldParseIncompleteMarkdown={false} shouldNormalizeHtmlIndentation={false} clock={null} toClock={(i) => i} /></div>);
  return out;
}
