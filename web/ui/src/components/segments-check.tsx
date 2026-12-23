// The proof that cutting a text into parts (lib/split, Segments) changes nothing: every text is drawn twice, by
// MessageResponse and by Streamdown in one go with the same settings, as it was before there were parts. The HTML has to
// be the same, for the finished text and at every point while it's written. Not counted as a difference:
// - the elements around parts (.md-group), items of long lists (div role=none) and pieces of long code (.code-piece),
//   and the guessed heights of what's out of sight;
// - line breaks between top-level blocks, which show nothing;
// - while it's written: the Copy buttons of code blocks. In one go, a list with an open fence at its end had none on any
//   of its blocks; in parts, only the open one waits for its button. And which columns of a table are numbers: in
//   parts, a cell doesn't count before it's complete.

import { beforeAll, describe, expect, mock, test } from "bun:test";
import * as React from "react";
import { type ComponentProps, type HTMLAttributes, isValidElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { LONG_KINDS, longText } from "../../../dev/long-samples.ts";
import { SAMPLES } from "../../../dev/samples.ts";
import { FILE_PLANS } from "../../../dev/file-samples.ts";
import { parseAnswer } from "../widgets/parse.ts";
import { TRICKY } from "../lib/tricky.ts";

type M = typeof import("./ai-elements/message");
type S = typeof import("streamdown/core");
let m: M;
let sd: S;
let normalize: typeof import("./Segments").normalize;
let codePlugin: typeof import("@/lib/code-plugin").codePlugin;
let CodeBlockCopy: typeof import("./CopyCode").CodeBlockCopy;
let SourceGroup: typeof import("./SourceChip").SourceGroup;
let TooltipProvider: typeof import("@/components/ui/tooltip").TooltipProvider;
let math: typeof import("@/lib/math-loader");

beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const quiet = { matches: false, addEventListener() {}, removeEventListener() {} };
  g.window ??= Object.assign(new EventTarget(), { matchMedia: () => quiet });
  g.matchMedia ??= () => quiet;
  g.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
  void mock.module("react", () => ({ ...React, default: React, useSyncExternalStore: (_: unknown, get: () => unknown) => get() }));
  m = await import("./ai-elements/message");
  sd = await import("streamdown/core");
  ({ normalize } = await import("./Segments"));
  ({ codePlugin } = await import("@/lib/code-plugin"));
  ({ CodeBlockCopy } = await import("./CopyCode"));
  ({ SourceGroup } = await import("./SourceChip"));
  ({ TooltipProvider } = await import("@/components/ui/tooltip"));
  math = await import("@/lib/math-loader");
  await math.loadMath();
  (await import("@/lib/fill")).filling.off = true;
  // Streamdown loads the inside of its code blocks later.
  html(<Whole live={false}>{"```ts\nx\n```"}</Whole>);
  await Bun.sleep(500);
});

// ---- as it was before ----

type CodeProps = HTMLAttributes<HTMLElement> & { node?: { properties?: { metastring?: string } }; children?: ReactNode };
function WholeCode({ node, className, children, ...rest }: CodeProps) {
  const incomplete = sd.useIsCodeFenceIncomplete();
  if (!("data-block" in rest)) {
    const Default = sd.defaultComponents.code as (p: CodeProps) => ReactNode;
    return <Default node={node} className={className} {...rest} tabIndex={0}>{children}</Default>;
  }
  const meta = node?.properties?.metastring;
  const start = Number.parseInt(meta?.match(/startLine=(\d+)/)?.[1] ?? "", 10);
  const code = typeof children === "string" ? children : isValidElement<{ children?: string }>(children) ? (children.props.children ?? "") : "";
  return (
    <sd.CodeBlock className={className} code={code} language={className?.match(/language-(\S+)/)?.[1] ?? ""} isIncomplete={incomplete} lineNumbers={!(meta && /\bnoLineNumbers\b/.test(meta))} startLine={start >= 1 ? start : undefined}>
      {incomplete ? null : <CodeBlockCopy code={code.replace(/\n+$/, "")} />}
    </sd.CodeBlock>
  );
}

function Whole({ children, live }: { children: string; live: boolean }) {
  const components = { code: WholeCode, "source-group": SourceGroup } as ComponentProps<S["Streamdown"]>["components"];
  return (
    <div className="contents">
      <sd.Streamdown
        className="markdown size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
        plugins={{ code: codePlugin, math: math.mathRenderer()!.mathPlugin }}
        rehypePlugins={m.hardenedRehypePlugins}
        controls={false}
        linkSafety={{ enabled: true, renderModal: () => null }}
        components={components}
        remend={{ katex: false }}
        isAnimating={live}
      >
        {normalize(children).text}
      </sd.Streamdown>
    </div>
  );
}

// ---- comparing ----

