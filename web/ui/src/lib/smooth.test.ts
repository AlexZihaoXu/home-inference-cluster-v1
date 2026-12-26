// Smooth streaming: the reveal spring, the Markdown-safe cut, the fade clock and the span wrapping
// (run with `bun test src` in web/ui).

import { describe, expect, test } from "bun:test";
import { animateLetters, FadeClock, graphemeCut, safeCut, softLag, stepReveal, wrapYoungText, type RevealState } from "./smooth";
import { ONCE_A_SECOND, SMOOTH } from "./smooth-config";

/** Run the spring against target(t) at a fixed frame rate; returns samples [t, x]. */
function simulate(fps: number, seconds: number, target: (t: number) => number, finishing = () => false, rate = () => 300) {
  let s: RevealState = { x: 0, v: 0 };
  const dt = 1 / fps;
  const out: Array<[number, number]> = [];
  for (let t = dt; t <= seconds + 1e-9; t += dt) {
    s = stepReveal(s, { target: target(t), dt, rate: rate(), finishing: finishing() });
    out.push([t, s.x]);
  }
  return { s, out };
}
const at = (out: Array<[number, number]>, t: number) => out.reduce((best, p) => (Math.abs(p[0] - t) < Math.abs(best[0] - t) ? p : best))[1];

test("text that comes once a second flows evenly at its own pace", () => {
  let s: RevealState = { x: 0, v: 0 }, got = 0, rate = 0;
  const dt = 1 / 60, speeds: number[] = [], c = ONCE_A_SECOND;
  for (let i = 0; i < 1200; i++) {
    const grew = i % 60 === 0 ? 150 : 0, before = s.x;
    got += grew;
    rate += (grew / dt - rate) * (1 - Math.exp(-dt / c.rateTauS));
    s = stepReveal(s, { target: got, dt, rate, finishing: false }, c);
    if (i > 400) speeds.push((s.x - before) / dt / 150);
  }
  expect(Math.min(...speeds)).toBeGreaterThan(0.7);
  expect(Math.max(...speeds)).toBeLessThan(1.3);
});

