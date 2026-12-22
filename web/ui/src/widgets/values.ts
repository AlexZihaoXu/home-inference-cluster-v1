// What goes to the model with the next message: the current values of the widgets the reader changed
// (INF-5). Only what isn't already in the conversation: if nothing changed since the last note, nothing.

import type { ChatMessage, WidgetValues } from "@/lib/api";
import { mayHaveWidgets, parseAnswer } from "./parse";
import { describeSet } from "./resolve";
import { widgetState, type WidgetState } from "./state";

type Msg = Pick<ChatMessage, "id" | "role" | "content" | "widgetValues">;

export function valuesToSend(path: Msg[], incognito: boolean, stateOf: (id: string) => WidgetState = (id) => widgetState(id, incognito)): WidgetValues[] | undefined {
  // The latest note about each widget.
  const sent = new Map<string, string>();
  const name = (v: WidgetValues, i: number) => `${v.message}/${i}/${v.widget}`;
  const text = (v: WidgetValues) => JSON.stringify([v.set, v.shows]);
  const count = new Map<string, number>();
  const place = (v: WidgetValues, seen: Map<string, number>) => {
    const k = `${v.message}/${v.widget}`;
    const i = seen.get(k) ?? 0;
    seen.set(k, i + 1);
    return name(v, i);
  };
  for (const m of path) {
    const seen = new Map<string, number>();
    for (const v of m.widgetValues ?? []) sent.set(place(v, seen), text(v));
  }
  const out: WidgetValues[] = [];
  for (const m of path) {
    if (m.role !== "assistant" || !mayHaveWidgets(m.content)) continue;
    const state = stateOf(m.id);
    if (state.empty) continue;
    for (const { changed, ...s } of describeSet(parseAnswer(m.content, true), state)) {
      const v: WidgetValues = { message: m.id, ...s };
      const before = sent.get(place(v, count));
      // Back to how the answer had it: only worth saying if the model was told something else.
      if (changed ? before !== text(v) : before !== undefined && before !== text(v)) out.push(v);
    }
  }
  // The newest answers matter most.
  return out.length ? out.slice(-6) : undefined;
}
