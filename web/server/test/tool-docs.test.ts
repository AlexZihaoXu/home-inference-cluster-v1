import { describe, expect, test } from "bun:test";
import { systemPrompt } from "../src/llm.ts";
import { makeToolHelp, TOOL_HELP, TOPICS, topicsFor, type TopicName } from "../src/tool-docs/index.ts";
import { ARTIFACT_TOOLS, FILE_TOOLS } from "../src/files/tools.ts";
import { OPEN_TOOL, SEARCH_TOOL } from "../src/chat-search/tools.ts";
import { PYTHON_TOOL } from "../src/python/tool.ts";

const ALL = [...FILE_TOOLS, ...ARTIFACT_TOOLS, PYTHON_TOOL, "web_search", "open_page", SEARCH_TOOL, OPEN_TOOL, TOOL_HELP];
const read = async (topics: TopicName[], topic: unknown) => {
  const r = await makeToolHelp(topics).execute("1", { topic } as never);
  return { text: (r.content[0] as { text: string }).text, error: (r as { isError?: boolean }).isError === true };
};

describe("the pages about the tools", () => {
  test("each tool has a topic, a line in the prompt and a name in its page", () => {
    for (const name of ALL) {
      const topic = Object.values(TOPICS).find((t) => (t.tools as readonly string[]).includes(name));
      expect(topic, name).toBeDefined();
      if (name !== TOOL_HELP) expect(topic!.line, name).toContain(name);
      if (name !== TOOL_HELP) expect(topic!.text, name).toContain(name);
    }
  });
  test("only what can be used is named", async () => {
    expect(topicsFor(["web_search", "open_page"])).toEqual(["web", "app"]);
    expect(topicsFor(ALL)).toEqual(["files", "artifacts", "python", "web", "chats", "app"]);
    const now = new Date("2026-12-24T00:00:00Z");
    const some = systemPrompt(now, true, false, false, ["web_search", "open_page", TOOL_HELP]);
    expect(some).toContain("(topic: web)");
    expect(some).not.toContain("run_python");
    expect(some).not.toContain("other chats"); // as in an incognito chat
    // Without the tool nothing points to it.
    expect(systemPrompt(now, true, true, true)).not.toContain(TOOL_HELP);
    expect(systemPrompt(now, true, true, true, ALL)).toContain("(topic: widgets)");
    expect((await read(["web", "app"], "python")).error).toBe(true);
  });
  test("a page can be asked for by a tool's name, and an unknown one says what there is", async () => {
    const all = topicsFor([...ALL, "widgets"]);
    expect((await read(all, "Files")).text).toBe(TOPICS.files.text);
    expect((await read(all, "run_python")).text).toBe(TOPICS.python.text);
    expect(await read(all, "nothing")).toEqual({ text: "There is no page about that. Topics: widgets, files, artifacts, python, web, chats, app.", error: true });
  });
  test("they stay short", () => {
    for (const [name, t] of Object.entries(TOPICS)) expect(t.text.length, name).toBeLessThan(5_000);
  });
});