const VOID = new Set(["br", "hr", "img", "input", "wbr", "col"]);
/** The page's elements and text, one per line. */
function outline(html: string, live: boolean): string[] {
  const out: string[] = [];
  const open: Array<string | null> = [];
  if (live) html = html.replace(/ cell-num\b/g, "").replace(/ data-incomplete="true"/g, "").replace(/<div class="pointer-events-none absolute top-2 right-2[^>]*><div[^>]*>.*?<\/div><\/div>/gs, "");
  const add = (text: string) => {
    if (!text) return;
    // Between blocks at the top: two wrappers, so depth 2.
    if (open.filter((x) => x !== null).length <= 2 && !text.trim()) return;
    const last = out.length - 1;
    if (last >= 0 && out[last]!.startsWith("\"")) out[last] += text;
    else out.push(`"${text}`);
  };
  for (const [part] of html.replace(/<!--.*?-->/g, "").matchAll(/<\/?[a-z][^>]*>|[^<]+|</gi)) {
    if (part[0] !== "<" || part === "<") {
      add(part);
      continue;
    }
    const name = /^<\/?([a-z][\w-]*)/i.exec(part)![1]!;
    if (part[1] === "/") {
      const tag = open.pop();
      if (tag) out.push(`</${tag}>`);
      continue;
    }
    if (/class="code-piece"|class="md-group|^<div role="none"/.test(part)) {
      open.push(null);
      continue;
    }
    out.push(part.replace(/contain-intrinsic-size:[^;"]*/, "contain-intrinsic-size:x").replace(/;?max-height:400px/, "").replace(/(class="block before:[^"]*") style="counter-reset:line \d+"/, "$1").replace(/ style=""/, "").replace(/ id="[^"]*"| aria-(?:controls|describedby)="[^"]*"/g, ""));
    if (!VOID.has(name) && !part.endsWith("/>")) open.push(name);
  }
  return out.filter((l) => l !== '"');
}

const html = (node: ReactNode) => renderToString(<TooltipProvider>{node}</TooltipProvider>);
const parts = (t: string, live: boolean) => outline(html(<m.MessageResponse isAnimating={live}>{t}</m.MessageResponse>), live);
const whole = (t: string, live: boolean) => outline(html(<Whole live={live}>{t}</Whole>), live);

let compared = 0;
function same(t: string, live: boolean, about: string) {
  compared++;
  const a = parts(t, live);
  const b = whole(t, live);
  if (a.join("\n") === b.join("\n")) return;
  const at = a.findIndex((x, i) => x !== b[i]);
  const from = Math.max(0, at - 4);
  throw new Error(`${about}: not the same.\n--- the text's end:\n${JSON.stringify(t.slice(-160))}\n--- parts:\n${a.slice(from, at + 6).join("\n").slice(0, 1500)}\n--- whole:\n${b.slice(from, at + 6).join("\n").slice(0, 1500)}`);
}

/** The Markdown of an answer: what's between its widgets. */
const markdown = (name: string, t: string): Array<[string, string]> => parseAnswer(t, true).flatMap((s, i): Array<[string, string]> => (s.kind === "md" && s.text.trim() ? [[i ? `${name} (${i})` : name, s.text]] : []));
const texts: Array<[string, string]> = [
  ...Object.entries(TRICKY),
  ...SAMPLES.filter((s) => s.answer).flatMap((s) => markdown(s.key, s.answer)),
  ...FILE_PLANS.filter((p) => p.answer).map((p): [string, string] => [p.key, p.answer]),
  ...LONG_KINDS.map((k): [string, string] => [`long ${k}`, longText(k, 9000)]),
];

describe("done", () => {
  for (const [name, t] of texts) test(name, () => same(t, false, name), 60_000);
});

describe("while it's written", () => {
  let seed = 11;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (const [name, t] of texts) {
    test(name, () => {
      // Short tricky texts at every letter, the others at random places.
      const every = name in TRICKY && t.length < 1200;
      const steps = every ? t.length : Math.min(60, Math.ceil(t.length / 25));
      for (let i = 1; i <= steps; i++) {
        const at = every ? i : Math.floor(random() * t.length);
        // Never shown (lib/smooth safeCut waits): "-" alone on the last line, maybe a list soon; "```[S", a citation; "[^1", a footnote.
        if (!/\[\^?[^\]\n]*$|(^|\n) {0,3}(-{1,2} ?|={1,2} ?|`{3,} ?\[[^\]\n]*\]?)$/.test(t.slice(0, at))) same(t.slice(0, at), true, `${name} at ${at}`);
      }
    }, 120_000);
  }
});

test("only the open block waits for its Copy button", () => {
  const draw = (t: string) => html(<m.MessageResponse isAnimating>{t}</m.MessageResponse>);
  const count = (h: string) => [h.match(/data-incomplete="true"/g)?.length ?? 0, h.match(/data-copy-button/g)?.length ?? 0];
  expect(count(draw("```ts\na\n```\n\nText\n\n```ts\nb"))).toEqual([1, 1]);
  expect(count(draw("```ts\na\n```\n\n~~~\nb\n~~~\n"))).toEqual([0, 2]);
});

test("the lines of long code are numbered in one go", () => {
  const h = html(<m.MessageResponse>{`\`\`\`ts startLine=5\n${Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n")}\n\`\`\``}</m.MessageResponse>);
  // Each piece says where its numbers start: at the line it begins with, 64 a piece.
  expect([...h.matchAll(/style="counter-reset:line (\d+)"/g)].map((x) => Number(x[1]))).toEqual([4, 68, 132, 196]);
});

// Found in real thoughts: where the parts differ from the whole on purpose. The repair for an unfinished end looked at the
// whole text, so something odd far above changed what the end looks like.
test("something odd far above doesn't change the end", () => {
  const long = `${"Some words to begin with, and then some more of them. ".repeat(32)}\n`;
  const draw = (t: string, live: boolean) => parts(t, live).join("");
  // "x<max" isn't a tag that is still being written: nothing after it may be hidden.
  const code = `${long}if x<max:\n  go(x,1)\nif x<min-1.1 go(x,-1)\n${"and on it goes, line by line ".repeat(20)}`;
  expect(draw(`${code}\n\nmore`, true)).toContain("go(x,-1)");
  // A star that opens nothing stays a star.
  expect(draw(`${long}\n]*x`, false)).not.toContain("<em>");
});

test("how many drawings were compared", () => {
  console.log("compared", compared);
  expect(compared).toBeGreaterThan(5000);
});
