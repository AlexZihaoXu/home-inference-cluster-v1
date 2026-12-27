// What the model can look up about its own tools, and guides for what people come with (purposes.ts): one page for each topic, read with `tool_help`. The system prompt says in a line
// what each tool is for (toolsPrompt); the rules that always count stay in the prompt parts of the tools themselves.
//
// A new tool needs a line here and, if there is more to say, a page. What the app itself is and does is in knowledge.ts.

import type { AgentTool } from "@earendil-works/pi-agent-core";
import artifacts from "./artifacts.md" with { type: "text" };
import asking from "./asking.md" with { type: "text" };
import chats from "./chat-search.md" with { type: "text" };
import files from "./files.md" with { type: "text" };
import making from "./making.md" with { type: "text" };
import places from "./places.md" with { type: "text" };
import python from "./python.md" with { type: "text" };
import research from "./research.md" with { type: "text" };
import teaching from "./teaching.md" with { type: "text" };
import web from "./web.md" with { type: "text" };
import widgets from "./widgets.md" with { type: "text" };
import writing from "./writing.md" with { type: "text" };
import { KNOWLEDGE, KNOWLEDGE_LINE } from "./knowledge.ts";

export { KNOWLEDGE };
export const TOOL_HELP = "tool_help";

interface Topic {
  /** The tools it's about. It's there when one of them is. */
  tools: readonly string[];
  /** For the system prompt: what they're for. */
  line: string;
  text: string;
}
/** In the order in which the prompt has them. */
export const TOPICS = {
  widgets: { tools: ["widgets"], line: "Widgets, tags in your answer: small interactive or drawn parts that explain something", text: widgets },
  files: { tools: ["read", "ls", "view", "search", "write", "edit", "move", "copy", "delete", "download_link"], line: "read, ls, view, search: look into this chat's files, also the user's own (they can add files of up to 30 MB). write, edit, move, copy, delete: make and change text files for the user. download_link: a link to download one", text: files },
  artifacts: { tools: ["publish_artifact", "list_artifacts", "open_artifact"], line: "publish_artifact, list_artifacts, open_artifact: texts that the user keeps for good, in one list for all their chats and pi sessions", text: artifacts },
  python: { tools: ["run_python"], line: "run_python: calculate, check numbers, work through data, plot, and make or change Excel, Word, PowerPoint and PDF files", text: python },
  web: { tools: ["web_search", "open_page"], line: "web_search, open_page: look up what is recent or may have changed. <photos>, a tag in your answer: show pictures", text: web },
  places: { tools: ["find_place"], line: "find_place: where places are (towns, streets, stations, parks, buildings), with coordinates for a map and distances", text: places },
  chats: { tools: ["search_chats", "open_chat"], line: "search_chats, open_chat: look something up in the user's other chats, when they allow it", text: chats },
  asking: { tools: ["ask_user", "ask_location"], line: "ask_user: a question to the user with choices to tap. ask_location: ask where they are", text: asking },
} as const satisfies Record<string, Topic>;
export type TopicName = keyof typeof TOPICS;

/** How to do well what people come with. The system prompt names each where it says what it's for (purposes.ts). */
export const GUIDES = { teaching, research, writing, making } as const;
type GuideName = keyof typeof GUIDES;
const guideNames = Object.keys(GUIDES) as GuideName[];

/** Those about what this request can use. `names`: its tools, and "widgets" if the answer can hold them. */
export const topicsFor = (names: Iterable<string>): TopicName[] => {
  const there = new Set<string>(names);
  return (Object.keys(TOPICS) as TopicName[]).filter((t) => TOPICS[t].tools.some((n) => there.has(n)));
};

/** `about`: it can look up HIC itself, too. */
export const toolsPrompt = (topics: readonly TopicName[], about = false) => `# What you have
${[...topics.map((t) => `- ${TOPICS[t].line}. (topic: ${t})`), ...(about ? [KNOWLEDGE_LINE] : [])].join("\n")}
Each topic has a page with details, examples, limits and what to do when something fails. Open it with ${TOOL_HELP} before you do something unusual with a tool, after a call failed for a reason you don't understand, or when the user asks what you can do. For ordinary use you know enough from here: don't open it first.
The guides (${guideNames.join(", ")}) are opened the same way, once in a chat, when such a piece of work begins: a lesson, a real investigation, a text or a thing that has to be good. Not for a short message or a small snippet.`;

export function makeToolHelp(topics: readonly TopicName[]): AgentTool {
  return {
    name: TOOL_HELP, label: "Look up a tool", executionMode: "sequential",
    description: "Read the page about one of your tools (details, examples, limits, what to do when something fails), or a guide on how to do a kind of work well.",
    parameters: { type: "object", properties: { topic: { type: "string", description: `One of: ${[...topics, ...guideNames].join(", ")}` } }, required: ["topic"] },
    async execute(_id, params) {
      const asked = String((params as { topic?: unknown }).topic ?? "").trim().toLowerCase();
      // Also by a tool's name. (So there is no list in `parameters`: a call that isn't in it wouldn't get here.)
      const guide = guideNames.find((g) => g === asked);
      if (guide) return { content: [{ type: "text", text: GUIDES[guide] }], details: {} };
      const topic = topics.find((t) => t === asked) ?? topics.find((t) => (TOPICS[t].tools as readonly string[]).includes(asked));
      if (!topic) return { content: [{ type: "text", text: `There is no page about that. Topics: ${[...topics, ...guideNames].join(", ")}.` }], details: {}, isError: true };
      return { content: [{ type: "text", text: TOPICS[topic].text }], details: {} };
    },
  };
}
