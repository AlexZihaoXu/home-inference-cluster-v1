import { describe, expect, test } from "bun:test";
import { isEnglish, spoken } from "./spoken";
import { hasScript, MOST, piecesOf, scriptOf, type Sentence } from "./text";

const read = (md: string) => scriptOf(md).sentences.map((s) => s.text);
const F = "```";

describe("what is read of an answer", () => {
  for (const [what, md, said] of [
    ["headings, paragraphs and items, each its own", "# Plan\n\nWe go **now**. It's *near*.\n\n- Bread\n- Milk and `eggs`\n  1. fresh\n", ["Plan.", "We go now.", "It's near.", "Bread.", "Milk and eggs.", "fresh."]],
    ["no code block", `Run this:\n\n${F}sh\nrm -rf x\n${F}\n\nThen wait.`, ["Run this:", "Then wait."]],
    ["no indented code", "Look:\n\n    let x = 1;\n", ["Look:"]],
    ["no table", "Prices:\n\n| Item | Cost |\n|---|---|\n| Tea | 3 |\n\nThat's all.", ["Prices:", "That's all."]],
    ["a link's text, not its address", "See [the guide](https://example.com/guide?a=1) at https://example.com/x or www.example.com, please.", ["See the guide at or, please."]],
    ["an address as a link's text isn't text", "Go to [example.com/docs](https://example.com/docs).", ["Go to."]],
    ["no source marks", "It rained [S3]. Then it stopped [S1, S2][S4].", ["It rained.", "Then it stopped."]],
    ["no source marks of older answers, but a site's name in a sentence", "It rained ([NPR](https://npr.org/a), [AP](https://ap.org/b)). As [NPR](https://npr.org/a) says.", ["It rained.", "As NPR says."]],
    ["no footnotes", "True.[^1]\n\n[^1]: Says who.", ["True."]],
    ["no pictures, no HTML", "Here ![a cat](https://example.com/cat.png) it is.<br>Yes.\n\n<div>raw</div>", ["Here it is.", "Yes."]],
    ["no widgets, apps or photos", 'Try it:\n\n<widget title="Tip"><row label="Total" value="3"/></widget>\n\n<photos query="cats"/>\n\n<app title="Snake"><b>hi</b></app>\n\nDone.', ["Try it:", "Done."]],
    ["no source of a formula, but a letter or a short one", "The area $\\pi r^2$ grows with $r$, so \\(x = 5\\).\n\n$$\nE = mc^2\n$$\n\n\\[ a^2 \\]\n\nIt costs $5 and $6.", ["The area grows with r, so x = 5.", "It costs 5 dollars and 6 dollars."]],
    ["code in a sentence: names, not signs", "Use `npm install`, `foo_bar` and `a => {b[0]}`.", ["Use npm install, foo bar and."]],
    ["no emoji", "Done ✅ 👩‍💻 🇨🇦!", ["Done!"]],
    ["quotes, tasks and struck text", "> Be kind.\n\n- [x] Pack\n- [ ] ~~Fly~~ Go", ["Be kind.", "Pack.", "Fly Go."]],
    ["other scripts inside English", "The word 你好 (nǐ hǎo) means hello, and Привет too.", ["The word, nǐ hǎo, means hello, and too."]],
    ["nothing at all", `${F}js\n1\n${F}\n\n| a |\n|---|\n| b |\n\n---`, []],
  ] as Array<[string, string, string[]]>) test(what, () => expect(read(md)).toEqual(said));

  test("longer pauses after headings and paragraphs than between items, and between items than inside a sentence", () => {
    const [head, one, two, bread, milk] = scriptOf("# Plan\n\nOne. Two.\n\n- Bread\n- Milk").sentences.map((s) => s.pause) as [number, number, number, number, number];
    expect(head).toBeGreaterThan(bread);
    expect(two).toBe(head);
    expect(bread).toBeGreaterThan(one);
    expect(milk).toBe(two);
  });
  test("another language is known, whatever its script, and English with foreign words stays English", () => {
    for (const t of ["这是一个中文的回答，里面有 API 和 HIC。", "Это ответ на русском языке.", "هذه إجابة بالعربية", "Le train part de la gare et les billets sont dans une boîte.", "Der Hund und die Katze sind nicht im Haus, und das ist gut.", "El tren sale de la estación y los billetes están en una caja."]) expect([t, scriptOf(t).english]).toEqual([t, false]);
    for (const t of ["OK", "Hello there!", "The word *chat* is French for cat; 猫 is Chinese for it.", "Install Node, create a folder, run the script.", "Use de facto standards, la carte, and the en dash for the list."]) expect([t, scriptOf(t).english]).toEqual([t, true]);
    expect(isEnglish("")).toBe(true);
  });
  test("whether there is a button: the quick look agrees with the long one", () => {
    for (const [md, there] of [
      ["Hello.", true], ["Yes", true], ["42", true], ["", false], ["   \n", false], [`${F}js\nthe quick brown fox\n${F}`, false], ["| the quick brown | fox jumps over |\n|---|---|\n| a | b |", false],
      ["$$\n\\text{the quick brown fox}\n$$", false], ["https://example.com/a", false], ["🎉", false], ["[S3]", false], ["这是中文的回答", true], ['<widget title="x">\nthe quick brown fox\n</widget>', false], ["1. Take the train", true],
      [`${F}js\n1\n${F}\n\nAnd that is all there is.`, true], ["    the quick brown fox", false], ["---", false],
    ] as Array<[string, boolean]>) {
      expect([md, hasScript(md)]).toEqual([md, there]);
      const s = scriptOf(md);
      expect([md, s.sentences.length > 0 || !s.english]).toEqual([md, there]);
    }
  });
});

