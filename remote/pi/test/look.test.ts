import { expect, test } from "bun:test";
import "./pi.ts";
import * as agents from "../hic-subagents/src/look.ts";
import * as background from "../hic-background-tasks/src/look.ts";
import * as look from "../hic-core/src/look.ts";
import type { Program } from "../hic-background-tasks/src/programs.ts";
import type { Plan } from "../hic-core/src/remove.ts";
import type { Load } from "../hic-core/src/protocol.ts";

const { paint } = await import("../hic-core/src/view.ts");

const host = "chat.example.com", url = `https://${host}/code/dUDzGUggKDViMcoH`;
const plan: Plan = {
  agentDir: "/a", setup: { provider: host, address: `https://${host}` }, webAccess: "npm:pi-web-access@0.49.0", alsoIn: "", folder: { path: "/a/hic", short: "~/.pi/agent/hic", stays: false },
  extras: ["hic-agents", "hic-todos"].map((n) => ({ path: `/a/${n}`, short: `~/.pi/agent/${n}` })), packages: [],
  files: [{ path: "/a/settings.json", short: "~/.pi/agent/settings.json", what: ["the entry of this package", "the default model"], plugin: ["the entry of this package"] }, { path: "/a/auth.json", short: "~/.pi/agent/auth.json", what: ["your API key"] }],
  copies: Array.from({ length: 5 }, (_, i) => `/a/auth.json.backup-2026120${i}-101500`),
};
const program = (more: Partial<Program> = {}): Program => ({ id: "bg-1", command: "npm run dev -- --host", cwd: "/", started: 0, how: "asked", log: "/tmp/hic-bg-Ab12Cd/bg-1.log", child: undefined as never, ...more });
const blocks: Record<string, look.Block> = {
  ps: look.psTitle({ commands: true, helpers: false }), psHelpers: look.psTitle({ commands: false, helpers: true }), nothing: look.nothingRuns({ commands: true, helpers: true }), silent: look.noOutput(), problem: look.problem("bg-1 couldn't be stopped"), more: look.moreOf(1, 2), otherBash: background.otherBash(), otherAgent: agents.otherAgent(), psBoth: look.psTitle({ commands: true, helpers: true }), one: background.oneProgram(program({ ended: 41_000, why: "exit", code: 0 }), 3), someone: look.otherPerson("Sam"),
  first: look.sharing(url, "Sam"), bare: look.sharing(url, ""), notShared: look.notShared(), cantWrite: look.cantWrite("/a/state.json"),
  notReached: look.notReached(), stopped: look.stopped(), stoppedThere: look.stoppedThere(), elsewhere: look.removedElsewhere(), notSetUp: look.notSetUp(), noKey: look.noKey(host), other: look.otherServer(host), write: look.cantWrite("/a/hic/state.json"),
  ...Object.fromEntries(["key", "version", "limit", "busy", "off", "what"].map((c) => [c, look.refused(c)])), from: look.fromHic(), answered: look.answeredThere("In Redis"), halted: look.stoppedByHic(), removed: look.removed(plan, "all", [], true), plugin: look.removed({ ...plan, files: [] }, "plugin", [], false),
};

test("every block keeps the rules: short, one accent, a mark only at the beginning, no shouting", () => {
  for (const [name, b] of Object.entries(blocks)) {
    const parts = b.flatMap((r) => (r ? [...(r.mark ? [r.mark] : []), ...r.parts] : [])), lines = look.plainText(b).split("\n");
    expect([name, b.length <= 6, parts.filter((p) => p.role === "accent").length <= 1, b.slice(1).every((r) => !r?.mark), b.at(-1) !== null]).toEqual([name, true, true, true, true]);
    for (const l of lines) expect([name, l.length <= 74, /[!·]|\p{Extended_Pictographic}/u.test(l)]).toEqual([name, true, false]);
  }
});

