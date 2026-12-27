// The server has one thread: whatever runs on text from outside must take time in proportion to its length. Texts made to be
// slow, 200,000 characters each; before the fixes these took from half a second to minutes.

import { describe, expect, test } from "bun:test";
import { emailKey } from "../src/accounts/store.ts";
import { Store } from "../src/db.ts";
import { delta, deltaSoFar } from "../src/files/delta.ts";
import { applyEdits, MAX_EDITS } from "../src/files/edit-diff.ts";
import { FileSpace, cleanTitle as fileTitle, makeFileTools } from "../src/files/tools.ts";
import { Files } from "../src/files/state.ts";
import { cleanPath } from "../src/files/paths.ts";
import { normalized } from "../src/files/unicode.ts";
import { cleanTitle, titleIn } from "../src/llm.ts";
import { photoTags } from "../src/photos/tag.ts";
import { htmlToMarkdown } from "../src/web/extract.ts";
import { AllowedLinks, urlsInText } from "../src/web/links.ts";
import { Pages } from "../src/web/pages.ts";
import { FetchFailed } from "../src/web/safe-fetch.ts";
import { citedIds } from "../src/web/source-ids.ts";
import { addUser } from "./helpers.ts";

const N = 200_000;
const many = (s: string, n = N) => s.repeat(Math.ceil(n / s.length));
/** Far above what it takes (a few ms), far below what it took. */
const LIMIT = 300;
function soon(what: () => unknown, limit = LIMIT) {
  const at = performance.now();
  try {
    what();
  } catch {
    // refusing it is fine too
  }
  expect(performance.now() - at).toBeLessThan(limit);
}
const MARKS = `a${many("\u0301\u0316")}`;

describe("links in a message", () => {
  const texts = {
    "closing brackets": `https://a.example/${many(")")}a`, "without https": `a.example/${many(")")}a`, slashes: `https://a.example/${many("/")}a`,
    folders: `https://a.example${many("/a")}`, "one after the other": many("http://"), "many long ones": many(`https://a.example/${"/".repeat(1900)}a `), "many short ones": many("ab.cd "),
  };
  for (const [name, text] of Object.entries(texts)) test(name, () => soon(() => new AllowedLinks().addText(text)));

  test("a very long one is cut, and what is around it is still found", () => {
    const urls = urlsInText(`see https://a.example/${"x".repeat(5000)} and https://b.example/y).`);
    expect(urls.map((u) => u.length)).toEqual([2000, 19]);
    expect(urls[1]).toBe("https://b.example/y");
  });
  test("a page with many folders above it: those next to the root", () => {
    const l = new AllowedLinks();
    l.addText(`https://a.example${"/b".repeat(500)}`);
    expect([l.has("https://a.example/"), l.has("https://a.example/b/b"), l.has(`https://a.example${"/b".repeat(500)}`)]).toEqual([true, true, true]);
    expect(l.size).toBeLessThan(60);
  });
});

