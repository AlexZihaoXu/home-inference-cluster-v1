import { expect, test } from "bun:test";
import type { FileInfo, FileStepView, PythonStepView, Step } from "@/lib/api";
import { foldSummary } from "@/lib/timeline";
import { atVersion, cardLine, cardRows, cardsOf, fileSize, hasPreview, kindOf, langOf, mediaOf, nameOf, playsAs, sameTarget, targetOf, withSteps } from "./model";

const step = (id: string, view: Partial<FileStepView>, status: Step["status"] = "done"): Step => ({ id, name: view.op ?? "write", args: {}, at: 0, status, view: status === "running" ? null : { kind: "file", op: "write", path: "a.html", ...view } });
const info = (o: Partial<FileInfo>): FileInfo => ({ path: "a.html", id: "r1", size: 1, lines: 1, versions: true, v: 1, ask: null, deleted: false, at: 5, history: [{ id: "r1", at: 5 }], ...o });

test("kinds and names", () => {
  expect(["a.html", "a.HTM", "b/c.md", "x.svg", "x.csv", "x.py", "Dockerfile", "x.txt", "x", ".env"].map(kindOf)).toEqual(["page", "page", "document", "drawing", "table", "code", "code", "text", "text", "text"]);
  expect(["a.html", "a.md", "a.svg", "a.csv", "a.js"].map(hasPreview)).toEqual([true, true, true, false, false]);
  expect([langOf("a.tsx"), langOf("a.unknown"), nameOf("a/b/c.md"), nameOf("c.md")]).toEqual(["tsx", "", "c.md", "c.md"]);
  expect([0, 999, 1500, 25_300, 2_400_000].map(fileSize)).toEqual(["0 B", "999 B", "1.5 kB", "25 kB", "2.4 MB"]);
});

test("what plays", () => {
  expect(["a.MP4", "b/c.webm", "a.mp3", "a.flac", "mp3", "a.gif", "a.ts"].map(mediaOf)).toEqual(["video", "video", "audio", "audio", null, null, null]);
  const as = (path: string, label: string, way: "binary" | "text" = "binary") => playsAs(path, { way, label });
  // By what is in the file; its name only decides where that says too little.
  expect([as("a.mp3", "Video"), as("a", "Audio"), as("a.gif", "GIF picture"), as("a.ogv", "Audio or video"), as("a.ogg", "Audio or video"), as("a.mp3", "Binary file")]).toEqual(["video", "audio", "picture", "video", "audio", "audio"]);
  expect([as("a.exe", "Binary file"), as("a.mp4", "Text", "text"), playsAs("a.mp4", undefined)]).toEqual([null, null, null]);
});

test("the running reply's changes go on top of the saved files", () => {
  const steps = [step("1", { id: "r2", v: 2, versions: true, lines: 9 }), step("2", { id: "r3", op: "edit", v: 2, versions: true, lines: 10 }), step("3", { path: "b.md", id: "r4", v: 1, versions: false, created: true }), step("4", { path: "c.md", error: "no" }, "error"), step("5", {}, "running"), step("6", { op: "read", path: "a.html" })];
  const f = withSteps([info({})], steps);
  expect(f.map((x) => [x.path, x.id, x.v, x.lines, x.history.map((h) => h.id)])).toEqual([["a.html", "r3", 2, 10, ["r1", "r3"]], ["b.md", "r4", 1, 0, []]]);
  expect(cardsOf(steps)).toEqual([{ path: "a.html", action: "edited", id: "r3", v: 2 }, { path: "b.md", action: "created", id: "r4", v: 1 }]);
  // Reloaded in the middle: the saved files already have them.
  expect(withSteps(f, steps)).toMatchObject([{ id: "r3", v: 2 }, { id: "r4" }]);
  expect(withSteps(f, steps)[0]!.history.map((h) => h.id)).toEqual(["r1", "r3"]);
});

test("a file being written takes the row of its card; one without a name waits", () => {
  const d = (id: string, path: string, text = "") => ({ id, name: "write" as const, path, text, lines: 1 });
  const cards = cardsOf([step("1", { id: "r1" })]);
  expect(cardRows(cards, [d("x", "a.html"), d("y", "b.md"), d("z", ""), d("w", "", "text")]).map((r) => [r.key, !!r.card, !!r.draft, r.growing])).toEqual([["a.html", true, true, false], ["b.md", false, true, false], ["draft-w", false, true, true]]);
});

