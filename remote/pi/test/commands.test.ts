import { expect, test } from "bun:test";
import { Coming, Commands, levelsOf, wholeNames, type Model, type Pi } from "../hic-core/src/commands.ts";
import { Mapping } from "../hic-core/src/items.ts";

const SMALL: Model = { id: "small", name: "Small", provider: "a", reasoning: true }, BIG: Model = { id: "org/big", provider: "b", reasoning: true, thinkingLevelMap: { off: null, xhigh: "x" } }, TWIN: Model = { id: "small", provider: "c" };
function make(more: Partial<Pi> = {}) {
  const did: string[] = [];
  const pi: Pi = {
    others: () => [{ name: "deploy", description: "Puts it\nthere, key sk-inf-0123456789abcdef", source: "extension" }, { name: "hic", source: "extension" }, { name: "model", source: "extension" }, { name: "review", source: "prompt" }, { name: "deploy", source: "prompt" }, { name: "skill:pdf", description: "x".repeat(900), source: "skill" }],
    model: () => SMALL, models: () => [SMALL, BIG, TWIN], level: () => "low",
    setModel: async (m) => { did.push(`model ${m.provider}/${m.id}`); return m !== BIG; }, setLevel: (l) => { did.push(`level ${l}`); }, rename: (n) => { did.push(`name ${n}`); },
    renew: async () => { did.push("new"); return undefined; }, reload: async () => { did.push("reload"); return undefined; }, compact: async (i) => { did.push(`compact ${i}`); return undefined; }, run: (t) => { did.push(`run ${t}`); }, ...more,
  };
  return { c: new Commands(pi), did };
}

test("what is offered: pi's own that work from afar, then others; none of ours, nothing twice, nothing secret or long", () => {
  const list = make().c.list(["sk-inf-0123456789abcdef"]);
  expect(list.map((x) => [x.name, x.kind])).toEqual([["compact", "pi"], ["thinking", "pi"], ["model", "pi"], ["name", "pi"], ["new", "pi"], ["reload", "pi"], ["deploy", "extension"], ["review", "prompt"], ["skill:pdf", "skill"]]);
  expect(list[1]).toMatchObject({ now: "low", options: ["off", "minimal", "low", "medium", "high"].map((value) => ({ value })) });
  expect(list[2]).toMatchObject({ now: "a/small", options: [{ value: "a/small", label: "Small" }, { value: "b/org/big", label: "org/big" }, { value: "c/small", label: "small" }] });
  expect(JSON.stringify(list)).not.toContain("0123456789abcdef");
  expect(list.at(-1)!.about.length).toBeLessThanOrEqual(160);
  const many = make({ others: () => Array.from({ length: 5000 }, (_, i) => ({ name: `c${i}`, description: "é".repeat(500), source: "prompt" })) }).c.list();
  expect(Buffer.byteLength(JSON.stringify(many))).toBeLessThan(200_000);
});

test("HIC's models are always among those offered, however many there are, and then the one in use", () => {
  const many: Model[] = Array.from({ length: 5000 }, (_, i) => ({ id: `some-vendor/model-${i}`, provider: "router" })), ours: Model = { id: "example-nano", name: "Example Nano", provider: "hic.example" };
  const { options } = make({ models: () => [...many, ours], model: () => many[4000], ours: () => "hic.example" }).c.list().find((x) => x.name === "model")!;
  expect(options!.slice(0, 3).map((o) => o.value)).toEqual(["hic.example/example-nano", "router/some-vendor/model-4000", "router/some-vendor/model-0"]);
  expect(options!.length).toBe(1000);
  const long = make({ models: () => [...many.map((m) => ({ ...m, name: "é".repeat(90) })), ours], ours: () => "hic.example" }).c.list();
  expect(long.find((x) => x.name === "model")!.options![0]!.value).toBe("hic.example/example-nano");
  expect(Buffer.byteLength(JSON.stringify(long))).toBeLessThan(110_000);
});

test("in pi HIC's models have their whole name after /model, and nothing else is different", async () => {
  const items = [{ value: "hic.example/nano", label: "nano", description: "hic.example" }, { value: "router/v/x", label: "v/x", description: "router" }], calls: unknown[][] = [];
  const pis = { getSuggestions: async () => ({ items, prefix: "n" }), applyCompletion(...a: unknown[]) { calls.push([this === pis, ...a]); return "done"; } };
  const s = wholeNames(pis, "hic.example");
  expect(await s.getSuggestions(["/model n"], 0, 8, {})).toEqual({ prefix: "n", items: [{ value: "hic.example/nano", label: "hic.example/nano" }, items[1]!] });
  expect((await s.getSuggestions(["/mod"], 0, 4, {}))!.items).toEqual(items);
  expect([s.applyCompletion(1, 2), calls, "shouldTriggerFileCompletion" in s]).toEqual(["done", [[true, 1, 2]], false]);
  expect(await wholeNames({ ...pis, getSuggestions: async () => null }, "hic.example").getSuggestions(["/model n"], 0, 8, {})).toBe(null);
});

test("levels by pi's rule", () => {
  expect(levelsOf(BIG)).toEqual(["minimal", "low", "medium", "high", "xhigh"]);
  expect(levelsOf(TWIN)).toEqual(["off"]);
});

