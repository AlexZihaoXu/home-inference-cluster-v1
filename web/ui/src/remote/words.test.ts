import { describe, expect, test } from "bun:test";
import { byComputer, change } from "./list.ts";
import type { Row } from "./types.ts";
import { sourcesOf, webStep } from "./web-items.ts";
import { ago, artifactWords, notifyWords, offline, pathParts, plain, size, stateOf, lastingExact, skillOf } from "./words.ts";

const now = new Date(2026, 11, 23, 15, 0).getTime();
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

test("how long ago", () => {
  expect([10_000, -5000, MIN, 8 * MIN, 59 * MIN, 3 * HOUR, 25 * HOUR, 4 * DAY, 400 * DAY].map((d) => ago(now - d, now))).toEqual(["just now", "just now", "1 min ago", "8 min ago", "59 min ago", "3 h ago", "yesterday", "on Dec 19", "on Nov 18, 2025"]);
  expect([1000, 4 * MIN, 5 * HOUR, 26 * HOUR, 4 * DAY].map((d) => offline(now - d, now))).toEqual(["Offline", "Offline for 4 min", "Offline for 5 h", "Offline since yesterday", "Offline since Dec 19"]);
});

test("the state in words and as a mark", () => {
  const s = (state: Row["state"], ended: Row["ended"] = null) => stateOf({ state, ended, since: now - 8 * MIN }, now);
  expect(s("working")).toEqual({ tone: "working", words: "Working" });
  expect(s("question")).toEqual({ tone: "turn", words: "Your turn" });
  expect(s("idle", "done")).toEqual({ tone: "done", words: "Finished 8 min ago" });
  expect(s("idle", "stopped").words).toBe("Stopped 8 min ago");
  expect(s("idle", "error").tone).toBe("failed");
  expect(s("idle").words).toBe("Your turn");
  expect(stateOf({ state: null, ended: null, since: null, live: false, seenAt: now - DAY - HOUR }, now)).toEqual({ tone: "off", words: "Offline since yesterday" });
});

test("numbers, paths", () => {
  expect([840, 3400, 9960, 34_120, 307_200, 999_600, 1_250_000].map(size)).toEqual(["840", "3.4k", "10k", "34k", "307k", "1M", "1.3M"]);
  expect(pathParts("src/auth/link.ts")).toEqual({ dir: "src/auth", name: "/link.ts" });
  expect(pathParts("C:\\work\\a.ts")).toEqual({ dir: "C:\\work", name: "\\a.ts" });
  expect(pathParts("src/files/")).toEqual({ dir: "src", name: "/files/" });
  expect([pathParts("a.ts"), pathParts("/etc")]).toEqual([{ dir: "", name: "a.ts" }, { dir: "", name: "/etc" }]);
});

test("a terminal's output as text", () => {
  expect(plain("\x1b[32m✓\x1b[0m ok\r\n\x1b]0;title\x07two\n\n")).toBe("✓ ok\ntwo");
  expect(plain("10%\r50%\r100%\ndone\r")).toBe("100%\ndone");
  expect(plain("a\tb\x00\x08c")).toBe("a\tbc");
});

const row = (id: string, device: string, live: boolean, seenAt = 0): Row => ({ id, name: id, folder: "~", device: { id: device, name: device }, live, seenAt, state: null, since: null, ended: null, model: null, level: null, context: null, replies: null });

describe("the list", () => {
  test("by computer: live ones first, the last seen first among the others", () => {
    const list = byComputer([row("1", "B", false, 5), row("2", "A", false, 1), row("3", "C", true), row("4", "C", false, 2), row("5", "C", true), row("6", "C", false, 9)]);
    expect(list.map((c) => [c.name, c.live, c.rows.map((r) => r.id).join("")])).toEqual([["C", true, "3564"], ["A", false, "2"], ["B", false, "1"]]);
  });
  test("a computer is new when its rows say so", () => {
    const fresh = row("1", "A", true);
    fresh.device.new = true;
    expect(byComputer([fresh, row("2", "B", true)]).map((c) => c.new)).toEqual([true, false]);
  });
  test("follows its stream", () => {
    const one = change("rows", { rows: [row("a", "A", true), row("b", "A", true)] }, null)!;
    expect(change("row", { row: row("a", "A", false) }, one)!.map((r) => r.live)).toEqual([false, true]);
    expect(change("row", { row: row("c", "A", true) }, one)!.length).toBe(3);
    expect(change("removed", { id: "a" }, one)!.map((r) => r.id)).toEqual(["b"]);
    expect(change("row", { row: { ...row("n", "A", true), name: "" } }, one)![2]!.name).toBe("Untitled session");
    const named = (folder: string) => change("row", { row: { ...row("n", "A", true), name: "", folder } }, one)![2]!.name;
    expect(["~/work/shop", "C:\\work\\shop\\", "/", ""].map(named)).toEqual(["shop", "shop", "Untitled session", "Untitled session"]);
  });
});

