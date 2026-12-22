// An answer: Markdown, with widgets where the model put them (INF-5). Markdown pieces go through
// MessageResponse as before; without widgets there's one piece, the whole text.

import { MessageResponse } from "@/components/ai-elements/message";
import type { FadeSource } from "@/components/FadeBlock";
import { Photos } from "@/components/Photos";
import { Component, memo, useMemo, type ReactNode } from "react";
import { AppFrame } from "./AppFrame";
import { HostContext, type WidgetHost } from "./host";
import { mayHaveWidgets, parseAnswer, type El, type Segment } from "./parse";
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
  const segments = useMemo<Segment[]>(
    () => (mayHaveWidgets(text) ? parseAnswer(text, !streaming) : [{ kind: "md", text, start: 0, end: text.length }]),
    [text, streaming],
  );
  // All widgets of the answer: they may use each other's names.
  const els = useMemo(() => segments.flatMap((s) => (s.kind === "widget" ? [s.el] : [])), [segments]);
  const clock = fade?.clock ?? null;
  const offset = fade?.offset ?? 0;
  const host = useMemo<WidgetHost>(() => ({ state, live: streaming, clock, offset, ask }), [state, streaming, clock, offset, ask]);
  return (
    <HostContext.Provider value={host}>
      {segments.map((s) => {
        // Pieces keep their start while the text grows, so nothing is made anew.
        if (s.kind === "md") {
          return (
            <MessageResponse key={`md${s.start}`} isAnimating={streaming} fade={clock ? { clock, offset: offset + s.start } : null}>
              {s.text}
            </MessageResponse>
          );
        }
        if (s.kind === "photos") return <Photos key={`p${s.start}`} tag={s.tag} alone={!streaming && segments.length === 1} />;
        return (
          <Guard key={`w${s.start}`} source={text.slice(s.start, s.end)}>
            {s.kind === "app" ? <AppFrame app={s.app} stateKey={`app:${s.start}`} /> : <WidgetPiece el={s.el} els={els} state={state} />}
          </Guard>
        );
      })}
    </HostContext.Provider>
  );
});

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