test("the status line: the mark, whether it's on, the session, how far HIC is", () => {
  const status = (more: Partial<Parameters<typeof look.status>[0]>) => { const p = look.status({ up: true, gone: false, slow: false, ms: 32.4, title: "Shop", ...more }); return [p[0]!.role, p.map((x) => x.text).join("")]; };
  expect([status({}), status({ ms: undefined }), status({ ms: 480 }), status({ slow: true }), status({ up: false }), status({ up: false, gone: true })]).toEqual([
    ["success", "● RC ON: Shop (32ms)"], ["success", "● RC ON: Shop"], ["warning", "● RC ON: Shop (480ms)"], ["warning", "● RC ON: Shop (no answer)"], ["warning", "○ RC CONNECTING: Shop"], ["error", "○ RC OFFLINE: Shop"]]);
  const remote = look.remote({ up: false, gone: true, slow: false, ms: 32, title: "Shop" });
  expect([remote.state, remote.title, remote.behind]).toEqual([{ role: "error", text: "RC OFFLINE" }, "Shop", ""]);
  expect(look.remote({ up: true, gone: false, slow: false, ms: 480, shown: 90, title: "Shop" })).toEqual({ state: { role: "warning", text: "RC ON" }, title: "Shop", behind: " (90ms)" });
  expect(look.plainText(blocks.first!)).toBe(`✓ This session is on HIC now, for Sam\n  ${url}\n  Whoever is signed in to HIC as you can use pi here`);
});

test("how the server is doing: green what is in use, yellow with none free, and red from the left those that take turns, also with slots free", () => {
  const text = (f: look.Part[]) => f.map((p) => p.text).join(""), forms = (l: Load) => look.server(l).map(text);
  const marks = (requests: number, slots = 4, waiting = Math.max(0, requests - slots)) => look.server({ slots, requests, waiting })[0]!.filter((p) => p.text.startsWith("▌")).map((p) => `${p.role} ${p.text.length}`).join(", ");
  expect([0, 1, 3, 4, 5, 6, 8, 11].map((n) => marks(n))).toEqual(["dim 4", "success 1, dim 3", "success 3, dim 1", "warning 4", "error 1, warning 3", "error 2, warning 2", "error 4", "error 4"]);
  expect([marks(3, 4, 1), marks(2, 4, 1), marks(4, 4, 1), marks(1, 4, 3), marks(6, 4, 0)]).toEqual(["error 1, success 2, dim 1", "error 1, success 1, dim 2", "error 1, warning 3", "error 1, dim 3", "warning 4"]);
  expect([marks(1, 1), marks(2, 1), marks(8, 8), marks(3, 9)]).toEqual(["warning 1", "error 1", "warning 8", ""]);
  const said = (requests: number, slots = 4, waiting = 0) => forms({ slots, requests, waiting, watts: 450, temp: 78 })[0];
  expect([said(0), said(4), said(6, 4, 2), said(3, 4, 1), said(12, 9, 3)]).toEqual([
    "450 W  78°C  ▌▌▌▌ 0/4 slots", "450 W  78°C  ▌▌▌▌ 4/4 slots", "450 W  78°C  ▌▌▌▌ 6/4 slots (time slicing)", "450 W  78°C  ▌▌▌▌ 3/4 slots (time slicing)", "450 W  78°C  12/9 slots (time slicing)"]);
  // What goes when there's no room, one after the other.
  expect(forms({ slots: 4, requests: 6, waiting: 2, watts: 95, temp: 8 })).toEqual([" 95 W   8°C  ▌▌▌▌ 6/4 slots (time slicing)", " 95 W   8°C  ▌▌▌▌ 6/4 slots", " 95 W   8°C  ▌▌▌▌ 6/4", " 95 W  ▌▌▌▌ 6/4", "▌▌▌▌ 6/4"]);
  expect(forms({ slots: 4, requests: 1, waiting: 1, speed: 62, watts: 450, temp: 78 })).toEqual([" 62 tok/s  450 W  78°C  ▌▌▌▌ 1/4 slots (time slicing)", " 62 tok/s  450 W  78°C  ▌▌▌▌ 1/4 slots", " 62 tok/s  450 W  78°C  ▌▌▌▌ 1/4", "450 W  78°C  ▌▌▌▌ 1/4", "450 W  ▌▌▌▌ 1/4", "▌▌▌▌ 1/4"]);
  // Hot is seen: orange above 85, red above 90.
  const heat = (temp: number) => look.server({ slots: 4, requests: 0, watts: 450, temp })[0]!.find((p) => p.text.includes("°C"))!;
  expect([85, 86, 90, 91].map((n) => heat(n).role)).toEqual(["dim", "orange", "orange", "error"]);
  expect(look.server({ watts: 450, temp: 88 })[0]).toEqual([{ role: "dim", text: "450 W  " }, { role: "orange", text: "88°C" }]);
  expect(paint({ fg: (c, t) => `<${c}>${t}`, bold: (t) => t }, [{ role: "orange", text: "88°C" }, { role: "error", text: "x" }])).toBe("\u001b[38;5;208m88°C\u001b[39m<error>x");
  expect([forms({ watts: 50, temp: 40 }), forms({ temp: 40 }), forms({}), forms({ slots: 2, requests: 0 })]).toEqual([[" 50 W  40°C", " 50 W"], ["40°C"], [], ["▌▌ 0/2 slots", "▌▌ 0/2"]]);
  expect([look.server({ state: "offline" }), look.server({ state: "starting", slots: 4, requests: 1, watts: 50 })]).toEqual([[[{ role: "error", text: "model offline" }]], [[{ role: "warning", text: "model starting" }]]]);
});