describe("what a model writes", () => {
  const texts = {
    backticks: many("`"), tildes: many("~"), "runs of all lengths": Array.from({ length: 620 }, (_, i) => "`".repeat(i + 1)).join("a"), "single and double": many("` ``"),
    "open brackets": many("["), "many numbers": Array.from({ length: 25_000 }, (_, i) => `[S${i}]`).join(""), "a long list": `[${many("S1,")}`,
  };
  for (const [name, text] of Object.entries(texts)) test(`sources in it: ${name}`, () => soon(() => citedIds(text)));
  test("sources: code doesn't count, wherever it ends", () => {
    expect(citedIds("a [S1]\n```\n[S2]\n```\nb [S3, S4]; `[S5]` ``x ` [S6]`` [S1] ~~~\n~~~\n[S7]")).toEqual(["S1", "S3", "S4"]);
    expect(citedIds("one ` [S1] and ``` [S2] and `` [S3](x)")).toEqual(["S1", "S2"]);
    expect(citedIds("```")).toEqual([]);
  });
  test("a picture tag", () => {
    soon(() => photoTags(`<photos query=${many(" ")}{{>`));
    expect(photoTags(`<photos query = { "a cat" } count={3}/>`)).toEqual([{ query: "a cat", count: 3 }]);
  });
  test("a chat's title is never the model thinking aloud", () => {
    expect(titleIn("<title>Compare rooms</title>")).toBe("Compare rooms");
    expect(titleIn("I need to write a <title>short one</title>. The user says little.\n\n<title>\"Continue the talk\"</title>")).toBe("Continue the talk");
    expect(titleIn("<title>Cut off here")).toBe("Cut off here");
    expect(titleIn("Compare rooms.")).toBe("Compare rooms"); // without the mark
    expect(titleIn("天气翻译")).toBe("天气翻译");
    for (const aloud of ["I need to write a short title (2-6 words) for a conversation that starts with \"continue\"", "I need a title.\n\nThe user says little", "", "<title></title>"]) expect(titleIn(aloud)).toBeNull();
  });
  test("a long title", () => soon(() => cleanTitle(`a${many("*")}b`)));
  test("a folder's name", async () => {
    const space = new FileSpace(new Files([], []), {} as never);
    const at = performance.now();
    await makeFileTools(space).find((t) => t.name === "ls")!.execute("1", { path: `${many("/")}a` });
    expect(performance.now() - at).toBeLessThan(LIMIT);
  });

  const file = Array.from({ length: 20_000 }, (_, i) => `line ${i}`).join("\n");
  const edits = (n: number, end = "") => Array.from({ length: n }, (_, i) => ({ oldText: `line ${10_000 + i}${end}`, newText: `x${i}` }));
  test("many edits of a long file, exact and not", () => {
    soon(() => applyEdits(file, edits(MAX_EDITS), "a.txt"));
    expect(applyEdits(file, edits(MAX_EDITS), "a.txt").split("\n").slice(9_999, 10_002)).toEqual(["line 9999", "x0", "x1"]);
    soon(() => applyEdits(file.replaceAll("\n", "\u00a0\n"), edits(MAX_EDITS, " \n"), "a.txt"));
    expect(() => applyEdits(file, edits(MAX_EDITS + 1), "a.txt")).toThrow(/Too many edits/);
    expect(() => applyEdits("a b a", [{ oldText: "a", newText: "x" }], "a.txt")).toThrow(/Found 2 occurrences/);
  });
  test("many changes while they're written", () => {
    const lines = (p: string) => Array.from({ length: 1000 }, (_, i) => `${p}${i}`).join("\n");
    const list = Array.from({ length: 25 }, () => ({ oldText: lines("a"), newText: lines("b") }));
    soon(() => deltaSoFar(list, false));
    expect(deltaSoFar(list, true)).toEqual({ added: 25_000, removed: 25_000 });
    soon(() => delta(many("a\nb\n"), many("b\nc\na\n")));
  });
});

test("piles of marks on a letter aren't put in order; ordinary writing is", () => {
  for (const f of [(s: string) => emailKey(s), cleanPath, fileTitle, (s: string) => applyEdits(s, [{ oldText: "q", newText: "x" }], "a.txt")]) soon(() => f(MARKS));
  soon(() => normalized(`a${many("\uff9e\u0316")}`, "NFKC"));
  expect(normalized("e\u0301", "NFC")).toBe("é");
  expect(normalized(`e\u0301 ${"o\u0308".repeat(500)}`, "NFC")).toBe(`é ${"ö".repeat(500)}`);
});

