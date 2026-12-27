import { describe, expect, test } from "bun:test";
import { systemPrompt } from "../src/llm.ts";
import { GUIDES, KNOWLEDGE, makeToolHelp, TOOL_HELP, TOPICS, topicsFor, type TopicName } from "../src/tool-docs/index.ts";
import { findPages, makeKnowledge, PAGES } from "../src/tool-docs/knowledge.ts";
import { ARTIFACT_TOOLS, FILE_TOOLS } from "../src/files/tools.ts";
import { ASK_TOOL, LOCATION_TOOL } from "../src/ask/tools.ts";
import { OPEN_TOOL, SEARCH_TOOL } from "../src/chat-search/tools.ts";
import { PLACE_TOOL } from "../src/places/tool.ts";
import { PYTHON_TOOL } from "../src/python/tool.ts";

const ALL = [...FILE_TOOLS, ...ARTIFACT_TOOLS, PYTHON_TOOL, "web_search", "open_page", SEARCH_TOOL, OPEN_TOOL, ASK_TOOL, LOCATION_TOOL, PLACE_TOOL, TOOL_HELP];
const read = async (topics: TopicName[], topic: unknown) => {
  const r = await makeToolHelp(topics).execute("1", { topic } as never);
  return { text: (r.content[0] as { text: string }).text, error: (r as { isError?: boolean }).isError === true };
};

describe("the pages about the tools", () => {
  test("each tool has a topic, a line in the prompt and a name in its page", () => {
    for (const name of ALL) {
      if (name === TOOL_HELP) continue;
      const topic = Object.values(TOPICS).find((t) => (t.tools as readonly string[]).includes(name));
      expect(topic, name).toBeDefined();
      expect(topic!.line, name).toContain(name);
      expect(topic!.text, name).toContain(name);
    }
  });
  test("only what can be used is named", async () => {
    expect(topicsFor(["web_search", "open_page"])).toEqual(["web"]);
    expect(topicsFor(ALL)).toEqual(["files", "artifacts", "python", "web", "places", "chats", "asking"]);
    const now = new Date("2026-12-24T00:00:00Z");
    const some = systemPrompt(true, false, false, ["web_search", "open_page", TOOL_HELP]);
    expect(some).toContain("(topic: web)");
    expect(some).not.toContain("run_python");
    expect(some).not.toContain("other chats"); // as in an incognito chat
    // Without the tool nothing points to it.
    expect(systemPrompt(true, true, true)).not.toContain(TOOL_HELP);
    expect(systemPrompt(true, true, true, ALL)).toContain("(topic: widgets)");
    expect((await read(["web"], "python")).error).toBe(true);
    expect(some).not.toContain(KNOWLEDGE);
    expect(systemPrompt(true, false, false, [TOOL_HELP, KNOWLEDGE])).toContain(`- ${KNOWLEDGE}: everything about HIC`);
  });
  test("a page can be asked for by a tool's name, and an unknown one says what there is", async () => {
    const all = topicsFor([...ALL, "widgets"]);
    expect((await read(all, "Files")).text).toBe(TOPICS.files.text);
    expect((await read(all, "run_python")).text).toBe(TOPICS.python.text);
    expect(await read(all, "nothing")).toEqual({ text: "There is no page about that. Topics: widgets, files, artifacts, python, web, places, chats, asking, teaching, research, writing, making.", error: true });
  });
  test("what people come with is in every prompt, and names only what there is to use", () => {
    const bare = systemPrompt(false, false, false), full = systemPrompt(true, true, true, ALL);
    for (const p of [bare, full]) for (const kind of ["Chatting", "A quick fact", "Explaining", "Teaching", "Deciding", "Finding out", "Numbers", "Writing something", "Making something", "Fixing something"]) expect(p).toContain(`- ${kind}`);
    for (const word of ["widget", "run_python", "ask_user", "guide:", "Search if"]) expect(bare).not.toContain(word);
    for (const kind of ["Teaching", "Deciding"]) expect(full.split("\n").find((l) => l.startsWith(`- ${kind}`))).toContain("ask_user");
    for (const g of Object.keys(GUIDES)) expect(full).toContain(`(guide: ${g})`);
  });
  test("a guide is opened like a topic, and stays short", async () => {
    for (const [name, g] of Object.entries(GUIDES)) {
      expect((await read(["web"], name)).text).toBe(g);
      expect(g.length, name).toBeLessThan(4_500);
    }
  });
  test("they stay short", () => {
    for (const [name, t] of Object.entries(TOPICS)) expect(t.text.length, name).toBeLessThan(5_000);
  });
});

describe("what can be looked up about HIC itself", () => {
  const ask = async (p: Record<string, unknown>) => { const r = await makeKnowledge(() => "- 4 slots").execute("1", p as never); return { text: (r.content[0] as { text: string }).text, error: (r as { isError?: boolean }).isError === true }; };
  test("a page by its path or its name, with how the server is now", async () => {
    const page = PAGES.find((p) => p.path === "basics/speed")!;
    for (const path of ["basics/speed", "/basics/speed.md", "Speed"]) expect(await ask({ page: path })).toEqual({ text: `${page.text}\n\nRight now\n- 4 slots`, error: false });
    expect(await ask({ page: "nothing" })).toMatchObject({ error: true, text: expect.stringContaining("- basics/speed: ") });
    expect((await ask({})).text).toContain("- api/errors-and-limits: ");
  });
  test("by words: the page that fits best as a whole, and which others have them", async () => {
    const r = await ask({ search: "Why is it slow?" });
    expect(r.text).toStartWith("The page that fits best, basics/speed:\n\n# ");
    expect(r.text).toContain("Others with these words:\n- ");
    expect((await ask({ search: "zzzqx" })).text).toStartWith("No page has these words.");
    expect((await ask({ search: "???" })).text).toStartWith("No page has these words.");
  });
  test("questions find their page", () => {
    const first = (q: string) => findPages(q).slice(0, 2).map((x) => x.page.path);
    for (const [q, path] of [["time slicing", "basics/speed"], ["which model is this", "basics/models"], ["delete a chat for good", "account/privacy"], ["/remote-control", "pi/code-page"], ["how many helpers at once", "pi/subagents-and-workflows"], ["share an artifact", "chat/artifacts-and-sharing"], ["429 too many requests", "api/errors-and-limits"], ["read aloud", "chat/using-the-chat"], ["upload a PDF", "chat/files-and-tools"], ["electricity kWh", "account/usage-and-electricity"], ["remove hic from pi", "pi/setup"], ["python openai client", "api/using-the-api"]] as const) expect([q, first(q)]).toEqual([q, expect.arrayContaining([path])]);
  });
});
