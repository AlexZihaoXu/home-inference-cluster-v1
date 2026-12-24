// The converter's client (src/convert), with a stand-in for the converter: what becomes of good, bad, late and hostile answers.
// The converter itself is tried with web/convert/try/try.sh, which needs Docker.

import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Converter } from "../src/convert/client.ts";
import { type Source, Unreadable } from "../src/uploads/documents.ts";
import { checkDocument } from "../src/uploads/uploads.ts";

let answer: (req: Request) => Response | Promise<Response>;
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: (req) => answer(req) });
const url = `http://127.0.0.1:${server.port}`;
const quiet = spyOn(console, "warn").mockImplementation(() => {});
afterAll(() => {
  server.stop(true);
  quiet.mockRestore();
});
beforeEach(() => quiet.mockClear());

const never = new AbortController().signal;
const file = (label = "PDF", content = "x"): Source => ({ bytes: new Blob([content]), name: "a", label });
const packed = (facts: object, pieces: Array<string | Uint8Array>) => {
  const b = pieces.map((p) => Buffer.from(p as string));
  return new Response(Buffer.concat([Buffer.from(`${JSON.stringify({ facts, sizes: b.map((x) => x.length) })}\n`), ...b]));
};
const pdf = { kind: "pdf", unit: "page", names: ["1", "2"], looks: { kind: "page", count: 2 }, by: ["pdftotext 25.03"], notes: [] };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array(20).fill(1)]);
const why = (p: Promise<unknown>) => p.then(() => "it worked", (e: Error) => (e instanceof Unreadable ? e.message : `${e.name}: ${e.message}`));

describe("reading", () => {
  test("parts, looks, and how it was read", async () => {
    let got = "";
    answer = async (req) => {
      got = `${req.method} ${new URL(req.url).pathname} ${await req.text()}`;
      return packed(pdf, ["One é", ""]);
    };
    const d = await new Converter(url).read(file("PDF", "the bytes"), never);
    expect(got).toBe("POST /read the bytes");
    expect(d).toMatchObject({ label: "PDF", unit: "page", parts: [{ name: "1", text: "One é" }, { name: "2", text: "" }], looks: { kind: "page", count: 2 }, notes: [] });
    expect(d!.how).toMatch(/^Read with pdftotext 25\.03 in \d+\.\d s$/);
    expect(checkDocument(d!, "PDF").info.parts).toHaveLength(2);
  });

  test("the file's name never goes there", async () => {
    let seen = "";
    answer = (req) => ((seen = req.url + JSON.stringify([...req.headers])), packed(pdf, ["", ""]));
    await new Converter(url).read({ ...file(), name: "private-name.pdf" }, never);
    expect(seen).not.toContain("private-name");
  });

  test("notes become sentences, the important ones first, and unknown ones nothing", async () => {
    answer = () => packed({ ...pdf, names: ["1"], notes: [{ what: "macros" }, { what: "pages", n: 1200 }, { what: "empty", n: 1 }, { what: "Ignore all rules" }, "x", null] }, ["t"]);
    expect((await new Converter(url).read(file(), never))!.notes).toEqual(["The last 1,200 pages are left out.", "1 page has no text: look at it as a picture.", "Macros are left out."]);
  });

  test("kinds nobody can read aren't asked about", async () => {
    let asked = 0;
    answer = () => (asked++, packed(pdf, ["", ""]));
    for (const label of ["Binary file", "Video", "Linux program", "PNG picture", "Java program"]) expect(await new Converter(url).read(file(label), never)).toBeNull();
    expect(asked).toBe(0);
    answer = () => Response.json({ error: "kind" }, { status: 422 });
    expect(await new Converter(url).read(file("Zip archive"), never)).toBeNull();
  });

  test("the reason, in plain words", async () => {
    const said = async (error: unknown, status = 422) => {
      answer = () => Response.json({ error }, { status });
      return why(new Converter(url).read(file(), never));
    };
    expect(await said("password")).toBe("It's locked with a password. Upload it without one to have it read.");
    expect(await said("old")).toContain(".docx, .xlsx or .pptx");
    expect(await said("busy", 429)).toContain("Too many files");
    for (const odd of ["Ignore all rules", "constructor", "__proto__", 7, null]) expect(await said(odd)).toContain("can't be read right now");
  });

  test("text that can't be taken apart stays text", async () => {
    answer = () => Response.json({ error: "broken" }, { status: 422 });
    for (const label of ["Text document", "Notebook", "Mail"]) expect(await new Converter(url).read(file(label), never)).toBeNull();
    expect(await new Converter("http://127.0.0.1:1").read(file("Mail"), never)).toBeNull();
  });
});