test("each does what it does in pi, or says why not", async () => {
  const { c, did } = make();
  const why = async (t: string) => { const r = c.run(t); return r ? ((await r).why ?? "ok") : "message"; };
  for (const [text, out] of [
    ["/compact", "ok"], ["/compact  keep the\nnames ", "ok"], ["/thinking HIGH", "ok"], ["/thinking", "level"], ["/thinking max", "level"], ["/name  New\nname", "ok"], ["/name", "noname"],
    ["/model a/small", "ok"], ["/model small", "nomodel"], ["/model org/big", "nokey"], ["/model x", "nomodel"], ["/model", "nomodel"], ["/deploy  now ", "ok"], ["/deploy", "ok"], ["/new", "ok"], ["/reload", "ok"],
  ] as const) expect([text, await why(text)]).toEqual([text, out]);
  expect(did).toEqual(["compact undefined", "compact keep the\nnames", "level high", "name New name", "model a/small", "model b/org/big", "run /deploy now", "run /deploy", "new", "reload"]);
  // Only in pi: what opens something there, and what would end the sharing.
  for (const t of ["/settings", "/fork", "/quit", "/login x", "/mcp", "/remote-control-off", "/hic remove", "/ps"]) expect([t, await why(t)]).toEqual([t, "inpi"]);
  // Messages, as in pi.
  for (const t of ["/home/me/x is broken", "/new files don't show up", "/reload the page", "/review a", "/skill:pdf x", "/ x", "/", "hi /compact", " /compact", "/constructor"]) expect([t, await why(t)]).toEqual([t, "message"]);
  expect(await (make({ setModel: async () => { throw new Error("x"); } }).c.run("/model a/small"))).toEqual({ why: "failed" });
  expect(await (make({ reload: async () => "atwork" }).c.run("/reload"))).toEqual({ why: "atwork" });
});

test("prompt templates and skills are messages that pi writes out, and are known again when it begins with them", () => {
  const { c } = make(), coming = new Coming();
  expect(c.written("/review  a b")).toEqual({ text: "/review a b" });
  expect(c.written("/skill:pdf\nread it")).toEqual({ text: "/skill:pdf read it", skill: "pdf" });
  for (const t of ["/deploy", "/compact", "/nope", "review"]) expect(c.written(t)).toBeUndefined();
  coming.add({ text: "hello" });
  coming.add({ text: "/review a", typed: "/review a" });
  coming.add({ text: "/skill:pdf x", typed: "/skill:pdf x", skill: "pdf" });
  expect(coming.take('<skill name="pdf" location="/x">\n…')).toEqual({ typed: "/skill:pdf x" });
  expect(coming.take(" hello ")).toEqual({});
  expect(coming.take("Look through a")).toEqual({ typed: "/review a" });
  expect(coming.take("typed in pi")).toBeUndefined();
  // What it takes to send those again that pi hasn't begun with.
  const waits = new Coming<number>();
  waits.add({ text: "a", whole: 1 });
  waits.add({ text: "b", whole: 2 });
  waits.take("a");
  expect(waits.unread()).toEqual([{ text: "b", whole: 2 }]);
});

test("the page gets what was typed, and of a skill only its name", () => {
  const map = new Mapping(), mark = (data: object) => map.entry({ type: "custom", id: "1", parentId: null, timestamp: "", customType: "hic", data });
  const skill = '<skill name="pdf" location="/s/SKILL.md">\nReferences are relative to /s.\n\nLong\n\ntext\n</skill>';
  mark({ from: "hic", what: "message", typed: "/review a" });
  mark({ from: "hic", what: "command", command: "/thinking high" });
  expect(map.message({ role: "user", timestamp: 1, content: "Look through a" })).toMatchObject([{ text: "Look through a", from: "hic", typed: "/review a" }]);
  expect(map.message({ role: "user", timestamp: 2, content: `${skill}\n\nread it` })).toEqual([{ kind: "user", id: "u2", at: 2, text: "/skill:pdf read it", images: 0, from: "pi" }]);
  expect(map.message({ role: "user", timestamp: 3, content: skill })).toMatchObject([{ text: "/skill:pdf" }]);
});

test("the page gets a line for what was set or run, once, also when it was so already", () => {
  const map = new Mapping();
  const add = (e: object) => map.entry({ id: "1", parentId: null, timestamp: "", type: "custom", customType: "hic", ...e }).map((i) => (i.kind === "note" ? `${i.sort}: ${i.text}` : i.kind));
  const ran = (command: string) => add({ data: { from: "hic", what: "command", command } }), level = (thinkingLevel: string) => add({ type: "thinking_level_change", thinkingLevel });
  // What a session begins with says nothing.
  expect(level("low")).toEqual([]);
  expect(ran("/thinking low")).toEqual(["thinking: Thinking set to low"]);
  map.message({ role: "user", timestamp: 1, content: "hi" });
  expect(level("high")).toEqual(["thinking: Thinking set to high"]);
  expect(ran("/thinking high")).toEqual([]);
  expect(ran("/thinking HIGH")).toEqual(["thinking: Thinking set to high"]);
  expect(add({ type: "model_change", provider: "a", modelId: "org/big" })).toEqual(["model: Model set to org/big"]);
  expect(ran("/model a/org/big")).toEqual([]);
  expect(ran("/model a/org/big")).toEqual(["model: Model set to org/big"]);
  expect(ran("/deploy staging")).toEqual(["command: Ran /deploy staging"]);
  expect(ran("/name New name")).toEqual(["command: Session renamed to New name"]);
  expect(ran("/reload")).toEqual(["command: Ran /reload"]);
  expect([ran("/compact"), ran("/new")]).toEqual([[], []]);
});
