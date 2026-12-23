import { expect, test } from "bun:test";
import * as look from "../src/look.ts";
import type { Plan } from "../src/remove.ts";

const code = { code: "K742QM", until: new Date(2026, 0, 1, 15, 42).getTime(), left: 4 }, host = "chat.example.com", url = `https://${host}/code/dUDzGUggKDViMcoH`;
const plan: Plan = {
  agentDir: "/a", setup: { provider: host, address: `https://${host}` }, webAccess: "npm:pi-web-access@0.49.0", alsoIn: "", folder: { path: "/a/hic", short: "~/.pi/agent/hic", stays: false },
  files: [{ path: "/a/settings.json", short: "~/.pi/agent/settings.json", what: ["the entry of this package", "the default model"], plugin: ["the entry of this package"] }, { path: "/a/auth.json", short: "~/.pi/agent/auth.json", what: ["your API key"] }],
  copies: Array.from({ length: 5 }, (_, i) => `/a/auth.json.backup-2026120${i}-101500`),
};
const blocks: Record<string, look.Block> = {
  first: look.sharing(url, "Sam", code), wrong: look.sharing(url, "Sam", code, true), again: look.sharing(url, "Sam"), small: look.codeOnly(code), smallWrong: look.codeOnly(code, true), code: look.showCode(code), right: look.codeRight(), usedUp: look.codeUsedUp(), over: look.codeOver(),
  notReached: look.notReached(), stopped: look.stopped(), stoppedThere: look.stoppedThere(), repliesOff: look.repliesOff(), elsewhere: look.removedElsewhere(), notSetUp: look.notSetUp(), noKey: look.noKey(host), other: look.otherServer(host), write: look.cantWrite("/a/hic/state.json"),
  ...Object.fromEntries(["key", "version", "limit", "busy", "off", "what"].map((c) => [c, look.refused(c)])), from: look.fromHic(), answered: look.answeredThere("In Redis"), halted: look.stoppedByHic(), removed: look.removed(plan, "all", [], true), plugin: look.removed({ ...plan, files: [] }, "plugin", [], false),
};

test("every block keeps the rules: short, one accent, a mark only at the beginning, no shouting", () => {
  for (const [name, b] of Object.entries(blocks)) {
    const parts = b.flatMap((r) => (r ? [...(r.mark ? [r.mark] : []), ...r.parts] : [])), lines = look.plainText(b).split("\n");
    expect([name, b.length <= 6, parts.filter((p) => p.role === "accent").length <= 1, b.slice(1).every((r) => !r?.mark), b.at(-1) !== null]).toEqual([name, true, true, true, true]);
    for (const l of lines) expect([name, l.length <= 74, /[!·]|\p{Extended_Pictographic}/u.test(l)]).toEqual([name, true, false]);
  }
});

test("what changes does so at the end of its line", () => {
  const status = (s: Partial<Parameters<typeof look.status>[0]>) => look.status({ up: true, tried: true, replies: false, pages: 0, ...s }).map((p) => p.text).join("");
  expect([status({}), status({ replies: true }), status({ replies: true, pages: 1 }), status({ pages: 2 }), status({ up: false }), status({ up: false, tried: false })]).toEqual([
    "● Shared with HIC", "● Shared with HIC, replies on", "● Shared with HIC, replies on, 1 viewer", "● Shared with HIC, 2 viewers", "○ Shared with HIC, not connected", "○ Shared with HIC, connecting"]);
  expect(look.plainText(blocks.first!)).toBe(`✓ This session is on HIC now, for Sam\n  ${url}\n\n  To reply from there, type this code on the page\n  K7 42 QM   until 15:42\n  Whoever is signed in to HIC as you can then use pi here`);
  expect(look.plainText(blocks.wrong!).length).toBeGreaterThan(0);
  expect(look.plainText(blocks.small!)).toBe("K7 42 QM   for replies until 15:42");
  expect(blocks.wrong!.length).toBe(blocks.first!.length);
});

test("the dialog of removing says it all, with the newest copies by name", () => {
  const d = look.removeDialog(plan), said = look.plainText(d.body);
  for (const s of ["the entry of this package, the default model", "your API key", "5 copies with a key", "auth.json.backup-20261204-101500", "and 2 older"]) expect(said).toContain(s);
  expect(d.choices.map((c) => c.value)).toEqual(["all", "keep-copies", "plugin", "no"]);
  expect(look.removeDialog({ ...plan, copies: [] }).choices.map((c) => c.value)).toEqual(["all", "plugin", "no"]);
  expect(look.plainText(look.removed(plan, "all", ["x couldn't be changed (EACCES)"], false))).toStartWith("✗ HIC is only partly removed from pi");
});

test("whose HIC it is, and who can use pi then, is said where it matters", () => {
  expect(look.plainText(look.sharing(url, ""))).toStartWith("✓ This session is on HIC now\n");
  for (const b of [blocks.first!, blocks.wrong!, blocks.code!]) expect(look.plainText(b)).toContain("Whoever is signed in to HIC as you can then use pi here");
  const dialog = (allowed?: { name: string; since: string }) => look.plainText(look.hicDialog({ provider: host, shared: true, up: true, pages: 0, ...(allowed ? { allowed } : {}) }).body);
  expect(dialog({ name: "Sam", since: "2026-12-23T00:00:00Z" })).toContain("Whoever is signed in to HIC as you can use pi here.");
  expect(dialog()).not.toContain("Whoever");
});