test("searches and pages as the chat's steps and sources", () => {
  const base = { kind: "tool", at: 1 } as const;
  const search = { ...base, id: "s", tool: "search", what: "q", state: "ok", results: [{ title: "T", url: "https://a.test/x", text: "words", date: "2026-01-02" }] } as const;
  const page = { ...base, id: "p", tool: "page", what: "https://b.test/", state: "error", out: "HTTP 404.\nmore" } as const;
  expect(webStep({ ...search, results: [...search.results] })).toMatchObject({ name: "web_search", status: "done", view: { kind: "search", query: "q", results: [{ title: "T", published: "2026-01-02", snippet: "words" }] } });
  expect(webStep(page)).toMatchObject({ name: "open_page", status: "error", view: { kind: "page", url: "https://b.test/", error: "HTTP 404" } });
  expect(webStep({ ...page, state: "running" }).view).toBeNull();
  const found = sourcesOf([{ ...search, results: [...search.results] }, page, { ...base, id: "p2", tool: "page", state: "ok", page: { url: "https://c.test/y#z", title: "C" } }]);
  expect([...found.keys()]).toEqual(["https://a.test/x", "https://c.test/y"]);
});

test("what pi did with the artifacts in HIC", () => {
  const done = (what: string) => { const { words, about, path } = artifactWords(what); return [words[1], about, path]; };
  expect(done("publish docs/plan.md")).toEqual(["Published", "docs/plan.md", true]);
  expect(done("list")).toEqual(["Looked through artifacts", "", false]);
  expect(done("list trip plans")).toEqual(["Looked through artifacts", "trip plans", false]);
  expect(done("get https://hic.test/artifacts/artAbCdEf0123456789")).toEqual(["Opened", "an artifact", false]);
  expect(done("get notes/old plan.md")).toEqual(["Opened", "notes/old plan.md", true]);
  expect(done("")).toEqual(["Used artifacts", "", false]);
});

test("notifications that pi sends", () => {
  const says = (state: "running" | "ok" | "error", out?: string, name = "notify") => notifyWords({ name, state, out })[state === "running" ? 0 : state === "ok" ? 1 : 2];
  expect([says("running"), says("ok", "Sent to 2 devices."), says("ok")]).toEqual(["Notifying you", "Notified you", "Notified you"]);
  expect([says("ok", "Not sent: the user has turned off messages from pi."), says("error", "Too many notifications.")]).toEqual(["Didn't notify you", "Didn't notify you"]);
  expect((["running", "ok", "error"] as const).map((s) => says(s, undefined, "notification_settings"))).toEqual(["Checking your notification settings", "Checked your notification settings", "Couldn't check your notification settings"]);
});

test("how long one waits, with the seconds", () => {
  expect([0, 1000, 59_900, 60_000, 83_000, 3_661_000].map(lastingExact)).toEqual(["1 s", "1 s", "59 s", "1 min 0 s", "1 min 23 s", "1 h 1 min 1 s"]);
});

test("a skill by its name, also a file that comes with it, but no other folder that's called skills", () => {
  expect(skillOf("C:\\Users\\Ada\\.pi\\agent\\hic\\skills\\hic-knowledge\\SKILL.md")).toEqual({ name: "hic-knowledge", file: null });
  expect(skillOf("/home/ada/.pi/agent/hic/skills/hic-knowledge/pi/setup.md")).toEqual({ name: "hic-knowledge", file: "pi/setup.md" });
  expect(skillOf("shop/skills/pdf/SKILL.md")).toEqual({ name: "pdf", file: null });
  for (const p of ["src/skills/user/index.ts", "SKILL.md", "/home/ada/.pi/agent/skills/README.md", "/home/ada/.pi/agent/a/b/c.ts", ""]) expect([p, skillOf(p)]).toEqual([p, null]);
});
