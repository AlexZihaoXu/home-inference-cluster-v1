// `hic_knowledge`: what the chat's model can look up about HIC itself, to answer questions about it. The pages are those that pi
// has as a skill. With them come a few lines on how the server is right now, which no page can know.

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { knowledgePages, type Page } from "./pages.ts" with { type: "macro" };

export const KNOWLEDGE = "hic_knowledge";
export const PAGES: readonly Page[] = knowledgePages();

export const KNOWLEDGE_LINE = `- ${KNOWLEDGE}: everything about HIC, the app this chat is in and its server: the models and their limits, why it's slow, what the user can do here, artifacts and sharing, pi and the Code page, the API and keys, settings, usage, privacy, and what to do when something doesn't work. Look it up before you answer a question about any of that: you don't know it from your training.`;

const index = () => PAGES.map((p) => `- ${p.path}: ${p.about}`).join("\n");
const plain = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
/** So that "files" finds "file", and "sharing" "share". */
const stem = (w: string) => { const s = w.replace(/(?:ing|ed|es|s|e)$/, ""); return s.length >= 3 ? s : w; };
const SMALL = new Set("a about already am an and any are be been but can could did do does for from get give got had has have hic how i if in into is it its just may me my of on one or please should so some that the their them then there these they this to use using want was we were what when where which who why will with would you your".split(" "));
const wordsOf = (s: string) => plain(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Those with the words, best first: a page with all of them, then the rarer ones, then where they stand in its name. */
export function findPages(query: string, pages: readonly Page[] = PAGES): Array<{ page: Page; lines: string[] }> {
  const all = [...new Set(wordsOf(query))], asked = (all.some((w) => !SMALL.has(w)) ? all.filter((w) => !SMALL.has(w)) : all).slice(0, 12).map(stem);
  const has = (text: string, w: string) => wordsOf(text).filter((x) => x.startsWith(w)).length;
  const weight = new Map(asked.map((w) => [w, Math.log(1 + pages.length / (1 + pages.filter((p) => has(p.text, w)).length))]));
  return pages.map((page) => {
    let score = 0;
    for (const w of asked) {
      const n = has(page.text, w);
      if (n) score += weight.get(w)! * (1 + Math.min(n, 8) / 8 + (has(`${page.path} ${page.title} ${page.about}`, w) ? 2 : 0));
    }
    const lines = page.text.split("\n").slice(1).map((l) => l.trim()).filter((l) => l && l !== page.about && !/^[|\s:-]+$/.test(l))
      .map((l) => ({ l, n: asked.filter((w) => has(l, w)).length })).filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 2).map((x) => (x.l.length > 240 ? `${x.l.slice(0, 240)}…` : x.l));
    return { page, score, lines };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
}

/** `now`: lines on how the server is at this moment. */
export function makeKnowledge(now: () => string): AgentTool {
  const says = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], details: {}, ...(isError ? { isError } : {}) });
  return {
    name: KNOWLEDGE, label: "Look up HIC", executionMode: "sequential",
    description: "Look something up about HIC, the app and server this chat runs on. Give `page` if you know which one, else `search`: you get the page that fits best, and which others have the words. With neither: the list of all pages. What you get is about HIC in general; the lines under \"Right now\" are about this server.",
    parameters: { type: "object", properties: {
      page: { type: "string", description: `One of: ${PAGES.map((p) => p.path).join(", ")}` },
      search: { type: "string", description: "A few words, such as \"slow answers\" or \"delete chat\"" },
    } },
    async execute(_id, params) {
      const { page, search } = params as { page?: unknown; search?: unknown };
      const path = String(page ?? "").trim().toLowerCase().replace(/^\/+|\.md$/g, ""), words = String(search ?? "").trim();
      const found = path ? PAGES.find((p) => p.path === path) ?? PAGES.find((p) => p.path.endsWith(`/${path}`)) : undefined;
      const right = `Right now\n${now()}`;
      if (found) return says(`${found.text}\n\n${right}`);
      if (path && !words) return says(`There is no page "${path.slice(0, 80)}". The pages:\n${index()}`, true);
      if (!words) return says(`The pages about HIC:\n${index()}\n\n${right}`);
      const [first, ...others] = findPages(words.slice(0, 300));
      if (!first) return says(`No page has these words. The pages:\n${index()}`);
      const more = others.slice(0, 4).map(({ page: p, lines }) => `- ${p.path}: ${p.about}${lines[0] ? `\n  "${lines[0]}"` : ""}`).join("\n");
      return says(`The page that fits best, ${first.page.path}:\n\n${first.page.text}${more ? `\n\nOthers with these words:\n${more}` : ""}\n\n${right}`);
    },
  };
}
