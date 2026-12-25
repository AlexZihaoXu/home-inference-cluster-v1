import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolLine } from "./Steps.tsx";
import type { ToolItem } from "./types.ts";

const line = (more: Partial<ToolItem>) => renderToStaticMarkup(<ToolLine fresh={false} item={{ kind: "tool", id: "n", at: 1, tool: "other", name: "notify", what: "The tests fail: 2 in login", state: "ok", ...more }} />);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();

test("a notification of pi looks like one", () => {
  expect(text(line({ state: "running" }))).toBe("Notifying you: The tests fail: 2 in login");
  expect(line({ state: "running" })).toContain("data-rings");
  const sent = line({ out: "Sent to 2 devices." });
  expect(text(sent)).toBe("Notified you: The tests fail: 2 in login");
  expect([sent.includes("bell-body"), sent.includes("data-rings")]).toEqual([true, false]);
  const not = line({ out: "Not sent: no device of the user gets notifications." });
  expect([text(not), not.includes("bell-off")]).toEqual(["Didn't notify you: The tests fail: 2 in login", true]);
});

test("looking at the settings needs no more words", () => {
  const html = line({ name: "notification_settings", what: "", out: "Right now:" });
  expect([text(html), html.includes("bell-body")]).toEqual(["Checked your notification settings", true]);
  expect(text(line({ name: "notification_settings", what: undefined, state: "running" }))).toBe("Checking your notification settings");
});
