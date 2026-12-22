// Code blocks in replies. The same box as Streamdown's (its container and header, the same markup inside), but a long
// block doesn't slow the page down:
// - its lines are drawn in pieces of LINES, and only pieces whose lines or colours changed are drawn again;
// - pieces that are out of sight aren't laid out or painted (content-visibility; their height is known, code doesn't
//   wrap). The first piece has no element of its own, so a short block is exactly what it was;
// - in a block that is long from the start, pieces are one plain text each until the reader comes near;
// - colours come a stretch at a time. Until then the text is plain.
// It stays one block: one header, one Copy with everything, one selection.

import { CodeBlockCopy } from "@/components/CopyCode";
import { codePlugin } from "@/lib/code-plugin";
import { continues } from "@/lib/continues";
import { whenNear } from "@/lib/fill";
import { later } from "@/lib/later";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, isValidElement } from "react";
import { CodeBlockContainer, CodeBlockHeader, defaultComponents, useIsCodeFenceIncomplete, type HighlightResult, type HighlightToken } from "streamdown/core";

type Row = readonly HighlightToken[];
type Language = Parameters<typeof codePlugin.highlight>[0]["language"];

/** Lines per piece. Line heights are in 64ths of a pixel, so 64 of them end on a whole one: a piece in between would be
 * painted up to half a pixel off. */
const LINES = 64;
/** Code longer than this is coloured in steps of about this many characters. */
const COLOR_STEP = 1500;

/** Letters written since the last colouring are at most this many (lib/smooth-config hardLagChars). */
const NEWEST = 1000;

const LINE = "block";
const NUMBERED =
  "block before:content-[counter(line)] before:inline-block before:[counter-increment:line] before:w-6 before:mr-4 before:text-[13px] before:text-right before:text-muted-foreground/50 before:font-mono before:select-none";
const TOKEN = "text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))]";
const TOKEN_BG = `${TOKEN} bg-[var(--sdm-tbg)] dark:bg-[var(--shiki-dark-bg,var(--sdm-tbg))]`;

/** A line with its number is a bit higher than its letters need: the number's are 13 px. (Measured.) */
const NUMBERED_LINE = 20.796875;

const plainRow = (text: string): Row => [{ content: text, color: "inherit", bgColor: "transparent" }];
/** The lines without colours. While code is written, the ones that are there already stay the same objects. */
function usePlain(code: string, live: boolean): () => readonly Row[] {
  const last = useRef<{ code: string; rows: Row[] }>({ code: "", rows: [plainRow("")] });
  return () => {
    const l = last.current;
    if (l.code === code) return l.rows;
    const keep = grown(code, l.code, live) ? l.rows.length - 1 : 0;
    const from = keep ? l.code.lastIndexOf("\n") + 1 : 0;
    const rows = [...l.rows.slice(0, keep), ...code.slice(from).split("\n").map(plainRow)];
    last.current = { code, rows };
    return rows;
  };
}

const isEmpty = (row: Row) => row.length === 0 || (row.length === 1 && row[0]!.content === "");

function Token({ t }: { t: HighlightToken }) {
  const style: Record<string, string> = {};
  let bg = !!t.bgColor;
  if (t.color) style["--sdm-c"] = t.color;
  if (t.bgColor) style["--sdm-tbg"] = t.bgColor;
  for (const [k, v] of Object.entries(t.htmlStyle ?? {})) {
    if (k === "color") style["--sdm-c"] = v;
    else if (k === "background-color") {
      style["--sdm-tbg"] = v;
      bg = true;
    } else style[k] = v;
  }
  return <span className={bg ? TOKEN_BG : TOKEN} style={style as CSSProperties} {...t.htmlAttrs}>{t.content}</span>;
}

interface LinesProps {
  rows: readonly Row[];
  numbers: boolean;
  /** This piece's first line, from 0; and the number of the block's first line. */
  from: number;
  first: number;
  /** Not on the screen when the block appears. */
  far: boolean;
}

