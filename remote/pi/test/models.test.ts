import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Models, modelsOf } from "../hic-core/src/models.ts";

type Json = Record<string, any>;
const root = mkdtempSync(join(tmpdir(), "hic-models-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const COMPAT = { thinkingFormat: "openai", supportsStore: false };
const LEVELS = { off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" };
const model = (id: string, more: Json = {}): Json => ({ id, name: id.toUpperCase(), reasoning: true, thinkingLevelMap: LEVELS, input: ["text"], contextWindow: 100_000, maxTokens: 25_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, compat: COMPAT, ...more });
/** As the setup script leaves it, with something of the user's around it. */
const fileOf = (models: Json[], more: Json = {}) => `${JSON.stringify({ providers: { mine: { baseUrl: "x" }, hic: { name: "HIC", baseUrl: "https://hic.example/v1", api: "openai-completions", models, ...more } } }, null, 2)}\n`;

let n = 0;
function setup(o: { file?: string; settings?: Json; every?: number } = {}) {
  const agentDir = mkdtempSync(join(root, `${n++}-`)), path = join(agentDir, "models.json"), asked: string[] = [];
  writeFileSync(path, o.file ?? fileOf([model("a"), model("b")]));
  if (o.settings) writeFileSync(join(agentDir, "settings.json"), JSON.stringify(o.settings));
  const is = { status: 200, models: [model("a"), model("b")] as unknown, old: {} as Record<string, Json>, key: "k" as string | undefined, wrong: undefined as string | undefined };
  let changed = 0, all: Json[] = [], error: string | undefined;
  // pi's registry: new objects each time, with the user's changes in them.
  const registry = { refreshed: 0, find: (p: string, id: string) => all.find((m) => m.provider === p && m.id === id), getError: () => error, refresh: async () => {
    registry.refreshed++;
    const t = readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, "");
    error = is.wrong && t.includes(is.wrong) ? "Invalid models.json schema" : undefined;
    const p = JSON.parse(t).providers.hic;
    all = error ? [] : p.models.map((m: Json) => ({ provider: "hic", ...m, ...p.modelOverrides?.[m.id] }));
  } };
  const models = new Models({ address: "https://hic.example", provider: "hic", agentDir, key: async () => is.key, registry: () => registry, changed: () => { changed++; }, every: o.every ?? 0,
    fetch: async (url, init) => {
      asked.push(`${url.slice("https://hic.example".length)} ${new Headers(init?.headers ?? {}).get("authorization")}`);
      if (is.status === 0) throw new TypeError("no network");
      const also = new URL(url).searchParams.getAll("also").flatMap((id) => (is.old[id] ? [is.old[id]] : []));
      return Response.json({ providers: { host: { models: Array.isArray(is.models) ? [...is.models, ...also] : is.models } } }, { status: is.status });
    } });
  return { models, is, asked, registry, path, text: () => readFileSync(path, "utf8"), ids: () => JSON.parse(readFileSync(path, "utf8")).providers.hic.models.map((m: Json) => m.id), changed: () => changed };
}
const inUse = (id: string, provider = "hic"): any => ({ provider, baseUrl: "u", ...model(id) });

test("nothing new: nothing is written, and it's asked again only after a while", async () => {
  const s = setup({ every: 60_000 }), before = s.text(), m = inUse("a");
  await s.models.fit(m);
  await s.models.fit(m);
  expect([s.asked, s.text() === before, s.changed()]).toEqual([["/v1/setup/pi?provider=host Bearer k"], true, 0]);
});

test("new and other models get into our part of models.json and pi's list, and the model in use changes at once", async () => {
  const s = setup(), m = inUse("a");
  chmodSync(s.path, 0o600);
  const now = [model("default", { name: "Default model" }), model("a", { name: "Better A", contextWindow: 200_000, input: ["text", "image"], thinkingLevelMap: { ...LEVELS, minimal: "minimal" }, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 } }), model("c", { reasoning: false, thinkingLevelMap: undefined })];
  s.is.models = now;
  await s.models.fit(m);
  // To the last space as the setup script writes it.
  expect(s.text()).toBe(fileOf(now));
  expect(statSync(s.path).mode & 0o777).toBe(0o600);
  expect(m).toEqual({ baseUrl: "u", ...now[1], provider: "hic" });
  expect(s.registry.find("hic", "c")).toBeDefined();
  expect(s.changed()).toBeGreaterThan(0);
  // Thinking that is gone goes here too.
  s.is.models = [model("a", { reasoning: false, thinkingLevelMap: undefined })];
  await s.models.fit(m);
  expect(["thinkingLevelMap" in m, m.reasoning, s.ids()]).toEqual([false, false, ["a"]]);
});

test("what the user set for a model stays and counts more", async () => {
  const more = { modelOverrides: { a: { contextWindow: 50_000 } } }, s = setup({ file: fileOf([model("a")], more) }), m = inUse("a");
  s.is.models = [model("a", { name: "New", contextWindow: 300_000 })];
  await s.models.fit(m);
  expect([m.name, m.contextWindow, s.text()]).toEqual(["New", 50_000, fileOf([model("a", { name: "New", contextWindow: 300_000 })], more)]);
});

test("a model that has another id now: it stays for the settings that name it, else only for the session that uses it", async () => {
  for (const settings of [{ defaultProvider: "hic", defaultModel: "a" }, { enabledModels: ["hic/a:high"] }]) {
    const s = setup({ settings });
    Object.assign(s.is, { models: [model("new")], old: { a: model("a", { name: "New", contextWindow: 70_000 }) } });
    await s.models.fit(inUse("b"));
    expect([s.asked[0], s.ids()]).toEqual(["/v1/setup/pi?provider=host&also=a Bearer k", ["new", "a"]]);
    expect(JSON.parse(s.text()).providers.hic.models[1]).toMatchObject({ name: "New", contextWindow: 70_000 });
    // HIC doesn't know it any more: as it was, so that pi doesn't begin with a model of somebody else.
    s.is.old = {};
    await s.models.fit(undefined);
    await s.models.fit(inUse("new"));
    expect(s.ids()).toEqual(["new", "a"]);
  }
  const s = setup({ settings: { defaultProvider: "other", defaultModel: "a" } }), m = inUse("a");
  Object.assign(s.is, { models: [model("new")], old: { a: model("a", { contextWindow: 70_000 }) } });
  await s.models.fit(m);
  expect([m.contextWindow, s.ids(), s.asked.length]).toEqual([70_000, ["new"], 2]);
});

test("comments stay; with one between the models only the model in use changes", async () => {
  const s = setup({ file: fileOf([model("a")]).replace("{\n", "{\n  // mine\n") }), m = inUse("a");
  s.is.models = [model("a", { contextWindow: 70_000 })];
  await s.models.fit(m);
  expect([m.contextWindow, s.text()]).toEqual([70_000, fileOf([model("a", { contextWindow: 70_000 })]).replace("{\n", "{\n  // mine\n")]);
  const inside = fileOf([model("a")]).replace('"models": [\n', '"models": [\n        // mine\n'), t = setup({ file: inside }), u = inUse("a");
  t.is.models = [model("a", { contextWindow: 70_000 })];
  await t.models.fit(u);
  expect([u.contextWindow, t.text()]).toEqual([70_000, inside]);
});

test("without our part, a good answer or a key nothing changes, and another provider's model never", async () => {
  const none = setup({ file: '{"providers": {"mine": {}}}' });
  await none.models.fit(inUse("a"));
  expect(none.text()).toBe('{"providers": {"mine": {}}}');
  const s = setup(), before = s.text(), m = inUse("a"), was = structuredClone(m);
  const wrong: Json[] = [{ name: "" }, { contextWindow: "9" }, { contextWindow: 10 }, { input: ["smell"] }, { reasoning: 1 }, { cost: {} }, { thinkingLevelMap: { far: "x" } }, { thinkingLevelMap: { low: 1 } }];
  for (const [status, models] of [[0, []], [401, [model("x")]], [500, [model("x")]], [200, []], [200, null], [200, "x"], ...wrong.map((w) => [200, [model("a"), model("x", w)]] as const), [200, [model("x"), model("x")]]] as const) {
    Object.assign(s.is, { status, models });
    await s.models.fit(m);
  }
  Object.assign(s.is, { status: 200, models: [model("x")], key: undefined });
  await s.models.fit(m);
  expect([m, s.text(), s.changed()]).toEqual([was, before, 0]);
  const other = setup(), o = inUse("a", "someone"), same = structuredClone(o);
  other.is.models = [model("a", { name: "New" })];
  await other.models.fit(o);
  await other.models.fit(o);
  expect([o, other.asked.length, JSON.parse(other.text()).providers.hic.models[0].name]).toEqual([same, 1, "New"]);
});

test("headers and addresses in an answer are left out", () => {
  const [m] = modelsOf({ providers: { x: { models: [model("a", { headers: { a: "!rm" }, baseUrl: "https://else.example", apiKey: "!x", api: "y" })] } } })!;
  expect(Object.keys(m!)).toEqual(["id", "name", "reasoning", "thinkingLevelMap", "input", "contextWindow", "maxTokens", "cost"]);
});

test("if pi can't read the new file, the one from before is back, and it isn't tried again", async () => {
  const s = setup(), before = s.text(), m = inUse("a");
  Object.assign(s.is, { models: [model("a", { name: "Odd", contextWindow: 70_000 })], wrong: "Odd" });
  await s.models.fit(m);
  await s.models.fit(m);
  expect([s.text(), m.contextWindow, s.registry.find("hic", "b")?.id]).toEqual([before, 70_000, "b"]);
});