describe("stepReveal (spring)", () => {
  test("converges to a fixed target and stops exactly on it", () => {
    const { s } = simulate(60, 1.5, () => 40);
    expect(s.x).toBe(40);
    expect(s.v).toBe(0);
  });

  test("never passes the received length and never moves backward", () => {
    // Bursty arrivals: 30 characters every 120 ms, then the stream stops.
    const target = (t: number) => Math.min(600, 30 * Math.floor(t / 0.12 + 1));
    let s: RevealState = { x: 0, v: 0 };
    let prev = 0;
    for (let i = 0; i < 400; i++) {
      const T = target(i / 60);
      s = stepReveal(s, { target: T, dt: 1 / 60, rate: 250, finishing: false });
      expect(s.x).toBeLessThanOrEqual(T);
      expect(s.x).toBeGreaterThanOrEqual(prev);
      expect(s.v).toBeGreaterThanOrEqual(0);
      prev = s.x;
    }
    expect(s.x).toBe(600);
  });

  test("smooths clumps into an even flow (no stalls between bursts once moving)", () => {
    // 40 characters every 150 ms ≈ 267 chars/s; the per-frame advance should stay within a band.
    const target = (t: number) => 40 * Math.floor(t / 0.15 + 1);
    const { out } = simulate(60, 3, target, () => false, () => 267);
    const steps = out.slice(60).map((p, i, a) => (i ? p[1] - a[i - 1]![1] : 0)).slice(1);
    const min = Math.min(...steps);
    const max = Math.max(...steps);
    expect(min).toBeGreaterThan(0); // never frozen
    expect(max / (267 / 60)).toBeLessThan(2.2); // no frame jumps more than ~2× the average pace
  });

  test("frame-rate independent: 30, 60 and 144 fps follow the same path", () => {
    const target = (t: number) => Math.floor(t * 300); // a steady stream, 300 chars/s
    const a = simulate(30, 2, target).out;
    const b = simulate(60, 2, target).out;
    const c = simulate(144, 2, target).out;
    for (const t of [0.5, 1, 1.5, 2]) {
      expect(Math.abs(at(a, t) - at(b, t))).toBeLessThan(4);
      expect(Math.abs(at(c, t) - at(b, t))).toBeLessThan(4);
    }
    const step = simulate(30, 0.4, () => 100).out;
    const step2 = simulate(120, 0.4, () => 100).out;
    expect(Math.abs(at(step, 0.2) - at(step2, 0.2))).toBeLessThan(1.5);
  });

  test("a steady stream trails by about 2/ω seconds", () => {
    const { out } = simulate(60, 3, (t) => t * 300);
    const lagS = (3 * 300 - at(out, 3)) / 300;
    expect(lagS).toBeGreaterThan(1.5 / SMOOTH.omega);
    expect(lagS).toBeLessThan(2.5 / SMOOTH.omega);
  });

  test("catch-up: after a big burst the lag drops below the soft cap within ~0.3 s", () => {
    // Caught up at 100, then 700 characters arrive at once (a stall that resumes).
    let s: RevealState = { x: 100, v: 0 };
    const soft = softLag(300);
    let t = 0;
    while (800 - s.x > soft && t < 2) {
      s = stepReveal(s, { target: 800, dt: 1 / 60, rate: 300, finishing: false });
      t += 1 / 60;
    }
    expect(t).toBeLessThan(0.3);
  });

  test("hard cap: never more than hardLagChars behind", () => {
    const s = stepReveal({ x: 0, v: 0 }, { target: 5000, dt: 1 / 60, rate: 300, finishing: false });
    expect(5000 - s.x).toBeLessThanOrEqual(SMOOTH.hardLagChars);
  });

  test("finishing reveals the rest faster than the streaming spring", () => {
    const run = (finishing: boolean) => {
      let s: RevealState = { x: 0, v: 0 };
      let n = 0;
      while (s.x < 60 && n < 600) {
        s = stepReveal(s, { target: 60, dt: 1 / 60, rate: 0, finishing });
        n++;
      }
      return n;
    };
    expect(run(true)).toBeLessThan(run(false));
    expect(run(true) / 60).toBeLessThan(0.35);
  });

  test("long frames are clamped (a background tab doesn't teleport)", () => {
    const a = stepReveal({ x: 0, v: 0 }, { target: 300, dt: 5, rate: 300, finishing: false });
    const b = stepReveal({ x: 0, v: 0 }, { target: 300, dt: SMOOTH.maxDtS, rate: 300, finishing: false });
    expect(a).toEqual(b);
  });
});

