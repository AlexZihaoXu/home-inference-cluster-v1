// Copied from vercel/ai-elements@3f8282d packages/elements/src/message.tsx
// (registry sha256 db7d416e1515b8e3…, Apache-2.0, see ./LICENSE).
// Changes (safety review F2/F4): Streamdown from "streamdown/core" (no raw HTML), only the code plugin,
// hardened rehype plugins (no remote images, http(s)/mailto links only), link-safety dialog on, and no
// copy/download controls. MessageAction, the MessageBranch* parts (our versions come from the server)
// and MessageToolbar were removed; the `ai` UIMessage type is replaced by a local role type.
// INF-1 smooth streaming: MessageResponse takes a `fade` source and renders blocks through FadeBlock.
// INF-1 r9: math. Formulas are rewritten into one form (lib/math normalizeMath); the parser and KaTeX
// load on demand (lib/math-loader) and render through lib/rehype-math.
// INF-1 r10: our own copy button on code blocks (works on plain HTTP; inline code gets the floating one
// in ../CopyCode), inline code is focusable, and our own link dialog (../LinkDialog).

import { CodeBlockCopy } from "@/components/CopyCode";
import { FadeBlock, FadeContext, type FadeContextValue, type FadeSource } from "@/components/FadeBlock";
import { LinkDialogRequest } from "@/components/LinkDialog";
import { SourceGroup } from "@/components/SourceChip";
import { citeMarkers, fenceMarkers } from "@/lib/citations";
import { literalStars } from "@/lib/literal-stars";
import { normalizeMath } from "@/lib/math";
import { loadMath, mathRenderer, subscribeMath } from "@/lib/math-loader";
import { tableCells } from "@/lib/table-cells";
import { animateLetters } from "@/lib/smooth";
import { cn } from "@/lib/utils";
import { createCodePlugin } from "@streamdown/code";
import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import { isValidElement, memo, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { CodeBlock, defaultComponents, defaultRehypePlugins, Streamdown, useIsCodeFenceIncomplete } from "streamdown/core";

export type MessageRole = "user" | "assistant";

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: MessageRole;
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      "group flex w-full flex-col gap-2",
      from === "user" ? "is-user ml-auto items-end" : "is-assistant",
      className,
    )}
    {...props}
  />
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({ children, className, ...props }: MessageContentProps) => (
  <div
    className={cn(
      "flex min-w-0 max-w-full flex-col gap-2 text-content",
      "group-[.is-user]:w-fit group-[.is-user]:max-w-[min(70ch,85%)] group-[.is-user]:rounded-[23px] group-[.is-user]:bg-bubble group-[.is-user]:px-4 group-[.is-user]:py-[10px] group-[.is-user]:leading-[26px] group-[.is-user]:text-foreground",
      "group-[.is-assistant]:w-full group-[.is-assistant]:text-foreground",
      className,
    )}
    {...props}
  >
    {children}
  </div>
);

export type MessageActionsProps = ComponentProps<"div">;

export const MessageActions = ({ className, children, ...props }: MessageActionsProps) => (
  <div className={cn("flex items-center gap-1", className)} {...props}>
    {children}
  </div>
);

// --- Hardened Markdown (safety review F2) ---

const hardenEntry = defaultRehypePlugins.harden;
const hardenFn = Array.isArray(hardenEntry) ? hardenEntry[0] : hardenEntry;

/** sanitize (GitHub schema) → harden with: no images from model output, only http(s)/mailto links. */
export const hardenedRehypePlugins = [
  ...Object.entries(defaultRehypePlugins)
    .filter(([name]) => name !== "harden")
    .map(([, plugin]) => plugin),
  [
    hardenFn,
    {
      // No image matches an empty list: every image is replaced by "[Image blocked]".
      allowedImagePrefixes: [],
      // "*" = any host. rehype-harden refuses protocol-only prefixes such as "https://" (fail-closed:
      // every link was blocked) and would need a defaultOrigin for them. http(s) are always allowed;
      // javascript:, data:, vbscript:, file:, tel: … are blocked; mailto is added here. Checked against
      // rehype-harden itself (INF-1 log, 2026-12-21).
      allowedLinkPrefixes: ["*"],
      allowedProtocols: ["mailto"],
      allowDataImages: false,
    },
  ],
  tableCells,
  citeMarkers,
] as ComponentProps<typeof Streamdown>["rehypePlugins"];

// The -default themes: every code token is >= 4.5:1 on the code background, unlike github-light (#e36209 at
// 3.5:1). Measured against the theme files (INF-1 log). Each token carries both colours, and Streamdown
// picks with `dark:`, so switching the mode needs no new highlighting.
const code = createCodePlugin({ themes: ["github-light-default", "github-dark-default"] });
const plainPlugins = { code };
// With math once KaTeX and the math parser are loaded (lib/math-loader, lib/katex-render).
let mathPlugins: { code: typeof code; math: NonNullable<ReturnType<typeof mathRenderer>>["mathPlugin"] } | null = null;
const currentPlugins = () => {
  const r = mathRenderer();
  if (!r) return plainPlugins;
  mathPlugins ??= { code, math: r.mathPlugin };
  return mathPlugins;
};
// No completing of an unclosed $$ while streaming: smooth streaming waits for the closing one instead
// (lib/math mathHold), and a $$ that's never closed stays text.
const remendOptions = { katex: false };