test("the dialog of removing says it all, with the newest copies by name", () => {
  const d = look.removeDialog(plan), said = look.plainText(d.body);
  for (const s of ["the entry of this package, the default model", "your API key", "5 copies with a key", "auth.json.backup-20261204-101500", "and 2 older"]) expect(said).toContain(s);
  expect(d.choices.map((c) => c.value)).toEqual(["all", "keep-copies", "plugin", "no"]);
  expect(look.removeDialog({ ...plan, copies: [] }).choices.map((c) => c.value)).toEqual(["all", "plugin", "no"]);
  expect(look.plainText(look.removed(plan, "all", ["x couldn't be changed (EACCES)"], false))).toStartWith("✗ HIC is only partly removed from pi");
});

test("a command in the background: how it is, in one line of the conversation and two of the list", () => {
  const over = { ended: 170_000 } as const, now = 200_000;
  expect([program(), program({ wrote: 195_000, how: "left" }), program({ stopping: "stopped" }), program({ ...over, why: "exit", code: 0 }), program({ ...over, why: "exit", code: 1 }), program({ ...over, why: "stopped", code: 143 }), program({ ...over, why: "time", code: 137 })].map((p) => background.stateOf(p, now))).toEqual([
    "Running for 3 min, no output yet", "Running for 3 min, last output 5 s ago, left behind by a command", "Stopping…", "Done after 3 min", "Failed after 3 min, exit code 1", "Stopped after 3 min", "Ended after 3 min, its time was up"]);
  expect(background.newsLine("ended", program({ ...over, why: "exit", code: 1, command: "npm test\necho x" }))).toBe("✗ bg-1, npm test …: failed after 3 min, exit code 1");
  expect(look.newsBlock(["✗ a", "✓ b", "○ c"]).map((r) => r!.mark!.role)).toEqual(["error", "success", "warning"]);
  const rows = background.programRow(program({ ...over, why: "exit", code: 0 }), true, 12).map((r) => r.map((p) => p.text).join(""));
  expect(rows).toEqual(["→ ✓ bg-1  npm run dev…", "          Done after 3 min"]);
});

test("who can use pi is said where it matters", () => {
  const dialog = (shared: boolean) => look.plainText(look.hicDialog({ provider: host, shared, up: shared, pages: 1, ms: 32 }).body);
  expect(dialog(true)).toContain("Whoever is signed in to HIC as you can use pi here.");
  expect(dialog(true)).toContain(`${host}, 32 ms away`);
  expect(dialog(false)).not.toContain("Whoever");
});

test("/hic: how many subagents work at once, and the question for another number", () => {
  const d = look.hicDialog({ provider: host, shared: false, up: false, pages: 0, ms: undefined, helpers: 3 });
  expect([look.plainText(d.body).split("\n").at(-1), d.choices.map((c) => c.value)]).toEqual(["Subagents       3 work at once", ["share", "helpers", "remove"]]);
  expect(look.hicDialog({ provider: host, shared: false, up: false, pages: 0, ms: undefined }).choices.map((c) => c.value)).toEqual(["share", "remove"]);
  expect(look.helpersDialog(6, 8).choices.map((c) => c.label)).toEqual(["1", "2", "3 (usual)", "4", "5", "6 (now)", "7", "8"]);
  expect([look.helpersSet(6), look.helpersSet(1), look.helpersNumber(8)].map(look.plainText)).toEqual(["✓ 6 subagents work at once now\n  Change it with /hic subagents", "✓ 1 subagent works at once now\n  Change it with /hic subagents", "✗ Choose a number from 1 to 8, such as /hic subagents 6"]);
});