describe("written and said", () => {
  for (const [written, said] of [
    ["It costs $5.50, $1, $0.99 or $5M.", "It costs 5 dollars 50, 1 dollar, 99 cents or 5 million dollars."],
    ["$20–30 or €3.5 million, US$1,200", "20 to 30 dollars or 3.5 million euros, 1,200 dollars"],
    ["In 1998, 1905, 2026 and 2005", "In nineteen ninety eight, nineteen oh five, twenty twenty six and 2005"],
    ["the 1990s, 2019–2024", "the nineteen nineties, twenty nineteen to twenty twenty four"],
    ["on 2026-12-24 at 10:30 a.m. sharp", "on December 24, twenty twenty six at 10:30 AM sharp"],
    ["Dr. Lee vs. Mr. Ray, e.g. here, i.e. now, etc.", "Dr Lee versus Mr Ray, for example, here, that is, now, et cetera."],
    ["In the U.S. and the U.K. today", "In the U S and the U K today"],
    ["J. K. Rowling and George W. Bush", "J K Rowling and George W Bush"],
    ["Take vitamin C. It helps.", "Take vitamin C. It helps."],
    ["20 °C, 5 km, 1 kg, 90 km/h, 16 GB, 30 s", "20 degrees Celsius, 5 kilometers, 1 kilogram, 90 kilometers per hour, 16 gigabytes, 30 seconds"],
    ["10x faster, 3 × 4, ~5, ≥ 3, ±2", "10 times faster, 3 by 4, about 5, at least 3, plus or minus 2"],
    ["C#, C++ and Node.js", "C sharp, C plus plus and Node dot js"],
    ["Settings → General (at the top) — then wait - and see", "Settings, General, at the top — then wait — and see"],
    ["½, 1½ and 3/4; and/or, 24/7", "one half, 1 and one half and three quarters; and or, 24 7"],
    ["“Well,” she said... ‘no’!", "Well, she said… 'no'!"],
    ["Phone 555-0199-123, version 2.1.0, 3.14", "Phone 555-0199-123, version 2.1.0, 3.14"],
    ["see No. 5, Fig. 3, Dec. 24", "see number 5, figure 3, December 24"],
  ] as Array<[string, string]>) test(written, () => expect(spoken(written)).toBe(said));

  test("no signs that mean something to the voice's program, whatever comes in", () => {
    for (const t of ["<speak>hi</speak>", "[[h@l@U]]", "a | b \\ c {d}", "x\u0000\u200by"]) expect(spoken(t)).not.toMatch(/[<>[\]{}|\\\u200b]/);
  });
  test("long and odd texts take no time", () => {
    const from = performance.now();
    for (const t of ["(".repeat(5000), " - ".repeat(5000), "a.".repeat(5000), "1-".repeat(5000), ", ".repeat(5000), "$1,".repeat(3000), "A. ".repeat(3000)]) spoken(t);
    expect(performance.now() - from).toBeLessThan(1500);
  });
});

describe("pieces", () => {
  const long = "The train leaves Union Station at half past eight in the morning and arrives in Montreal shortly before two, which leaves enough time to drop your bags at the hotel and walk through the old town before dinner.";
  const texts = (s: Sentence[]) => piecesOf(s).map((p) => p.text);
  const words = (l: string[]) => l.join(" ").replace(/\s+/g, " ");
  const S = (...t: string[]): Sentence[] => t.map((text) => ({ text, pause: 0.22 }));

  test("nothing is lost or said twice, and none is longer than the server takes", () => {
    const all = scriptOf(`# Trip\n\n${long} Short. ${long}\n\n- Bread\n- Milk\n\n${"word ".repeat(300)}\n\n${long.replaceAll(" ", ", ")}`).sentences;
    const pieces = piecesOf(all);
    expect(words(pieces.map((p) => p.text))).toBe(words(all.map((s) => s.text)));
    for (const p of pieces) expect(p.text.length).toBeLessThanOrEqual(MOST * 1.15);
  });
  test("the first is short, so that it begins soon, but not so short that the next can't be ready", () => {
    expect(texts(S(long))[0]!.length).toBeLessThanOrEqual(80);
    expect(texts(S("Yes.", "It leaves at eight.", long))[0]).toBe("Yes. It leaves at eight. The train leaves Union Station");
    expect(texts([{ text: "Plan.", pause: 0.5 }, ...S("We go now.", long)])[0]).toBe("Plan. We go now. The train leaves Union Station at half past eight");
  });
  test("a heading further down keeps its pause, items of a list are said in one go", () => {
    const p = piecesOf(scriptOf(`${long}\n\n## Food\n\n- Bread\n- Milk\n- Eggs\n\nThat is all.`).sentences);
    expect(p.slice(-3)).toEqual([{ text: "Food.", pause: 0.5 }, { text: "Bread. Milk. Eggs.", pause: 0.5 }, { text: "That is all.", pause: 0.5 }]);
  });
  test("each is made before the one before it has been heard, at the measured speed", () => {
    // On our server with two processors: 0.17 s and 0.0245 s a letter to make, 17.5 letters a second to say.
    for (const md of [long, `${long} ${long}`, `Yes. ${long}`, `# Trip\n\n${long}`, "- One\n- Two\n- Three\n\n" + long, `Sure! Here it is.\n\n${long}`]) {
      let ready = 0, over = 0;
      for (const [i, p] of piecesOf(scriptOf(md).sentences).entries()) {
        ready = Math.max(ready, 0) + 0.17 + 0.1 + p.text.length * 0.0245;
        if (i) expect(ready, `${md.slice(0, 20)} ${i}`).toBeLessThanOrEqual(over);
        over = Math.max(over, ready) + p.text.length / 17.5 + p.pause;
      }
    }
  });
});
