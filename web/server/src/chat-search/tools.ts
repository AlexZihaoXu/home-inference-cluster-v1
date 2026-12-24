// The model's tools for the person's other chats (INF-23): each call waits for the person's word (approvals.ts), unless they
// allowed it for this chat. Not in incognito chats.

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ChatsView, ToolStage } from "../steps.ts";
import type { Approvals, Question, Wish } from "./approvals.ts";
import { type Finder, MAX_QUERY } from "./finder.ts";

export const SEARCH_TOOL = "search_chats";
export const OPEN_TOOL = "open_chat";

/** What is stored in place of what was found: that is read anew each time (Finder.textOf). */
const ELSEWHERE = "[kept with the chats it's from]";
const NO = "Not allowed: the user said no. Answer without it, and don't ask again.";
const NO_ANSWER = "Not allowed: the user didn't answer the question. Answer without it.";

export interface ChatTools {
  finder: Finder;
  approvals: Approvals;
  person: string;
  chat: string;
  /** The reply. */
  message: string;
}

/** For one reply. */
export function makeChatTools(o: ChatTools): AgentTool[] {
  type Details = { view?: ChatsView; stored?: string; stage?: ToolStage; ask?: Question };
  /** After a No nothing more is asked in this reply. */
  let no: "denied" | "unanswered" | null = null;

  const run = async (way: Wish["way"], read: () => { wish: Wish; title?: string }, signal: AbortSignal | undefined, onUpdate: ((r: AgentToolResult<Details>) => void) | undefined): Promise<AgentToolResult<Details>> => {
    let asked: { wish: Wish; title?: string } | null = null;
    const about = () => (asked?.wish.way === "search" ? { query: asked.wish.query } : {});
    const refuse = (ended: ChatsView["ended"], text: string): AgentToolResult<Details> => ({
      content: [{ type: "text", text }], details: { view: { kind: "chats", way, ended, ...about(), ...(ended === "failed" ? { error: text.slice(0, 300) } : {}) } }, isError: true,
    } as AgentToolResult<Details>);
    try {
      asked = read();
      if (no) return refuse(no, no === "denied" ? NO : NO_ANSWER);
      const permit = await o.approvals.permit(o.person, o.chat, asked.wish, asked.title, signal, (ask) => onUpdate?.({ content: [], details: { stage: "asking", ask } }));
      if (typeof permit === "string") return refuse((no = permit), permit === "denied" ? NO : NO_ANSWER);
      onUpdate?.({ content: [], details: { stage: "running" } });
      const view = await o.finder.use(permit, o.message, signal);
      return { content: [{ type: "text", text: o.finder.textOf(o.chat, view) }], details: { view, stored: ELSEWHERE } };
    } catch (err) {
      if (signal?.aborted) return refuse("stopped", "Operation aborted");
      return refuse("failed", err instanceof Error ? err.message : String(err));
    }
  };

  return [
    {
      name: SEARCH_TOOL, label: "Search chats", executionMode: "sequential",
      description: "Search the user's other chats, by words in their titles and messages. The user sees the words and has to allow it. Gives short pieces with the chat's id and the date.",
      parameters: { type: "object", required: ["query"], properties: { query: { type: "string", description: `A few telling words, at most ${MAX_QUERY} characters. "In quotes" they have to stand together.` } } },
      execute: (_id, params, signal, onUpdate) => run("search", () => {
        const query = String((params as { query?: unknown }).query ?? "").replace(/[\p{C}\s]+/gu, " ").trim();
        if (!query) throw new Error("query is required.");
        // What the person reads on the card is what is searched for: nothing is cut off in silence.
        if (query.length > MAX_QUERY) throw new Error(`query is too long: use a few words, at most ${MAX_QUERY} characters.`);
        return { wish: { way: "search", query } };
      }, signal, onUpdate),
    },
    {
      name: OPEN_TOOL, label: "Open chat", executionMode: "sequential",
      description: "Read more of one of the user's other chats, by the id that search_chats gave. The user has to allow it. Gives its messages in order, some at a time.",
      parameters: {
        type: "object", required: ["chat"],
        properties: { chat: { type: "string", description: "The chat's id" }, from: { type: "integer", minimum: 1, description: "The number of the message to start with (1: from the beginning)" } },
      },
      execute: (_id, params, signal, onUpdate) => run("open", () => {
        const args = params as { chat?: unknown; from?: unknown };
        const chat = String(args.chat ?? "").trim();
        if (chat === o.chat) throw new Error("That's this chat: you have it before you.");
        const title = /^[A-Za-z0-9]{1,32}$/.test(chat) ? o.finder.titleOf(o.person, o.chat, chat) : null;
        if (title === null) throw new Error("There is no chat with this id. Use one from search_chats, exactly as it stands there.");
        return { wish: { way: "open", chat, from: Math.max(1, Math.floor(Number(args.from) || 1)) }, title };
      }, signal, onUpdate),
    },
  ];
}
