import { expect, test } from "bun:test";
import type { AskView, ChatMessage } from "@/lib/api";
import { renderToStaticMarkup } from "react-dom/server";
import { Asked, type Asking, AskingContext } from "./Asking.tsx";

const win = globalThis as unknown as { window?: { isSecureContext: boolean } };
const html = (view: Partial<AskView>, next: Partial<ChatMessage> | null, allowed: Asking["allowed"] = null, o: { secure?: boolean } = {}) => {
  const before = win.window;
  win.window = { isSecureContext: o.secure !== false } as never;
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { geolocation: { getCurrentPosition: () => { throw new Error("asked without a tap"); } } } });
  try {
    return renderToStaticMarkup(
      <AskingContext.Provider value={{ allowed, give: async () => true, askAgain: () => {} }}>
        <Asked reply={{ id: "r" } as ChatMessage} step="s" view={{ kind: "ask", about: "choice", question: "Tea or coffee?", choices: ["Tea", "Coffee"], ...view } as AskView} next={next as ChatMessage | null} seen={false} disabled={false} versions={null} />
      </AskingContext.Provider>,
    );
  } finally {
    if (nav) Object.defineProperty(globalThis, "navigator", nav);
    win.window = before;
  }
};
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const PLACE: Partial<AskView> = { about: "location", reason: "To find a bakery" };

test("a question: open, answered, and one that was passed over", () => {
  expect(text(html({}, null))).toBe("Tea or coffee? Tea Coffee Something else…");
  const done = html({}, { id: "a", content: "Coffee", answer: { step: "s", kind: "choice", choice: 1 } });
  expect(text(done)).toBe("Tea or coffee? Coffee");
  expect(done).toContain('aria-label="Answer again"');
  // An answer to another question isn't one to this.
  for (const next of [{ id: "a", content: "Hello" }, { id: "a", content: "Tea", answer: { step: "x", kind: "choice" as const } }]) expect(text(html({}, next))).toBe("Not answered: Tea or coffee?");
});

test("the location: what can be tapped, and what it says afterwards", () => {
  expect(text(html(PLACE, null))).toStartWith("Share your location? To find a bakery Once Always in this chat No Exact place");
  const always = text(html(PLACE, null, "near"));
  expect(always).toContain("Share No");
  expect(always).toContain("Always shared in this chat. Ask again");
  expect(always).not.toContain("Exact place");
  const said = (answer: object, content = "x") => text(html(PLACE, { id: "a", content, answer: { step: "s", ...answer } as never }));
  expect(said({ kind: "place", near: "near Exampletown" })).toBe("Shared your location: near Exampletown");
  expect(said({ kind: "town" }, "Exampletown")).toBe("You wrote: Exampletown");
  expect(said({ kind: "no" })).toBe("Location not shared");
});

test("without https nothing is offered that can't work", () => {
  const h = html(PLACE, null, null, { secure: false });
  expect(text(h)).toContain("only share the location over https");
  expect(text(h)).not.toContain("Once");
  expect(h).toContain('aria-label="Your town"');
});