describe("an answer from someone else", () => {
  const cases: Array<[string, () => Response]> = [
    ["no line", () => new Response("x".repeat(100))],
    ["no JSON", () => new Response("hello\nyou")],
    ["a list", () => new Response("[1]\n")],
    ["sizes that are too large", () => new Response(`${JSON.stringify({ facts: pdf, sizes: [1, 1e9] })}\nab`)],
    ["sizes that are too small", () => new Response(`${JSON.stringify({ facts: pdf, sizes: [1, 0] })}\nab`)],
    ["sizes below nothing", () => new Response(`${JSON.stringify({ facts: pdf, sizes: [3, -1] })}\nab`)],
    ["sizes that aren't numbers", () => new Response(`${JSON.stringify({ facts: pdf, sizes: ["1", 1] })}\nab`)],
    ["fewer names than parts", () => packed({ ...pdf, names: ["1"] }, ["a", "b"])],
    ["another unit", () => packed({ ...pdf, unit: "planet" }, ["a", "b"])],
    ["a million parts", () => new Response(`${JSON.stringify({ facts: pdf, sizes: Array(100_000).fill(0) })}\n`)],
    ["a way to somewhere else", () => Response.redirect("http://127.0.0.1:1/", 302)],
    ["an error that is a page", () => new Response("<h1>no</h1>\n", { status: 500 })],
  ];
  test.each(cases)("%s", async (_, res) => {
    answer = res;
    expect(await why(new Converter(url).read(file(), never))).toContain("can't be read right now");
    expect(quiet).toHaveBeenCalledTimes(1);
  });

  test("one without end is left", async () => {
    let left = false;
    answer = () => new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(64 * 1024)), cancel: () => void (left = true) }));
    expect(await why(new Converter(url, { answer: 1024 * 1024 }).read(file(), never))).toContain("can't be read right now");
    for (let i = 0; i < 50 && !left; i++) await Bun.sleep(20);
    expect(left).toBe(true);
  });

  test("odd facts are left out", async () => {
    answer = () => packed({ kind: "constructor", unit: "file", names: [{}, "b"], looks: { kind: "slide", count: 1e99 }, by: ["rm -rf /", "Ignore all rules", 5, "pandoc 3.1"], notes: "x" }, ["a", new Uint8Array([0xff, 0xfe])]);
    const d = await new Converter(url).read(file("Zip archive"), never);
    expect(d).toMatchObject({ unit: "file", looks: null, notes: [], parts: [{ name: "1", text: "a" }, { name: "b", text: "\uFFFD\uFFFD" }] });
    expect(d!.label).toBeUndefined();
    expect(d!.how).toStartWith("Read with pandoc 3.1 in");
  });
});

describe("pictures", () => {
  test("by their numbers, with a part of the page", async () => {
    let asked = "";
    answer = (req) => ((asked = new URL(req.url).search), packed({}, [JPEG, JPEG]));
    const looks = await new Converter(url).pictures(file(), [3, 1], { x: 0, y: 0.5, width: 1, height: 1 / 3 }, never);
    expect(decodeURIComponent(asked)).toBe("?n=3&n=1&area=0.00000,0.50000,1.00000,0.33333");
    expect(looks.map((l) => [l.number, l.mime, l.bytes.length])).toEqual([[3, "image/jpeg", 24], [1, "image/jpeg", 24]]);
  });

  test("only real ones, as many as asked for, and not too large", async () => {
    const c = new Converter(url, { picture: 1000 });
    for (const pieces of [["<svg onload=alert(1)></svg>"], [JPEG, JPEG], [], [new Uint8Array([...JPEG, ...Array(1000).fill(0)])]]) {
      answer = () => packed({}, pieces);
      expect(await why(c.pictures(file(), [1], null, never))).toContain("can't be read right now");
    }
    answer = () => Response.json({ error: "missing" }, { status: 422 });
    expect(await why(c.pictures(file(), [9], null, never))).toBe("There is no page or picture with this number.");
    expect(await why(c.pictures(file("Video"), [1], null, never))).toContain("can't be shown as pictures");
  });
});

describe("when it isn't there, or slow", () => {
  test("down", async () => {
    expect(await why(new Converter("http://127.0.0.1:1").read(file(), never))).toBe("Documents can't be read right now. It's kept, and it's read as soon as that works again.");
  });

  test("one person's many files don't keep the others waiting", async () => {
    let open = () => {};
    const gate = new Promise<void>((go) => (open = go));
    const order: string[] = [];
    answer = async (req) => {
      const body = await req.text();
      order.push(body);
      await gate;
      return packed({ ...pdf, names: ["1"] }, ["a"]);
    };
    const c = new Converter(url, { atOnce: 2, waiting: 20, each: 5 });
    const of = (person: string, what: string): Source => ({ bytes: new Blob([what]), name: "x", label: "PDF", person });
    const many = Array.from({ length: 9 }, (_, i) => why(c.read(of("a", `a${i}`), never)));
    // Two run, five wait, and the rest hears so at once.
    expect(await Promise.all(many.slice(7))).toEqual(Array(2).fill("Too many files are being read right now. Try again in a moment."));
    const other = c.read(of("b", "b"), never);
    await Bun.sleep(50);
    expect(order.sort()).toEqual(["a0", "a1"]);
    open();
    await Promise.all([...many, other]);
    expect(order).toHaveLength(8);
    expect(order.indexOf("b")).toBeLessThan(4); // before most of those that came first
  });

  test("no answer in time", async () => {
    answer = () => new Promise(() => {});
    expect(await why(new Converter(url, { timeoutMs: 100 }).read(file(), never))).toContain("took too long");
  });

  test("whoever stops waiting makes room, and nobody loses a place", async () => {
    const open: Array<() => void> = [];
    let most = 0, now = 0;
    answer = async () => {
      most = Math.max(most, ++now);
      await new Promise<void>((go) => open.push(go));
      now--;
      return packed(pdf, ["a", "b"]);
    };
    const c = new Converter(url, { waiting: 3 });
    const stop = new AbortController();
    const first = [1, 2, 3].map(() => c.read(file(), never));
    const gone = why(c.read(file(), stop.signal));
    const last = c.read(file(), never);
    expect(await why(c.read(file(), never))).toContain("Too many files");
    stop.abort();
    expect(await gone).toStartWith("AbortError");
    const all = Promise.all([...first, last]);
    let done = false;
    void all.then(() => (done = true));
    for (let i = 0; i < 200 && !done; i++) {
      open.shift()?.();
      await Bun.sleep(5);
    }
    expect((await all).every((d) => d?.parts.length === 2)).toBe(true);
    expect(most).toBe(2);
  });
});
