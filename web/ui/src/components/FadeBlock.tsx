// Per-letter fade for Streamdown (INF-1 smooth streaming). Streamdown renders Markdown as blocks
// (paragraphs, lists, tables, code) and re-renders only a block whose source changed. FadeBlock wraps
// its Block: while a block holds letters that are still fading, it adds a rehype step that puts those
// letters in elements, one per group that appeared together (<sd-123 class="sd-fade">, keyed by the
// first letter's index), which
// MessageResponse then fades in (animateLetters). When the block's last letter is done, it renders once
// more without the step (plain text again). Blocks without fading letters stay memoized, so a long
// answer costs no more per frame than its last block, and the fade itself needs no React work.

import { FadeClock, wrapYoungText } from "@/lib/smooth";
import { createContext, useContext, useRef, useSyncExternalStore } from "react";
import { Block, type BlockProps } from "streamdown/core";

export interface FadeSource {
  clock: FadeClock;
  /** Index of this Markdown's first character in the clock's text (answers split at tool steps). */
  offset: number;
}

/** FadeSource plus the lengths of the blocks rendered so far, to place each block in the text. */
export interface FadeContextValue extends FadeSource {
  lengths: number[];
  /** Position in the rendered (math-normalized) Markdown → position in the text the clock counts. */
  toSource: ((i: number) => number) | null;
}

export const FadeContext = createContext<FadeContextValue | null>(null);

const noSubscribe = () => () => {};

type Plugins = NonNullable<BlockProps["rehypePlugins"]>;

export function FadeBlock(props: BlockProps) {
  const ctx = useContext(FadeContext);
  const params = useRef({ start: 0, source: "", clock: null as FadeClock | null, toClock: (i: number) => i });
  // One rehype step per block instance, reading the current frame's values from the ref: a stable
  // function keeps Streamdown's processor cache warm (its key is built from the plugin functions).
  const plugin = useRef<Plugins[number] | null>(null);
  if (!plugin.current) {
    plugin.current = () => (tree: unknown) => {
      const p = params.current;
      if (!p.clock) return;
      const clock = p.clock;
      wrapYoungText(tree as { children: never[] }, {
        source: p.source, start: p.start, youngFrom: clock.youngFrom, born: (i) => clock.born(i), toClock: p.toClock,
      });
    };
  }

  // Positions within the rendered Markdown, and the map to the clock's text.
  let start = 0;
  let end = 0;
  let toClock = (i: number) => i;
  if (ctx) {
    // Blocks render in order, so the earlier ones have recorded their lengths (a memoized block's
    // length hasn't changed since it last rendered).
    ctx.lengths[props.index] = props.content.length;
    for (let i = 0; i < props.index; i++) start += ctx.lengths[i] ?? 0;
    end = start + props.content.length;
    const { offset, toSource } = ctx;
    toClock = toSource ? (i: number) => offset + toSource(i) : (i: number) => offset + i;
  }
  const clock = ctx?.clock ?? null;
  // Re-render when this block starts or stops having fading letters (not on every frame).
  const endClock = toClock(end);
  const young = useSyncExternalStore(clock ? clock.subscribe : noSubscribe, () => !!clock && clock.youngFrom < endClock);

  if (!clock || !young) return <Block {...props} />;
  params.current = { start, source: props.content, clock, toClock };
  // A new array makes the memoized Block run the step again; this render happens because the block's
  // text changed or it just started fading, and letters that are done become plain text again.
  const rehypePlugins = [...(props.rehypePlugins ?? []), plugin.current];
  return <Block {...props} rehypePlugins={rehypePlugins} />;
}
