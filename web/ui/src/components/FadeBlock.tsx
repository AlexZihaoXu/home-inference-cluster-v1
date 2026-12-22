// Per-letter fade for Streamdown (INF-1 smooth streaming). FadeBlock wraps Streamdown's Block: while a block holds
// letters that are still fading, it adds a rehype step that puts those letters in elements, one per group that
// appeared together (<sd-123 class="sd-fade">, keyed by the first letter's index), which MessageResponse then fades in
// (animateLetters). When the block's last letter is done, it renders once more without the step (plain text again).
// Blocks without fading letters stay memoized, and the fade itself needs no React work.

import { FadeClock, wrapYoungText } from "@/lib/smooth";
import { useRef, useSyncExternalStore } from "react";
import { Block, type BlockProps } from "streamdown/core";

export interface FadeSource {
  clock: FadeClock;
  /** Index of this Markdown's first character in the clock's text (answers split at tool steps). */
  offset: number;
}

export interface FadeBlockProps extends BlockProps {
  /** Null: nothing in this block fades. */
  clock: FadeClock | null;
  /** Position in the block's text → in the clock's text. */
  toClock: (i: number) => number;
  /** Put after the text for the parser: link definitions from elsewhere in the answer. */
  after?: string;
}

const noSubscribe = () => () => {};

type Plugins = NonNullable<BlockProps["rehypePlugins"]>;

export function FadeBlock({ clock, toClock, after = "", ...props }: FadeBlockProps) {
  const params = useRef({ source: "", clock: null as FadeClock | null, toClock });
  // One rehype step per block instance, reading the current frame's values from the ref: a stable
  // function keeps Streamdown's processor cache warm (its key is built from the plugin functions).
  const plugin = useRef<Plugins[number] | null>(null);
  if (!plugin.current) {
    plugin.current = () => (tree: unknown) => {
      const p = params.current;
      if (!p.clock) return;
      const clock = p.clock;
      wrapYoungText(tree as { children: never[] }, {
        source: p.source, start: 0, youngFrom: clock.youngFrom, born: (i) => clock.born(i), toClock: p.toClock,
      });
    };
  }
  // Re-render when this block starts or stops having fading letters (not on every frame).
  const end = clock ? toClock(props.content.length) : 0;
  const young = useSyncExternalStore(clock ? clock.subscribe : noSubscribe, () => !!clock && clock.youngFrom < end);
  const content = props.content + after;
  if (!clock || !young) return <Block {...props} content={content} />;
  params.current = { source: props.content, clock, toClock };
  // A new array makes the memoized Block run the step again; this render happens because the block's
  // text changed or it just started fading, and letters that are done become plain text again.
  return <Block {...props} content={content} rehypePlugins={[...(props.rehypePlugins ?? []), plugin.current]} />;
}