/** literalStars, fenceMarkers and normalizeMath, with one map back to the text as received. */
function normalizeAnswer(t: string) {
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

export type MessageResponseProps = ComponentProps<typeof Streamdown> & {
  /** Fade in the newest letters (smooth streaming); null for text that doesn't animate. */
  fade?: FadeSource | null;
};

// Our dialog, shown by one LinkDialogHost (App) so it outlives the link (LinkDialog).
const linkSafety = { enabled: true, renderModal: (p: ComponentProps<typeof LinkDialogRequest>) => <LinkDialogRequest {...p} /> };

type CodeProps = HTMLAttributes<HTMLElement> & { node?: { properties?: { metastring?: string } }; children?: ReactNode };
const DefaultCode = defaultComponents.code as (p: CodeProps) => ReactNode;

/** The code text of a fenced block, as Streamdown takes it (a string, or a string inside one element). */
function codeOf(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (isValidElement<{ children?: unknown }>(children) && typeof children.props.children === "string") return children.props.children;
  return "";
}

/** Streamdown's code, with our copy button in a block's header (none while the fence is still open). */
function BlockCode({ node, className, children, ...rest }: CodeProps) {
  const incomplete = useIsCodeFenceIncomplete();
  const language = className?.match(/language-(\S+)/)?.[1] ?? "";
  const meta = node?.properties?.metastring;
  const start = Number.parseInt(meta?.match(/startLine=(\d+)/)?.[1] ?? "", 10);
  const code = codeOf(children);
  delete (rest as Record<string, unknown>)["data-block"];
  return (
    <CodeBlock
      className={className}
      code={code}
      language={language}
      isIncomplete={incomplete}
      lineNumbers={!(meta && /\bnoLineNumbers\b/.test(meta))}
      startLine={start >= 1 ? start : undefined}
      {...rest}
    >
      {/* What the block shows: without the final newline(s) Streamdown drops for display. */}
      {incomplete ? null : <CodeBlockCopy code={code.replace(/\n+$/, "")} />}
    </CodeBlock>
  );
}

function MarkdownCode(props: CodeProps) {
  if ("data-block" in props) return <BlockCode {...props} />;
  // Inline code: focusable, so the floating copy button (CopyCode) can be reached with the keyboard.
  return <DefaultCode {...props} tabIndex={0} />;
}
// Citations: the model's markers ("[S3]", lib/citations citeMarkers), shown as source chips (SourceChip).
const markdownComponents = { code: MarkdownCode, "source-group": SourceGroup } as ComponentProps<typeof Streamdown>["components"];

export const MessageResponse = memo(
  ({ className, fade = null, children, ...props }: MessageResponseProps) => {
    // Formulas into the parser's one form; toSource maps positions back for the fade.
    // A citation marker right after a closing fence goes to its own line first (lib/citations fenceMarkers).
    const norm = useMemo(() => (typeof children === "string" ? normalizeAnswer(children) : null), [children]);
    const toSource = norm?.toSource ?? null;
    // KaTeX loads on demand; if this rendered before it was there (formulas showed their source),
    // render again once it is (a new key: Streamdown's blocks are memoized by their text).
    const hasMath = !!norm?.hasMath;
    const plugins = useSyncExternalStore(subscribeMath, currentPlugins);
    const mathReady = plugins !== plainPlugins;
    useEffect(() => {
      if (hasMath && !mathReady) loadMath().catch(() => {});
    }, [hasMath, mathReady]);
    // Stable per clock, offset and mapping: a new context value would re-render every block.
    const clock = fade?.clock ?? null;
    const offset = fade?.offset ?? 0;
    const value = useMemo<FadeContextValue | null>(
      () => (clock ? { clock, offset, lengths: [], toSource } : null),
      [clock, offset, toSource],
    );
    // After each render, start the fade of letters that just got their element.
    const box = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      const md = box.current?.firstElementChild;
      if (clock && md) animateLetters(md, clock);
    });
    // The wrapper, provider and FadeBlock are always there, so a reply that stops animating isn't
    // remounted. The wrapper takes no box (display: contents).
    return (
      <div ref={box} className="contents">
        <FadeContext.Provider value={value}>
          <Streamdown
            key={hasMath && mathReady ? "math" : "text"}
            className={cn("markdown size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}
            plugins={plugins}
            rehypePlugins={hardenedRehypePlugins}
            controls={false}
            linkSafety={linkSafety}
            components={markdownComponents}
            remend={remendOptions}
            BlockComponent={FadeBlock}
            {...props}
          >
            {norm ? norm.text : children}
          </Streamdown>
        </FadeContext.Provider>
      </div>
    );
  },
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children &&
    nextProps.isAnimating === prevProps.isAnimating &&
    prevProps.fade?.clock === nextProps.fade?.clock &&
    prevProps.fade?.offset === nextProps.fade?.offset,
);

MessageResponse.displayName = "MessageResponse";
