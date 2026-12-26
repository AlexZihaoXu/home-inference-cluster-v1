import { expect, test } from "bun:test";
import { FooterComponent } from "./pi.ts";
import type { Part } from "../hic-core/src/look.ts";
const { Footer, firstLine, secondLine } = await import("../hic-core/src/footer.ts");

const plain = (s: string) => s.replace(/\x1b\[[\d;]*m/g, "");
const none = (parts: readonly Part[]) => parts.map((p) => p.text).join("");
const roles = (parts: readonly Part[]) => parts.map((p) => `<${p.role}:${p.text}>`).join("");
const dim = (s: string) => `\x1b[2m${s}\x1b[22;39m`;
const p = (text: string): Part[] => [{ role: "muted", text }];
const on = { state: { role: "success", text: "RC ON" } as Part, title: "Desktop Home", behind: " (20ms)" };
const slots = [p("#### 6/4 slots (time slicing)"), p("#### 6/4 slots"), p("#### 6/4")];

test("the first line: pi's folder and branch, that it's shared, and the slots at the right", () => {
  const line = (text: string, name: string, width = 90, forms = slots) => firstLine(dim(text), width, { name, remote: on, forms }, none);
  const right = (left: string, r = "#### 6/4 slots (time slicing)", width = 90) => left + r.padStart(width - Bun.stringWidth(left));
  expect(line("~", "")).toBe(right("~ | RC ON: Desktop Home (20ms)"));
  expect(line("~/shop (main) • Desktop Home", "Desktop Home")).toBe(right("~/shop (main) | RC ON: Desktop Home (20ms)"));
  expect(line("~/a • b (x) • one • two", "one • two")).toBe(right("~/a • b (x) | RC ON: Desktop Home (20ms)"));
  expect(line("~/漢字 • 名前", "名前")).toBe(right("~/漢字 | RC ON: Desktop Home (20ms)"));
  expect(line("~/shop", "", 90, [])).toBe("~/shop | RC ON: Desktop Home (20ms)");
  expect(firstLine(dim("~ • x"), 40, { name: "x", remote: { ...on, state: { role: "error", text: "RC OFFLINE" }, behind: "" }, forms: [] }, roles)).toBe("<dim:~ | ><error:RC OFFLINE><dim:: Desktop Home>");
  // Not shared: pi's own, with its name.
  const own = (text: string, name: string, width: number) => firstLine(dim(text), width, { name, forms: slots }, none);
  // The mark of a shared session is only for pi's own list.
  expect([line("~ \u2022 x (remote 01234567-89ab)", "x (remote 01234567-89ab)"), own("~ \u2022 x (remote 01234567-89ab)", "x (remote 01234567-89ab)", 90)]).toEqual([line("~ \u2022 x", "x"), own("~ \u2022 x", "x", 90)]);
  expect([own("~/shop (main) • Desktop Home", "Desktop Home", 90), own("~", "", 60)]).toEqual([right("~/shop (main) • Desktop Home"), right("~", "#### 6/4 slots (time slicing)", 60)]);
  expect([39, 38, 32, 24, 13].map((w) => own("~/shop (main) • Desktop Home", "Desktop Home", w))).toEqual(["~/shop (main) • Desktop Home   #### 6/4", "~/shop (main) • Desktop Ho…   #### 6/4", "~/shop (main) • Desktop Home", "~/shop (main) • Desktop…", "~/shop (main)"]);
  // Another line than that: pi's stays.
  for (const [text, name] of [["~/shop", "x"], ["~/shop • Desktop Ho...", "Desktop Home"], [" • x", "x"], ["", ""], ["~\x1b]0;x\x07", ""], ["~/a\tb", ""]] as const) expect(line(text, name)).toBeUndefined();
});

test("the first line when it gets narrow: words, how far, the title, the folder, the slots; RC ON is always there", () => {
  const at = (width: number, folder = "~/projects/shop (main)", forms = slots) => firstLine(dim(folder), width, { name: "", remote: on, forms }, none)!;
  const wide = "~/projects/shop (main) | RC ON: Desktop Home (20ms)", short = "~/projects/shop (main) | RC ON: Desktop Home", gap = (n: number) => " ".repeat(n);
  expect([83, 82, 68, 67, 62, 61, 55].map((w) => at(w))).toEqual([
    `${wide}${gap(3)}#### 6/4 slots (time slicing)`, `${wide}${gap(17)}#### 6/4 slots`,
    `${wide}${gap(3)}#### 6/4 slots`, `${wide}${gap(8)}#### 6/4`,
    `${wide}${gap(3)}#### 6/4`, `${short}${gap(9)}#### 6/4`,
    `${short}${gap(3)}#### 6/4`,
  ]);
  expect([49, 44].map((w) => at(w))).toEqual(["…rojects/shop (main) | RC ON: Desktop…   #### 6/4", "…ts/shop (main) | RC ON: Desktop…   #### 6/4"]);
  for (const folder of ["~", "~/projects/shop (main)", `/${"long/".repeat(30)}end (branch)`, "~/漢字漢字漢字漢字漢字漢字漢字"]) for (const forms of [slots, []]) for (let w = 5; w < 130; w++) {
    const l = at(w, folder, forms);
    expect([w, Bun.stringWidth(l) <= w, l.includes("RC ON")]).toEqual([w, true, true]);
    for (const name of ["", "Desktop Home"]) expect(Bun.stringWidth(firstLine(dim(`${folder}${name ? ` • ${name}` : ""}`), w, { name, forms }, none)!)).toBeLessThanOrEqual(w);
  }
  expect([at(3), at(0)]).toEqual(["RC…", ""]);
});

const model = { provider: "chat.example.com", id: "example_nano-q4", name: "Example Nano" };
/** As pi writes it: the context can have a color of its own. */
const second = (right: string, left = "↑156k R568k ", context = "\x1b[31m92.0%/459k\x1b[39m", width = 2000) => `\x1b[2m${left}${context}\x1b[22;39m\x1b[2m${" ".repeat(Math.max(2, width - Bun.stringWidth(left + context) - Bun.stringWidth(right)))}${right}\x1b[22;39m`;

test("the second line: the model by its name", () => {
  const line = (l: string, width = 90, name = "Example Nano") => { const x = secondLine(l, width, { ...model, name }); return x && plain(x); };
  const right = (r: string, width = 90) => "↑156k R568k 92.0%/459k" + r.padStart(width - 22);
  expect(line(second("(chat.example.com) example_nano-q4 • high"))).toBe(right("(chat.example.com) Example Nano • high"));
  expect(secondLine(second("example_nano-q4"), 90, model)).toContain("\x1b[31m92.0%/459k\x1b[39m\x1b[22;39m\x1b[2m "); // pi's colors stay
  expect(line(second("example_nano-q4"))).toBe(right("Example Nano"));
  expect(line(second("example_nano-q4 • high"), 90, "漢字 Nano")).toBe(right("漢字 Nano • high", 88));
  // Narrow, as pi does it: first the provider goes, then the end.
  const at = (width: number) => line(second("(chat.example.com) example_nano-q4 • high"), width)!.slice(22);
  expect([62, 61, 43, 42, 40].map(at)).toEqual(["  (chat.example.com) Example Nano • high", `${" ".repeat(20)}Example Nano • high`, "  Example Nano • high", "  Example Nano • hi…", "  Example Nano • …"]);
  for (let w = 32; w < 130; w++) expect(Bun.stringWidth(line(second("(chat.example.com) example_nano-q4 • high"), w)!)).toBe(w);
  // Another line than that.
  for (const l of [second("other • high"), second("example_nano-q4x"), second("(else) example_nano-q4"), "one  two  three", "short", "", second("example_nano-q4").trimEnd().slice(0, 40)]) expect(line(l)).toBeUndefined();
  expect(line(second("example_nano-q4"), 28)).toBeUndefined();
});

/** pi's screen, as far as it's needed: the widgets below the editor, then the footer. */
function screen() {
  const status = new Map<string, string>(), below: { children: any[] } = { children: [] }, pis = new FooterComponent(), foot: { children: any[] } = { children: [pis] };
  const has = { name: "Desktop Home", lines: undefined as ((width: number) => string[]) | undefined, model: { ...model, ours: true } as (typeof model & { ours: boolean }) | undefined };
  pis.render = undefined as never; // (as on its class)
  delete (pis as any).render;
  const known = (width: number) => [dim(`~/shop${has.name ? ` • ${has.name}` : ""}`), second(`${has.model?.id} • high`, "↑1k ", "2%/9k", width), ...(status.size > 0 ? [[...status.values()].join(" ")] : [])];
  FooterComponent.prototype.render = (width: number) => (has.lines ?? known)(width);
  const tui = { asked: 0, requestRender() { this.asked++; }, children: [{ children: [] }, below, foot] as any[] | undefined };
  const ui = {
    theme: { fg: (_: string, t: string) => t, bold: (t: string) => t },
    setStatus: (k: string, t: string | undefined) => { if (t === undefined) status.delete(k); else status.set(k, t); },
    setWidget: (_k: string, make: ((t: typeof tui) => any) | undefined) => { below.children = make ? [make(tui)] : []; },
  } as never;
  const footer = () => new Footer({ name: () => has.name, model: () => has.model });
  return { ui, tui, status, foot, below, pis, has, known, footer, draw: (width = 70): string[] => { for (const w of below.children) expect(w.render(width)).toEqual([]); return foot.children[0]!.render(width).map(plain); } };
}
const forms = [p("310 W  78°C  1/4 slots"), p("1/4")], shared = { remote: on, status: p("● RC ON: Desktop Home (20ms)"), forms };
const lines = (a: string, b: string, c: string, d: string, width = 70) => [a + b.padStart(width - a.length), c + d.padStart(width - c.length)];

test("shared or not, with a model of ours or not", () => {
  const s = screen(), f = s.footer(), numbers = "↑1k 2%/9k", ours = "Example Nano • high";
  f.begin(s.ui);
  expect(s.draw()).toEqual(lines("~/shop • Desktop Home", "", numbers, ours).map((l) => l.trimEnd()));
  f.show({ forms });
  const alone = lines("~/shop • Desktop Home", "310 W  78°C  1/4 slots", numbers, ours);
  expect([s.draw(), s.tui.asked, s.status.size]).toEqual([alone, 1, 0]);
  f.show({ forms: [...forms] });
  expect(s.tui.asked).toBe(1); // the same
  f.show(shared);
  const all = lines("~/shop | RC ON: Desktop Home (20ms)", "310 W  78°C  1/4 slots", numbers, ours);
  expect(s.draw()).toEqual(all);
  expect([s.draw(40), s.draw(30)]).toEqual([lines("~/shop | RC ON: Desktop Home", "1/4", numbers, ours, 40), lines("~/shop | RC ON: Desktop…", "1/4", numbers, ours, 30)]);
  // One from elsewhere: nothing of the server, but that it's shared.
  const other = { provider: "else", id: "gpt", name: "gpt", ours: false }, theirs = numbers + "gpt • high".padStart(61);
  s.has.model = other;
  expect(s.draw()).toEqual(["~/shop | RC ON: Desktop Home (20ms)", theirs]);
  f.show({ forms });
  expect(s.draw()).toEqual(["~/shop • Desktop Home", theirs]);
  s.has.model = { ...model, ours: true };
  expect(s.draw()).toEqual(alone);
  s.has.name = "";
  expect(s.draw()[0]).toBe(lines("~/shop", "310 W  78°C  1/4 slots", "", "")[0]!);
  f.show({ forms: [] });
  expect(s.draw()[0]).toBe("~/shop");
});

test("afterwards the footer is as it was, also when the package was loaded again without a word", () => {
  const s = screen(), [a, b] = [s.footer(), s.footer()];
  a.begin(s.ui);
  a.show(shared);
  s.draw();
  b.begin(s.ui);
  b.show({ ...shared, forms: [p("2/4 slots")] });
  expect(s.draw()[0]).toEndWith(" 2/4 slots");
  expect(s.draw()[0]!.match(/RC ON/g)).toHaveLength(1);
  b.end();
  expect([Object.keys(s.pis), Object.getOwnPropertySymbols(s.pis), s.below.children, s.draw()[0]]).toEqual([[], [], [], "~/shop • Desktop Home"]);
  b.end();
  // Somebody else drew into it after us: theirs stays.
  b.begin(s.ui);
  s.draw();
  const ours = s.pis.render;
  s.pis.render = (w: number) => [...ours(w), "theirs"];
  b.end();
  expect(s.draw()).toEqual(["~/shop • Desktop Home", expect.stringContaining("example_nano-q4"), "theirs"]);
});

test("where pi's footer isn't what we know, it's a status as before", () => {
  const s = screen(), f = s.footer(), own = { render: () => ["mine"] }, status = "● RC ON: Desktop Home (20ms)  310 W  78°C  1/4 slots";
  s.foot.children = [own];
  f.begin(s.ui);
  f.show(shared);
  expect([s.draw(), [...s.status], Object.keys(own)]).toEqual([["mine"], [["hic", status]], ["render"]]);
  f.show({ forms });
  s.draw();
  expect([...s.status]).toEqual([["hic", "310 W  78°C  1/4 slots"]]);
  f.show({ forms: [] });
  s.draw();
  expect(s.status.size).toBe(0);
  f.show(shared);
  s.foot.children = [s.pis]; // pi's own is back
  expect([s.draw()[0], s.status.size]).toEqual(["~/shop | RC ON: Desktop Home (20ms)" + "310 W  78°C  1/4 slots".padStart(35), 0]);
  // Its first line is another one. The model's name is still found.
  s.has.lines = (w) => ["something else", ...s.known(w).slice(1)];
  s.draw();
  expect(s.draw()).toEqual(["something else", "↑1k 2%/9k" + "Example Nano • high".padStart(61), status]);
  s.has.lines = () => [];
  expect(s.draw()).toEqual([]);
  s.has.lines = () => { throw new Error("pi's own"); };
  expect(() => s.draw()).toThrow("pi's own");
  s.tui.children = undefined;
  f.end();
  expect(s.status.size).toBe(0);
});