test("what a card opens", () => {
  const f = info({ id: "r3", v: 3, history: [{ id: "r1", at: 1 }, { id: "r2", at: 2 }, { id: "r3", at: 3 }] });
  expect(targetOf({ path: "a.html", id: "r2" }, [f])).toEqual({ path: "a.html", id: "r2" });
  expect(targetOf({ path: "a.html", id: "r3" }, [f])).toEqual({ path: "a.html", id: null });
  expect(targetOf({ path: "a.html", id: "r2" }, [{ ...f, versions: false, history: [] }])).toEqual({ path: "a.html", id: null });
  expect(targetOf({ path: "gone", id: "r2" }, [f])).toEqual({ path: "gone", id: null });
  expect(sameTarget({ path: "a", id: null }, { path: "a", id: null })).toBe(true);
  expect(sameTarget({ path: "a", id: null }, null)).toBe(false);
  expect(cardLine({ path: "a.html", action: "edited", id: "r2", v: 2 }, f)).toBe("Page, edited, version 2");
  expect(cardLine({ path: "a.html", action: "edited", id: "r2", v: 2 }, { ...f, title: "My Page" })).toBe("a.html, edited, version 2");
  expect(cardLine({ path: "a.html", action: "created", id: "r1", v: 1 }, { ...f, deleted: true })).toBe("Page, created, deleted since");
});

test("the folded line counts files, not calls", () => {
  const steps = [step("1", { id: "r1" }), step("2", { op: "edit", id: "r2" }), step("3", { op: "read", path: "b.md" }), step("4", { path: "../x", error: "no" }, "error")];
  expect(foldSummary({ thought: true, thinkingMs: 2000, steps }).map((x) => x.text).join(" · ")).toBe("Thought for 2 s · 2 files");
  expect(foldSummary({ thought: false, thinkingMs: null, steps: [step("1", { op: "ls", path: "" })] }).map((x) => x.text).join(" · ")).toBe("1 step");
});

test("moves and copies of the running reply", () => {
  const steps = [step("1", { path: "x/a.md", id: "r1", v: 1, versions: false, created: true }), step("2", { op: "move", path: "x", to: "y" }), step("3", { op: "copy", path: "uploads/big.bin", to: "b.bin", id: "r2", v: 1, label: "Binary file" })];
  const big = info({ path: "uploads/big.bin", id: "u", upload: { id: "u", way: "binary", label: "Binary file", about: "", mime: "" } });
  for (const saved of [[big], withSteps([big], steps)]) {
    const f = withSteps(saved, steps);
    expect(f.map((x) => [x.path, x.id, x.upload?.id]).sort()).toEqual([["b.bin", "r2", "u"], ["uploads/big.bin", "u", "u"], ["y/a.md", "r1", undefined]]);
  }
  expect(cardsOf(steps).map((c) => [c.path, c.action])).toEqual([["y/a.md", "created"], ["b.bin", "created"]]);
  expect(cardLine({ path: "b.bin", action: "created", id: "r2", v: 1 }, big)).toBe("Binary file, created");
});

test("what Python made: a file that isn't text is one of its kind, also in older versions", () => {
  const ran = (id: string, ...made: NonNullable<PythonStepView["made"]>): Step => ({ id, name: "run_python", args: {}, at: 0, status: "done", view: { kind: "python", ended: "done", how: "Python", made } });
  const book = (id: string, v: number) => ({ path: "budget.xlsx", id, size: 5000 + v, lines: 3, versions: true, v, created: v === 1, upload: `u${v}`, label: "Excel workbook", way: "document" as const });
  const steps = [ran("1", book("r1", 1), { path: "notes.txt", id: "r2", size: 4, lines: 1, versions: false, v: 1, created: true }), ran("2", book("r3", 2))];
  const [f, notes] = withSteps([], steps);
  expect([f!.upload?.id, f!.upload?.label, f!.size, f!.history.map((h) => h.upload?.id), notes!.upload]).toEqual(["u2", "Excel workbook", 5002, ["u1", "u2"], undefined]);
  expect(cardsOf(steps)).toEqual([{ path: "budget.xlsx", action: "created", id: "r3", v: 2 }, { path: "notes.txt", action: "created", id: "r2", v: 1 }]);
  expect(cardLine({ path: "budget.xlsx", action: "edited", id: "r3", v: 2 }, f)).toBe("Excel workbook, edited, version 2");
  expect([atVersion(f!, "r1").upload?.id, atVersion(f!, "r1").size, atVersion(f!, "r1").id, atVersion(f!, null)]).toEqual(["u1", 5001, "r3", f!]);
  // A text took its place: the older version is still what it was.
  const text = withSteps([f!], [step("3", { path: "budget.xlsx", id: "r4", v: 3, versions: true })])[0]!;
  expect([text.upload, atVersion(text, "r3").upload?.id]).toEqual([undefined, "u2"]);
  // Reloaded in the middle: what the server sent stays.
  expect(withSteps([f!], steps)[0]).toEqual(f!);
});
