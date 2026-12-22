import { describe, expect, test } from "bun:test";
import { PHOTO_ANSWERS, PHOTO_LINES } from "../../../dev/photo-cases.ts";
import { parseAnswer } from "@/widgets/parse";
import { toMarkdown } from "@/widgets/resolve";
import { WidgetState } from "@/widgets/state";
import { safeCut } from "./smooth";
import { type Photo, readPhotoTag } from "./photos";

const queries = (text: string, final = true) => parseAnswer(text, final).flatMap((s) => (s.kind === "photos" ? [s.tag.query] : []));
const PANDA = 'It looks like this:\n\n<photos query="red panda" count="2"/>\n\nCute.';

describe("the photos tag", () => {
  for (const [line, want] of PHOTO_LINES) {
    test(line, () => {
      const t = readPhotoTag(line);
      expect(t && [t.query, t.count]).toEqual(want);
    });
  }
  test("in an answer, not in code", () => {
    for (const [text, want] of PHOTO_ANSWERS) expect(queries(text)).toEqual(want);
  });
  test("half written: never shown as text, and the pieces keep their place", () => {
    for (let i = 0; i <= PANDA.length; i++) {
      for (const final of [false, true]) {
        const segs = parseAnswer(PANDA.slice(0, i), final);
        const text = segs.map((s) => (s.kind === "md" ? s.text : "")).join("");
        // A finished answer that ends in "<ph" is just that.
        if (!final || PANDA.slice(0, i).includes("<photos ")) expect(text).not.toContain("<");
        for (const s of segs) if (s.kind === "photos") expect([s.start, s.tag.query]).toEqual([21, "red panda"]);
      }
    }
  });
  test("a line that goes on after the tag", () => {
    expect(parseAnswer('<photos query="a"></photos> Words.', true).map((s) => (s.kind === "md" ? s.text : s.kind))).toEqual(["photos", " Words."]);
    expect(parseAnswer('<image src="x">\n\nWords.', true).map((s) => s.kind)).toEqual(["md"]);
  });
  test("the smooth reveal passes a tag at once", () => {
    const at = PANDA.indexOf("<photos");
    const end = PANDA.indexOf("/>") + 2;
    for (let n = at + 1; n < end; n++) expect(safeCut(PANDA, n, false)).toBe(end);
  });
  test("copied as titles with their pages", () => {
    const items: Photo[] = [
      { src: "/api/photos/x/0", title: "Red panda [close up]", page: "https://example.org/a_(b)", width: 3, height: 2 },
      { src: "/api/photos/x/1", title: "Another", page: "https://example.org/c", width: 3, height: 2 },
    ];
    const md = toMarkdown(parseAnswer(PANDA, true), new WidgetState("m", null), (q) => (q === "red panda" ? items : []));
    expect(md).toBe("It looks like this:\n\n- Picture: [Red panda \\[close up\\]](https://example.org/a_%28b%29)\n- Picture: [Another](https://example.org/c)\n\nCute.");
    expect(toMarkdown(parseAnswer(PANDA, true), new WidgetState("m", null))).toBe("It looks like this:\n\nCute.");
  });
});
