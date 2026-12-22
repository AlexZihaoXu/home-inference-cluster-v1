// An answer: Markdown, with widgets where the model put them (INF-5). Markdown pieces go through
// MessageResponse as before; without widgets there's one piece, the whole text. While it's written, only the last piece
// is read and drawn again.

import { MessageResponse } from "@/components/ai-elements/message";
import type { FadeSource } from "@/components/FadeBlock";
import { Later } from "@/components/Later";
import { Photos } from "@/components/Photos";
import { Component, memo, useMemo, useRef, type ReactNode } from "react";
import { AppFrame } from "./AppFrame";
import { HostContext, type WidgetHost } from "./host";
import { AnswerReader, type El, type Segment } from "./parse";
import { WScope, type Doc } from "./resolve";
import type { WidgetState } from "./state";
import { WidgetView } from "./Widget";
import "./widgets.css";

export interface AnswerProps {
  text: string;
  streaming: boolean;
  fade: FadeSource | null;
  state: WidgetState;
  /** Sends a follow-up; null while it can't be sent. */
  ask: ((text: string) => void) | null;
}

export const Answer = memo(function Answer({ text, streaming, fade, state, ask }: AnswerProps) {
  const reader = useRef<AnswerReader | null>(null);
  reader.current ??= new AnswerReader();
  const read = reader.current;
  const segments = useMemo(() => read.read(text, !streaming, streaming), [read, text, streaming]);
  // All widgets of the answer: they may use each other's names. One that's still being written changes with every
  // letter, so the finished ones hear of it once it's finished too.
  const all = segments.flatMap((s) => (s.kind === "widget" ? [s.el] : []));
  const els = useSame(all);
  const finished = useSame(all.filter((e) => e.done));
  const clock = fade?.clock ?? null;
  const offset = fade?.offset ?? 0;
  const host = useMemo<WidgetHost>(() => ({ state, live: streaming, clock, offset, ask }), [state, streaming, clock, offset, ask]);
  return (
    <HostContext.Provider value={host}>
      {segments.map((s, i) => (
        // Pieces keep their start while the text grows, so nothing is made anew. When an answer with many is opened,
        // the reader sees its end; the others come a bit later.
        <Later key={`${s.kind}${s.start}`} far={i < segments.length - LAST} text={text.slice(s.start, s.end)}>{draw(s)}</Later>
      ))}
    </HostContext.Provider>
  );

  function draw(s: Segment) {
    if (s.kind === "md") {
      return (
        <MessageResponse from="end" isAnimating={streaming} fade={clock ? { clock, offset: offset + s.start } : null}>
          {s.text}
        </MessageResponse>
      );
    }
    if (s.kind === "photos") return <Photos tag={s.tag} alone={!streaming && segments.length === 1} />;
    return (
      <Drawn s={s} source={text.slice(s.start, s.end)} els={s.kind === "app" ? NONE : s.el.done ? finished : els} state={state} />
    );
  }
});

/** Pieces at the end of an answer that are drawn at once. */
const LAST = 6;
const NONE: El[] = [];
/** The same list as long as the same things are in it. */
function useSame<T>(list: T[]): T[] {
  const kept = useRef(list);
  if (kept.current.length !== list.length || list.some((x, i) => x !== kept.current[i])) kept.current = list;
  return kept.current;
}

const Drawn = memo(
  function Drawn({ s, source, els, state }: { s: Extract<Segment, { kind: "widget" | "app" }>; source: string; els: El[]; state: WidgetState }) {
    return <Guard source={source}>{s.kind === "app" ? <AppFrame app={s.app} stateKey={`app:${s.start}`} /> : <WidgetPiece el={s.el} els={els} state={state} />}</Guard>;
  },
  // The object is a new one when it was read again: the same text is the same widget.
  (a, b) => a.source === b.source && a.s.done === b.s.done && a.els === b.els && a.state === b.state,
);

/** The names are worked out anew for each drawing: they remember their values. */
function WidgetPiece({ el, els, state }: { el: El; els: El[]; state: WidgetState }) {
  const makeScope = () => {
    const doc: Doc = { state, scopes: [] };
    for (const e of els) doc.scopes.push(new WScope(e.kids, doc, null));
    return doc.scopes[els.indexOf(el)]!;
  };
  return <WidgetView el={el} state={state} makeScope={makeScope} />;
}

/** A widget that fails to draw shows its text instead of taking the page down. */
class Guard extends Component<{ source: string; children: ReactNode }, { failed: string | null }> {
  state = { failed: null as string | null };
  static getDerivedStateFromError() {
    return { failed: "" };
  }
  componentDidCatch() {
    this.setState({ failed: this.props.source });
  }
  componentDidUpdate() {
    // More of it has arrived: try again.
    if (this.state.failed && this.state.failed !== this.props.source) this.setState({ failed: null });
  }
  render() {
    if (this.state.failed === null) return this.props.children;
    const words = this.props.source.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, "").replace(/<[^>]*>|\{[#:/@][^}]*\}/g, "").trim();
    return words ? <MessageResponse>{words}</MessageResponse> : null;
  }
}