const Lines = memo(
  function Lines({ rows, numbers, from, first, far }: LinesProps) {
    const [drawn, setDrawn] = useState(!far);
    const near = useCallback((el: HTMLElement | null) => (el && !drawn ? whenNear(el, () => setDrawn(true)) : undefined), [drawn]);
    const lines = !drawn ? rows.map((r) => r.map((t) => t.content).join("")).join("\n") : rows.map((row, i) => (
      <span key={i} className={numbers ? NUMBERED : LINE} style={numbers && from > 0 && i === 0 ? { counterReset: `line ${first - 1 + from}` } : undefined}>
        {isEmpty(row) ? "\n" : row.map((t, k) => <Token key={k} t={t} />)}
      </span>
    ));
    if (from === 0) return lines;
    // Skipped content keeps to itself, its line numbers too: its first line sets where they start.
    const width = Math.max(...rows.map((r) => r.reduce((n, t) => n + t.content.length, 0))) + (numbers ? 6 : 0);
    const style = { containIntrinsicSize: `auto ${width}ch auto ${numbers ? `${rows.length * NUMBERED_LINE}px` : `${rows.length}lh`}`, ...(numbers && !drawn ? { lineHeight: `${NUMBERED_LINE}px` } : {}) };
    return <span ref={near} className="code-piece" style={style}>{lines}</span>;
  },
  (a, b) => a.numbers === b.numbers && a.from === b.from && a.first === b.first && a.rows.length === b.rows.length && a.rows.every((r, i) => r === b.rows[i]),
);

const grown = (code: string, old: string, live: boolean) => (live ? continues(code, old) : code.startsWith(old));

/** The lines with their colours, as far as they're known. */
function useRows(code: string, language: string, incomplete: boolean): { rows: readonly Row[]; look: HighlightResult | null } {
  const [done, setDone] = useState<{ code: string; result: HighlightResult } | null>(null);
  const known = useRef<typeof done>(null);
  known.current = done;
  useEffect(() => {
    let live = true;
    const paint = (part: string, open: boolean, then?: () => void) => {
      const got = (result: HighlightResult) => {
        if (!live) return;
        setDone({ code: part, result });
        then?.();
      };
      const now = codePlugin.highlight({ code: part, language: language as Language, isIncomplete: open, themes: codePlugin.getThemes() }, got);
      if (now) got(now);
    };
    const from = known.current && grown(code, known.current.code, incomplete) ? known.current.code.length : 0;
    if (code.length - from <= COLOR_STEP * 1.5) {
      paint(code, incomplete);
      return () => void (live = false);
    }
    // A stretch at a time: the highlighter goes on from what it has already read.
    let at = from;
    let busy = false;
    const stop = later(() => {
      if (busy) return null;
      let to = code.indexOf("\n", at + COLOR_STEP) + 1;
      if (to === 0 || code.length - to <= NEWEST) to = code.length;
      at = to;
      busy = true;
      paint(code.slice(0, to), incomplete || to < code.length, () => void (busy = false));
      return to < code.length ? null : false;
    });
    return () => {
      live = false;
      stop();
    };
  }, [code, language, incomplete]);

  const fits = done && grown(code, done.code, incomplete) ? done : null;
  // The newest letters wait for their colours (the next moment); a longer stretch shows plain until it's its turn.
  const waits = fits && code.length - fits.code.length <= NEWEST;
  const plain = usePlain(code, incomplete);
  if (!fits) return { rows: plain(), look: null };
  const rows = fits.result.tokens as Row[];
  return { rows: waits ? rows : [...rows.slice(0, -1), ...plain().slice(rows.length - 1)], look: fits.result };
}

function lookOf(r: HighlightResult | null): CSSProperties {
  const style: Record<string, string> = { "--sdm-bg": r?.bg ?? "transparent", "--sdm-fg": r?.fg ?? "inherit" };
  if (r?.rootStyle) {
    for (const part of r.rootStyle.split(";")) {
      const at = part.indexOf(":");
      if (at > 0 && part.slice(at + 1).trim()) style[part.slice(0, at).trim()] = part.slice(at + 1).trim();
    }
  }
  return style as CSSProperties;
}

export interface CodeViewProps {
  code: string;
  language: string;
  className?: string;
  incomplete: boolean;
  numbers: boolean;
  first: number;
  children?: ReactNode;
}