describe("safeCut (Markdown)", () => {
  test("plain text cuts where asked", () => {
    expect(safeCut("Hello world", 5, false)).toBe(5);
  });
  test("at the received end, trailing syntax waits (\"**\" alone never shows)", () => {
    const t = "Done.\n\n**";
    expect(safeCut(t, t.length, false)).toBe(t.indexOf("**"));
    expect(safeCut(t, t.length, true)).toBe(t.length);
    expect(safeCut("Plain text", 10, false)).toBe(10);
  });
  test("never ends on half an emphasis marker", () => {
    const t = "Some **bold** text";
    expect(safeCut(t, 6, false)).toBe(8); // "Some *" → "Some **b"
    expect(safeCut(t, 12, false)).toBe(14); // "Some **bold*" → "Some **bold** "
    expect(safeCut("Some **", 6, false)).toBe(5); // nothing after it yet: hold back
    expect(safeCut("Some **", 6, true)).toBe(7); // the text is final: show it
  });
  test("skips a complete link destination", () => {
    const t = "See [the docs](https://example.com/a/very/long/path) now";
    const close = t.indexOf(")") + 1;
    expect(safeCut(t, t.indexOf("](") + 5, false)).toBeGreaterThanOrEqual(close);
    expect(safeCut(t, t.indexOf("]") + 1, false)).toBeGreaterThan(t.indexOf("]") + 2); // never "[the docs]"
  });
  test("link text waits for the whole link, then shows at once", () => {
    expect(safeCut("See [the do", 9, false)).toBe(4);
    expect(safeCut("See [the docs](https://x.y", 9, false)).toBe(4);
    const t = "See [the docs](https://x.y) now";
    expect(safeCut(t, 9, false)).toBe(t.indexOf(")") + 2);
    expect(safeCut("See [the do", 9, true)).toBe(11); // final: nothing to wait for
    expect(safeCut("a [b] c", 3, false)).toBe(4); // brackets without a link: no hold
    expect(safeCut("See [the do\nnext", 9, false)).toBe(9); // never closed on its line
  });
  test("list, heading and quote markers come with their first letter", () => {
    expect(safeCut("Intro\n- item", 7, false)).toBe(9); // "Intro\n-" → "Intro\n- i"
    expect(safeCut("Intro\n12. item", 8, false)).toBe(11);
    expect(safeCut("## Title", 2, false)).toBe(4);
    expect(safeCut("Intro\n- ", 7, false)).toBe(6); // marker only so far: hold at the line start
    expect(safeCut("Intro\n---\nNext", 7, false)).toBe(10); // a rule shows whole
  });
  test("fence lines show whole (no flickering language label)", () => {
    const t = "Code:\n```typescript\nconst a = 1;\n```\n";
    expect(safeCut(t, 9, false)).toBe(t.indexOf("const"));
    expect(safeCut("Code:\n```types", 9, false)).toBe(6);
  });
  test("a table header waits for its separator line", () => {
    const t = "Intro\n| A | B |\n|---|---|\n| 1 | 2 |\n";
    const sepEnd = t.indexOf("| 1");
    expect(safeCut(t, 9, false)).toBe(sepEnd);
    expect(safeCut("Intro\n| A | B |\n|--", 9, false)).toBe(6);
    expect(safeCut(t, sepEnd + 3, false)).toBe(sepEnd + 3); // body rows reveal normally
  });
  test("a ``double-backtick`` code span shows whole", () => {
    const t = "Use `` a ` b `` here";
    expect(safeCut(t, 7, false)).toBe(t.indexOf(" here") + 1);
    expect(safeCut("Use `` a ` b", 9, false)).toBe(4);
    expect(safeCut("Use `` a\nnext", 7, false)).toBe(7); // never closed on its line: no hold
  });
  test("never splits an emoji", () => {
    const t = "Hi 👋🏽 there";
    expect(graphemeCut(t, 4)).toBe(t.indexOf(" there"));
    expect(safeCut(t, 5, false)).toBe(t.indexOf(" there"));
  });
  test("always within [0, length]", () => {
    const t = "**a** [b](c) `d` > e\n- f\n| g |\n|---|\n";
    for (let n = 0; n <= t.length + 3; n++) {
      for (const final of [false, true]) {
        const c = safeCut(t, n, final);
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(t.length);
      }
    }
  });
});

