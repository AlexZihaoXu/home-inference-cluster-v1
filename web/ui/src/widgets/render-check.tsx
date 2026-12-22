// Draws answers to HTML (no browser): every sample, at many points while it's written, must draw without
// an error and without a tag showing. Error boundaries don't catch on the server, so nothing hides.

import { beforeAll, describe, expect, mock, test } from "bun:test";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { WIDGET_SAMPLES } from "../../../dev/widget-samples.ts";

let Answer: typeof import("./Answer").Answer;
let WidgetState: typeof import("./state").WidgetState;
let TooltipProvider: typeof import("@/components/ui/tooltip").TooltipProvider;

beforeAll(async () => {
  // The few browser things modules touch when they load.
  const g = globalThis as unknown as Record<string, unknown>;
  const quiet = { matches: false, addEventListener() {}, removeEventListener() {} };
  g.window ??= Object.assign(new EventTarget(), { matchMedia: () => quiet });
  g.matchMedia ??= () => quiet;
  g.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
  // Server rendering wants a separate snapshot, which the app (never rendered on a server) doesn't have.
  void mock.module("react", () => ({ ...React, default: React, useSyncExternalStore: (_: unknown, get: () => unknown) => get() }));
  (await import("@/lib/fill")).filling.off = true; // everything at once
  ({ Answer } = await import("./Answer"));
  ({ WidgetState } = await import("./state"));
  ({ TooltipProvider } = await import("@/components/ui/tooltip"));
});

const draw = (text: string, streaming: boolean, state = new WidgetState("m", null)) =>
  renderToString(<TooltipProvider><Answer text={text} streaming={streaming} fade={null} state={state} ask={null} /></TooltipProvider>);
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("drawing", () => {
  for (const s of WIDGET_SAMPLES) {
    test(`${s.key}, while it's written and after`, () => {
      for (let i = 0; i < s.answer.length; i += 37) {
        const html = draw(s.answer.slice(0, i), true);
        if (s.key !== "/hangwidget") expect(words(html)).not.toMatch(/<\/?(widget|app|row|slider|stat|note|item|machine)\b|\{[#/@]|value=/);
      }
      const html = words(draw(s.answer, false));
      if (s.key !== "/hangwidget") expect(html).not.toMatch(/<\/?(widget|app|row|slider|stat|note|item|machine)\b|\{[#/@]/);
    }, 60_000);
  }
  test("a changed value shows everywhere", () => {
    const state = new WidgetState("m", null);
    state.set("guests", 10);
    const html = words(draw(WIDGET_SAMPLES.find((s) => s.key === "/widget")!.answer, false, state));
    expect(html).toMatch(/Leg of lamb\s*4\.0 kg/);
  });
  test("values can't become Markdown, links or HTML", () => {
    const html = draw('<widget>\n<note>{"[x](javascript:alert(1)) <img src=x onerror=alert(1)> **b**"}</note>\n<row label="<b>a</b>" value={"<script>1</script>"}/>\n<table columns={["a"]} rows={[["[l](javascript:alert(1))"], ["[ok](https://example.org)"]]}/>\n</widget>', false);
    expect(html).not.toMatch(/<script|<img|href="javascript|<strong/i);
    expect(html).toContain("&lt;script&gt;");
  });
});