test("searching the chats: a word that nearly fits everywhere, upper case, and no wildcards", () => {
  const store = new Store(":memory:");
  const user = addUser(store);
  const put = (content: string) => {
    const c = store.createChat(user.id, false, 600);
    store.insertMessage({ chat_id: c.id, parent_id: null, role: "user", content, thinking: "", thinking_ms: null, status: "done", error: null, effort: null, usage: null });
    return c.id;
  };
  for (let i = 0; i < 10; i++) put(many("é"));
  const [a, b] = [put("Reisen nach BERLIN"), put("50% off_now")];
  soon(() => store.searchChats(user.id, `${"é".repeat(199)}b`));
  const ids = (q: string) => store.searchChats(user.id, q).map((c) => c.id);
  expect([ids("berlin"), ids("50% OFF_"), ids("5_%"), ids("%")]).toEqual([[a], [b], [], [b]]);
  store.setTitle(a, "Trip to Spain");
  expect(ids("spain")).toEqual([a]);
  store.close();
});

describe("reading a web page", () => {
  const html = (body: string) => new TextEncoder().encode(`<html><head><title>T</title></head><body>${body}</body></html>`);

  test("deep nesting: its text, without looking for an article", () => {
    soon(() => htmlToMarkdown(`<html><body>${"<div>".repeat(5000)}x`), 3000); // it took six minutes
    expect(htmlToMarkdown(`<html><body>${"<div>".repeat(5000)}hello`).markdown).toBe("hello");
  });
  test("brackets, and addresses that aren't links", () => {
    soon(() => htmlToMarkdown(`<html><body><p>${"[".repeat(100_000)}</p>`));
    soon(() => htmlToMarkdown(`<html><body><p>${"](data:".repeat(30_000)}</p>`));
    const md = htmlToMarkdown(`<html><body><p>a <a href="javascript:x">b</a> <a href="https://c.example/">c</a> <a href="data:x,y">d</a> e</p></body></html>`).markdown;
    expect(md).toBe("a b [c](https://c.example/) d e");
  });
  test("in a process of its own", async () => {
    const page = await new Pages().extract(html(`<article>${"<p>Some text that is long enough to be an article for the reader.</p>".repeat(20)}</article>`), "text/html");
    expect(page.title).toBe("T");
    expect(page.markdown).toContain("long enough");
    expect((await new Pages().extract(new TextEncoder().encode("a\r\nb"), "text/plain")).markdown).toBe("a\nb");
    expect(new Pages().extract(new Uint8Array([1, 2, 3]), "")).rejects.toThrow("the page is not text");
  });
  test("one that takes too long is given up, others aren't held up meanwhile, and its place is free again", async () => {
    const pages = new Pages(1500);
    const at = performance.now();
    let longest = 0;
    let last = at;
    const beat = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); }, 10);
    // Turndown's own regexes are slow with these.
    const slow = () => pages.extract(html(`<p>a${"&nbsp;".repeat(N)}b</p>`), "text/html").catch((e) => e);
    const got = await Promise.all([slow(), slow(), pages.extract(html("<p>quick</p>"), "text/html")]);
    clearInterval(beat);
    for (const e of got.slice(0, 2)) expect([e instanceof FetchFailed, e.message]).toEqual([true, expect.stringMatching(/too complicated/)]);
    expect(got[2]).toMatchObject({ markdown: "quick" });
    expect(performance.now() - at).toBeLessThan(5000);
    expect(longest).toBeLessThan(LIMIT);
  });
  test("a limited number wait; one that is stopped ends at once", async () => {
    const pages = new Pages();
    const stop = new AbortController();
    const all = Array.from({ length: 12 }, () => pages.extract(html(`<p>a${"&nbsp;".repeat(N)}b</p>`), "text/html", stop.signal).then(() => "", (e) => e.message as string));
    await Bun.sleep(200);
    const at = performance.now();
    stop.abort();
    const got = await Promise.all(all);
    expect(got.filter((m) => m === "cancelled")).toHaveLength(10);
    expect(got.filter((m) => /too many pages/.test(m))).toHaveLength(2);
    expect(performance.now() - at).toBeLessThan(1000);
  });
});