describe("FadeClock", () => {
  test("letters are young for fadeMs + keepMs, then forgotten", () => {
    const c = new FadeClock(300, 50, 1);
    c.add(10, 20, 0, 0);
    c.tick(0);
    expect(c.born(5)).toBeNull(); // older than anything recorded
    expect(c.born(15)).toBe(0);
    c.tick(320);
    expect(c.born(15)).toBe(0); // still has its element (keepMs)
    expect(c.youngFrom).toBe(10);
    c.tick(350);
    expect(c.youngFrom).toBe(Infinity);
    expect(c.born(15)).toBeNull();
  });
  test("birth times are rounded down to their group slot, and expire together", () => {
    const c = new FadeClock(300, 50, 25);
    c.add(0, 4, 0, 40);
    c.tick(40);
    expect([0, 1, 2, 3].map((i) => c.born(i))).toEqual([0, 0, 25, 25]);
    c.tick(370); // letter 1 (raw 20) would be past 350, letter 2 (raw 30) not: by slot, 0–1 are done
    expect([0, 1, 2, 3].map((i) => c.born(i))).toEqual([null, null, 25, 25]);
  });
  test("letters of one frame are spread over the frame; a letter's time never changes", () => {
    const c = new FadeClock(300, 50, 1);
    c.add(0, 4, 0, 16);
    c.tick(16);
    const first = [0, 1, 2, 3].map((i) => c.born(i));
    expect(first).toEqual([4, 8, 12, 16]);
    c.add(4, 8, 16, 32);
    c.tick(100);
    expect([0, 1, 2, 3].map((i) => c.born(i))).toEqual(first);
  });
});

describe("animateLetters", () => {
  // A minimal stand-in for the DOM: blocks with letter elements that record their animation.
  type Anim = { duration: number; startTime: number | null };
  const letter = (i: number) => {
    const el = { tagName: `SD-${i}`, classList: { contains: () => true }, lastElementChild: null, previousElementSibling: null as unknown, anims: [] as Anim[], animate: (_k: unknown, o: { duration: number }) => { const a = { duration: o.duration, startTime: null }; el.anims.push(a); return a; } };
    return el;
  };
  const block = (els: ReturnType<typeof letter>[]) => {
    els.forEach((e, i) => (e.previousElementSibling = els[i - 1] ?? null));
    return { classList: { contains: () => false }, lastElementChild: els.at(-1) ?? null, previousElementSibling: null };
  };
  test("each new letter fades once, starting when it appeared", () => {
    const c = new FadeClock(300, 50, 1);
    c.add(0, 4, 0, 16);
    c.tick(16);
    const els = [0, 1, 2, 3].map(letter);
    const root = { lastElementChild: block(els) };
    expect(animateLetters(root as never, c, SMOOTH)).toBe(4);
    expect(els.map((e) => e.anims[0]!.startTime)).toEqual([4, 8, 12, 16]);
    expect(els[0]!.anims[0]!.duration).toBe(SMOOTH.fadeMs);
    expect(animateLetters(root as never, c, SMOOTH)).toBe(0); // already started: not again
    expect(els.every((e) => e.anims.length === 1)).toBe(true);
  });
  test("a re-created element continues from the same moment", () => {
    const c = new FadeClock(300, 50, 1);
    c.add(0, 2, 0, 16);
    c.tick(200);
    const again = letter(1);
    animateLetters({ lastElementChild: block([again]) } as never, c, SMOOTH);
    expect(again.anims[0]!.startTime).toBe(16); // not 200: it's 184 ms into its fade already
  });
});

