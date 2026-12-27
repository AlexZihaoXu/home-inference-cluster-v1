// Copies of pages from the search services (src/web/copies.ts), with made-up replies in their forms.

import { expect, test } from "bun:test";
import { PageCopies } from "../src/web/copies.ts";

const PAGE = "https://rooms.example.com/list";
const BODY = `Rooms in town\n\n${"A room with a window. ".repeat(20)}`.trim();
const KEENABLE = `session_id: s1\nid: p1\n\nTitle: Rooms\nURL: ${PAGE}\nPublished: 2026-12-01\nTruncated: false\n\n${BODY}`;
const PARALLEL = JSON.stringify({ results: [{ url: PAGE, title: "Rooms", publish_date: null, excerpts: [], full_content: BODY, acquired_at: "2026-12-20T10:00:00Z" }], errors: [] });
const EXA = `# Rooms\nURL: ${PAGE}\nAuthor: N/A\n\n${BODY}`;

/** What each service answers, by its host; a number is an HTTP status. */
function services(answers: Record<string, string | number>) {
  const asked: Array<{ host: string; name: string; args: any }> = [], lines: string[] = [];
  let now = 0;
  const fetch = (async (url: string, init: RequestInit) => {
    const host = new URL(url).host, { params } = JSON.parse(init.body as string), a = answers[host] ?? 500;
    asked.push({ host, name: params.name, args: params.arguments });
    return typeof a === "number" ? new Response("", { status: a }) : Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: a }] } });
  }) as unknown as typeof globalThis.fetch;
  return { copies: new PageCopies({ fetch, now: () => now, log: (l) => lines.push(l) }), asked, lines, later: (ms: number) => (now += ms) };
}
const [K, P, E] = ["api.keenable.ai", "mcp.parallel.ai", "mcp.exa.ai"] as const;

test("the first service that has the page is enough, and only the page's address is sent", async () => {
  const s = services({ [K]: KEENABLE });
  expect(await s.copies.read(PAGE)).toEqual({ title: "Rooms", markdown: BODY, fullChars: BODY.length, cut: false, from: "Keenable", made: null });
  expect(s.asked).toEqual([{ host: K, name: "fetch_page_content", args: { urls: [PAGE], max_chars: 21_000 } }]);
});

test("each service's form is understood, and one after the other is asked", async () => {
  const p = services({ [K]: 500, [P]: PARALLEL });
  expect(await p.copies.read(PAGE)).toMatchObject({ title: "Rooms", markdown: BODY, from: "Parallel", made: "2026-12-20" });
  const e = services({ [K]: "Access denied", [P]: JSON.stringify({ results: [], errors: [{ url: PAGE, error_type: "timeout" }] }), [E]: EXA });
  expect(await e.copies.read(PAGE)).toMatchObject({ title: "Rooms", markdown: BODY, from: "Exa" });
  expect(e.asked.map((a) => a.host)).toEqual([K, P, E]);
  expect(e.lines.join()).not.toContain("rooms.example"); // no address in the log
});

test("a page that says little is no copy, and a long one is cut", async () => {
  const short = services({ [K]: KEENABLE.replace(BODY, "Are you a robot?"), [P]: "{}", [E]: "" });
  expect(await short.copies.read(PAGE)).toBeNull();
  const long = services({ [K]: KEENABLE.replace(BODY, "word ".repeat(4_200)) });
  const page = await long.copies.read(PAGE);
  expect([page!.cut, page!.markdown.length <= 20_000]).toEqual([true, true]);
  expect((await services({ [K]: KEENABLE.replace("Truncated: false", "Truncated: true") }).copies.read(PAGE))!.cut).toBe(true);
});

test("a service with too many requests rests for five minutes", async () => {
  const s = services({ [K]: 429, [P]: PARALLEL });
  await s.copies.read(PAGE);
  await s.copies.read(PAGE);
  expect(s.asked.map((a) => a.host)).toEqual([K, P, P]);
  s.later(5 * 60_000 + 1);
  await s.copies.read(PAGE);
  expect(s.asked.at(-2)!.host).toBe(K);
});

test("a stopped reply asks no one else", async () => {
  const s = services({ [K]: KEENABLE }), stop = new AbortController();
  stop.abort();
  expect(await s.copies.read(PAGE, stop.signal)).toBeNull();
  expect(s.asked).toEqual([]);
});