export function CodeView({ code: whole, language, className, incomplete, numbers, first, children, ...rest }: CodeViewProps & HTMLAttributes<HTMLDivElement>) {
  const code = useMemo(() => {
    let end = whole.length;
    while (whole[end - 1] === "\n") end--;
    return whole.slice(0, end);
  }, [whole]);
  const { rows, look } = useRows(code, language, incomplete);
  const pieces: ReactNode[] = [];
  // Its first and its last lines are what a reader may see at once.
  const [until] = useState(rows.length - 3 * LINES);
  for (let from = 0, to = 0; from < rows.length; from = to) {
    // Not after an empty line: at the end of an element it would be lost when the code is selected and copied.
    for (to = from + LINES; to < rows.length && isEmpty(rows[to - 1]!); ) to += LINES;
    const part = rows.slice(from, to);
    pieces.push(<Lines key={from} rows={part} numbers={numbers} from={from} first={first} far={from >= 2 * LINES && from < until} />);
  }
  const cls = className ? `${className} ` : "";
  return (
    <CodeBlockContainer dir="ltr" isIncomplete={incomplete} language={language} style={{ containIntrinsicSize: `auto 200px auto ${Math.round(rows.length * NUMBERED_LINE + 46)}px` }}>
      <CodeBlockHeader language={language} />
      {children ? (
        <div className="pointer-events-none absolute top-2 right-2 z-10 flex items-center">
          <div className="pointer-events-auto flex shrink-0 items-center gap-2 rounded-md border border-sidebar bg-sidebar/80 px-1.5 py-1 supports-[backdrop-filter]:bg-sidebar/70 supports-[backdrop-filter]:backdrop-blur" data-streamdown="code-block-actions">
            {children}
          </div>
        </div>
      ) : null}
      <div className={`${cls}overflow-y-auto overflow-x-auto rounded-md border border-border bg-background p-4 text-sm`} data-language={language} data-streamdown="code-block-body" {...rest}>
        <pre className={`${cls}bg-[var(--sdm-bg,inherit)] dark:bg-[var(--shiki-dark-bg,var(--sdm-bg,inherit))]`} style={lookOf(look)}>
          <code className={numbers ? "[counter-increment:line_0] [counter-reset:line]" : undefined} style={numbers && first > 1 ? { counterReset: `line ${first - 1}` } : undefined}>
            {pieces}
          </code>
        </pre>
      </div>
    </CodeBlockContainer>
  );
}

// ---------------------------------------------------------------------------------------------------

type CodeProps = HTMLAttributes<HTMLElement> & { node?: { properties?: { metastring?: string } }; children?: ReactNode };
const DefaultCode = defaultComponents.code as (p: CodeProps) => ReactNode;

/** The code text of a fenced block, as Streamdown takes it (a string, or a string inside one element). */
function codeOf(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (isValidElement<{ children?: unknown }>(children) && typeof children.props.children === "string") return children.props.children;
  return "";
}

/** A fenced block, with our copy button in its header (none while the fence is still open). */
export function BlockCode({ language, meta, code, incomplete, className, ...rest }: { language: string; meta: string; code: string; incomplete: boolean; className?: string }) {
  const start = Number.parseInt(meta.match(/startLine=(\d+)/)?.[1] ?? "", 10);
  return (
    <CodeView className={className} code={code} language={language} incomplete={incomplete} numbers={!/\bnoLineNumbers\b/.test(meta)} first={start >= 1 ? start : 1} {...rest}>
      {/* What the block shows: without the final newline(s). */}
      {incomplete ? null : <CodeBlockCopy code={code.replace(/\n+$/, "")} />}
    </CodeView>
  );
}

/** Streamdown's component for code, inline or fenced. */
export function MarkdownCode({ node, className, children, ...rest }: CodeProps) {
  const incomplete = useIsCodeFenceIncomplete();
  // Inline code: focusable, so the floating copy button (CopyCode) can be reached with the keyboard.
  if (!("data-block" in rest)) return <DefaultCode node={node} className={className} {...rest} tabIndex={0}>{children}</DefaultCode>;
  const { "data-block": _, ...props } = rest as Record<string, unknown>;
  return <BlockCode className={className} language={className?.match(/language-(\S+)/)?.[1] ?? ""} meta={node?.properties?.metastring ?? ""} code={codeOf(children)} incomplete={incomplete} {...props} />;
}