describe("wrapYoungText", () => {
  type N = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: N[] };
  const el = (tagName: string, ...children: N[]): N => ({ type: "element", tagName, properties: {}, children });
  const tx = (value: string): N => ({ type: "text", value });
  const faded = (n: N): N[] => [
    ...((n.properties?.className as string[] | undefined)?.includes("sd-fade") ? [n] : []),
    ...(n.children ?? []).flatMap(faded),
  ];
  const textOf = (n: N): string => (n.type === "text" ? n.value! : (n.children ?? []).map(textOf).join(""));
  // Everything from `young` on is fading.
  // Each letter has its own birth time, so each gets its own element.
  const params = (source: string, young: number, start = 0) => ({ source, start, youngFrom: young, born: (i: number) => (i >= young ? i : null) });

  test("wraps only the newest letters, one element per birth time, keyed by the first letter's index", () => {
    const source = "Hello there, this is new";
    const tree = { type: "root", children: [el("p", tx(source))] } as N;
    wrapYoungText(tree as never, params(source, 20));
    const p = tree.children![0]!;
    expect(p.children![0]).toEqual(tx("Hello there, this is"));
    const f = faded(tree);
    expect(f.map((n) => n.tagName)).toEqual(["sd-20", "sd-21", "sd-22", "sd-23"]);
    expect(f.map(textOf)).toEqual([" ", "n", "e", "w"]);
    expect(textOf(tree)).toBe(source);
  });

  test("a formula fades whole, from when its end appeared, and its letters aren't wrapped", () => {
    // Rendered form of "a $$x^2$$ b" (KaTeX markup reduced to its shape).
    const source = "a $$x^2$$ b";
    const formula: N = {
      type: "element",
      tagName: "span",
      properties: { className: ["math", "math-inline"], dataTex: "x^2" },
      children: [el("span", el("span", tx("x")), el("span", tx("2")))],
    };
    const tree = { type: "root", children: [el("p", tx("a "), formula, tx(" b"))] } as N;
    wrapYoungText(tree as never, params(source, 2));
    const f = faded(tree);
    // The formula's wrapper is named after the formula's end (index 7 = after "x^2"), then " b".
    expect(f.map((n) => n.tagName)).toEqual(["sd-7", "sd-9", "sd-10"]);
    expect(f[0]!.children![0]).toBe(formula);
    expect(textOf(tree)).toBe("a x2 b");
  });

  test("a display formula's wrapper is a block", () => {
    const source = "$$\nE\n$$";
    const formula: N = { type: "element", tagName: "div", properties: { className: ["math", "math-display"], dataTex: "E" }, children: [tx("E")] };
    const tree = { type: "root", children: [formula] } as N;
    wrapYoungText(tree as never, params(source, 0));
    expect(faded(tree)[0]!.properties!.className).toEqual(["sd-fade", "sd-block"]);
  });

  test("toClock maps rewritten positions to the clock's text", () => {
    // Normalized "a $$x$$ b" from the original "a $x$ b": " b" is at 7 here, 5 in the original.
    const source = "a $$x$$ b";
    const toClock = (i: number) => (i <= 2 ? i : i <= 4 ? 3 : i <= 5 ? i - 1 : i - 2);
    const tree = { type: "root", children: [el("p", tx("a "), { type: "element", tagName: "span", properties: { className: ["math"], dataTex: "x" }, children: [tx("x")] }, tx(" b"))] } as N;
    wrapYoungText(tree as never, { ...params(source, 5), toClock });
    expect(faded(tree).map((n) => n.tagName)).toEqual(["sd-5", "sd-6"]);
  });

  test("the same letter gets the same element on the next render", () => {
    const render = (source: string, young: number) => {
      const tree = { type: "root", children: [el("p", tx(source))] } as N;
      wrapYoungText(tree as never, params(source, young));
      return faded(tree).map((n) => `${n.tagName}:${textOf(n)}`);
    };
    const a = render("Hello wor", 6);
    const b = render("Hello world", 7); // two more letters; "w" is done
    expect(b.slice(0, 2)).toEqual(a.slice(1)); // "o" and "r" keep their tags
  });

  test("matches text across inline elements (bold, link, inline code)", () => {
    const source = "Read **the** [docs](https://x.y/z) and `npm i`";
    const tree = {
      type: "root",
      children: [el("p", tx("Read "), el("strong", tx("the")), tx(" "), el("a", tx("docs")), tx(" and "), el("code", tx("npm i")))],
    } as N;
    wrapYoungText(tree as never, params(source, source.indexOf("docs")));
    expect(textOf(tree)).toBe("Read the docs and npm i");
    expect(faded(tree).map(textOf).join("")).toBe("docs and npm i"); // every young letter (inline code too), no older one
    expect(faded(tree)[0]!.tagName).toBe(`sd-${source.indexOf("docs")}`); // placed by its source position
    expect(tree.children![0]!.children!.slice(0, 3)).toEqual([tx("Read "), el("strong", tx("the")), tx(" ")]); // untouched
  });

  test("code blocks are left alone", () => {
    const source = "```js\nconst a = 1;\n```";
    const tree = { type: "root", children: [el("pre", el("code", tx("const a = 1;\n")))] } as N;
    wrapYoungText(tree as never, params(source, 0));
    expect(faded(tree)).toEqual([]);
  });

  test("nothing young: no change", () => {
    const source = "Old text";
    const tree = { type: "root", children: [el("p", tx(source))] } as N;
    const before = JSON.stringify(tree);
    expect(wrapYoungText(tree as never, params(source, Infinity))).toBe(0);
    expect(JSON.stringify(tree)).toBe(before);
  });

  test("uses the block's position in the whole text", () => {
    const source = "Second paragraph";
    const tree = { type: "root", children: [el("p", tx(source))] } as N;
    // The block starts at 100 in the clock's text; letters from 110 on are young.
    wrapYoungText(tree as never, params(source, 110, 100));
    expect(faded(tree).map(textOf).join("")).toBe(source.slice(10));
    expect(faded(tree)[0]!.tagName).toBe("sd-110");
  });

  test("emoji are wrapped whole", () => {
    const source = "Wave 👋🏽";
    const tree = { type: "root", children: [el("p", tx(source))] } as N;
    wrapYoungText(tree as never, params(source, 4));
    expect(faded(tree).map(textOf)).toEqual([" ", "👋🏽"]);
  });

  test("letters born together share one element; groups stay put as the text grows", () => {
    const born = (i: number) => (i < 6 ? null : i < 9 ? 100 : 125); // "wor" in one slot, "ld" in the next
    const render = (source: string) => {
      const tree = { type: "root", children: [el("p", tx(source))] } as N;
      wrapYoungText(tree as never, { source, start: 0, youngFrom: 6, born });
      return faded(tree).map((n) => `${n.tagName}:${textOf(n)}`);
    };
    expect(render("Hello wor")).toEqual(["sd-6:wor"]);
    expect(render("Hello world")).toEqual(["sd-6:wor", "sd-9:ld"]);
  });

  test("a group never spans two text nodes", () => {
    const source = "a **bc** d";
    const tree = { type: "root", children: [el("p", tx("a "), el("strong", tx("bc")), tx(" d"))] } as N;
    wrapYoungText(tree as never, { source, start: 0, youngFrom: 0, born: () => 0 });
    expect(faded(tree).map((n) => `${n.tagName}:${textOf(n)}`)).toEqual(["sd-0:a ", "sd-4:bc", "sd-8: d"]);
  });
});

describe("safeCut and widgets", () => {
  const head = "Hi.\n\n";
  test("an app is passed as a whole, also while it's written", () => {
    const t = `${head}<app title="x">\n<p>**a** [b`;
    expect(safeCut(t, head.length + 3, false)).toBe(t.length);
    const done = `${t}</p>\n</app>\n\nMore`;
    expect(safeCut(done, head.length + 3, false)).toBe(done.length - "\n\nMore".length);
  });
  test("inside a widget any place will do, but not after half a marker", () => {
    const t = `${head}<widget>\n<note>So **bold** it is</note>`;
    const at = t.indexOf("**bold");
    expect(safeCut(t, at + 1, false)).toBe(at);
    expect(safeCut(t, at + 4, false)).toBe(at + 4);
  });
  test("a citation in a widget waits until it's complete", () => {
    const t = `${head}<widget>\n<note>From shops [S3, S`;
    const at = t.indexOf("[S3");
    for (let n = at; n <= t.length; n++) expect(safeCut(t, n, false)).toBe(at);
    expect(safeCut(`${t}5].`, at + 2, false)).toBe(t.length + 2);
  });
  test("signs in a widget don't hold the text after it", () => {
    const t = `${head}<widget>\n<row label="$" value={"$" + [1, 2][0]}/>\n</widget>\n\nThen this.`;
    expect(safeCut(t, t.length - 3, false)).toBe(t.length - 3);
  });
});
