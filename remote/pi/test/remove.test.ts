import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { member, parse, take } from "../hic/src/json.ts";
import { goes, plainText, removed } from "../hic/src/look.ts";
import { carryOut, makePlan } from "../hic/src/remove.ts";

let dir = "";
const ID = "chat.example.com", KEY = `sk-${"inf-"}abcdef1234`;
const at = (n: string) => join(dir, n), get = (n: string) => readFileSync(at(n), "utf8"), put = (n: string, t: string) => writeFileSync(at(n), t);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hic-"));
  for (const d of ["hic", "hic/src", "hic/skills", "hic/skills/hic"]) mkdirSync(at(d));
  put("hic/package.json", '{"name":"hic"}'); put("hic/src/index.ts", ""); put("hic/skills/hic/SKILL.md", ""); put("hic/state.json", '{"device":"d","allowed":[]}');
  put("hic/hic.json", JSON.stringify({ provider: ID, address: "https://chat.example.com" }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("takes parts out and leaves the rest to the last space", () => {
  const t = '\ufeff{\r\n\t"a" : 1,\r\n\t"b": {"x": [1, 2 ,3]},\r\n\t"c": "\\u0041"\r\n}\r\n';
  expect(take(t, [], (k) => k === "a")).toBe('\ufeff{\r\n\t"b": {"x": [1, 2 ,3]},\r\n\t"c": "\\u0041"\r\n}\r\n');
  expect(take(t, [], (k) => k === "c")).toBe('\ufeff{\r\n\t"a" : 1,\r\n\t"b": {"x": [1, 2 ,3]}\r\n}\r\n');
  expect(take(t, ["b"], (k) => k === "x")).toBe('\ufeff{\r\n\t"a" : 1,\r\n\t"b": {},\r\n\t"c": "\\u0041"\r\n}\r\n');
  expect(take(t, ["b", "x"], (_, v, s) => s.slice(v.from, v.to) === "2")).toContain("[1, 3]");
  expect(take(t, ["b", "x"], () => true, true)).toBe('\ufeff{\r\n\t"a" : 1,\r\n\t"c": "\\u0041"\r\n}\r\n');
  for (const bad of ["", "{", '{"a":1,}', '{"a":01}', '{"a":1}x', "{a:1}", '{"a":"\\x"}', '{// c\n"a":1}', '{"a":nullx}']) expect(() => parse(bad)).toThrow();
  expect(member(parse('{// c\n"a":[1,/* x */2,],}', true), "a")!.members.length).toBe(2);
});

test("only what is ours goes", () => {
  put("settings.json", `{
  "theme": "dark",
  "defaultProvider": "${ID}",
  "defaultModel": "m",
  "packages": [
    "npm:pi-web-access@0.49.0",
    "./hic",
    { "source": "../elsewhere" }
  ],
  "enabledModels": ["${ID}/m", "openai/gpt"],
  "modelThinkingLevels": { "${ID}/m": "high" }
}
`);
  put("models.json", `{\n  "providers": {\n    "mine": { "baseUrl": "x" },\n    "${ID}": { "models": [{}, {}] }\n  }\n}\n`);
  put("auth.json", `{\n  "${ID}": { "type": "api_key", "key": "${KEY}" }\n}\n`);
  chmodSync(at("auth.json"), 0o600);
  put("auth.json.backup-20261201-101500", `{"${ID}":{"key":"older"}}`);
  put("auth.json.backup-20261220-101500", `{"mine":{"key":"x"}}`);
  put("auth.json.backup-mine", `{"${ID}":{"key":"older"}}`);
  const plan = makePlan(dir, at("hic"));
  const said = plainText(goes(plan));
  expect(said).toContain("the entry of this package, the default model, choices for its models");
  expect(said).toContain("its 2 models");
  expect(said).toContain("1 copy with a key");
  expect(said).not.toContain(KEY);
  expect(carryOut(plan, "all", true)).toEqual([]);
  expect(get("settings.json")).toBe(`{
  "theme": "dark",
  "packages": [
    "npm:pi-web-access@0.49.0",
    { "source": "../elsewhere" }
  ],
  "enabledModels": ["openai/gpt"]
}
`);
  expect(get("models.json")).toBe(`{\n  "providers": {\n    "mine": { "baseUrl": "x" }\n  }\n}\n`);
  expect(get("auth.json")).toBe("{}\n");
  if (process.platform !== "win32") expect(statSync(at("auth.json")).mode & 0o777).toBe(0o600);
  expect(readdirSync(dir).sort()).toEqual(["auth.json", "auth.json.backup-20261220-101500", "auth.json.backup-mine", "models.json", "settings.json"]);
  expect(plainText(removed(plan, "all", [], false))).toContain("pi remove npm:pi-web-access@0.49.0");
  // Twice does nothing more.
  expect(carryOut(makePlan(dir, at("hic")), "all", true)).toEqual([]);
});

test("only sharing: the models, the key and the default stay", () => {
  put("settings.json", `{"defaultProvider":"${ID}","defaultModel":"m","packages":["${at("hic").replaceAll("\\", "\\\\")}"]}`);
  put("auth.json", `{"${ID}":{"key":"${KEY}"}}`);
  carryOut(makePlan(dir, at("hic")), "plugin", false);
  expect(get("settings.json")).toBe(`{"defaultProvider":"${ID}","defaultModel":"m"}`);
  expect(get("auth.json")).toContain(KEY);
  expect(existsSync(at("hic"))).toBe(false);
});

test("a file with comments stays, and it says what to do", () => {
  const t = `{\n  // mine\n  "providers": { "${ID}": { "models": [{}] } }\n}`;
  put("models.json", t);
  put("auth.json", "{ broken");
  const plan = makePlan(dir, at("hic"));
  expect(carryOut(plan, "all", true)).toEqual([]);
  expect(get("models.json")).toBe(t);
  expect(get("auth.json")).toBe("{ broken");
  expect(plainText(removed(plan, "all", [], false))).toContain(`models.json has comments, so it was left as it is. Take out "${ID}" there`);
});

test("what somebody else put into the folder stays, and a folder outside of pi's isn't touched", () => {
  put("hic/notes.txt", "mine");
  carryOut(makePlan(dir, at("hic")), "all", true);
  expect(readdirSync(at("hic"))).toEqual(["notes.txt"]);
  const work = mkdtempSync(join(tmpdir(), "hic-work-"));
  writeFileSync(join(work, "package.json"), "{}");
  put("settings.json", JSON.stringify({ packages: [work] }));
  const plan = makePlan(dir, work);
  expect(plan.folder.stays).toBe(true);
  carryOut(plan, "all", true);
  expect(existsSync(join(work, "package.json"))).toBe(true);
  expect(get("settings.json")).toBe("{}");
  rmSync(work, { recursive: true });
});

test.skipIf(process.platform === "win32")("a settings file that is a link stays one", () => {
  mkdirSync(at("dots"));
  put("dots/s.json", '{"packages":["./hic"],"a":1}');
  symlinkSync("dots/s.json", at("settings.json"));
  carryOut(makePlan(dir, at("hic")), "all", true);
  expect(get("dots/s.json")).toBe('{"a":1}');
});

test.skipIf(process.platform === "win32")("links are taken away, and nothing behind them", () => {
  const work = mkdtempSync(join(tmpdir(), "hic-work-")), files = ["src/index.ts", "src/mine.ts", "hic/SKILL.md", "package.json", "hic.json", "state.json"];
  mkdirSync(join(work, "src")); mkdirSync(join(work, "hic"));
  const fill = () => { for (const f of files) writeFileSync(join(work, f), "work"); }, all = () => files.filter((f) => existsSync(join(work, f)));
  fill();
  // One of its folders is a link …
  rmSync(at("hic/src"), { recursive: true });
  rmSync(at("hic/skills/hic"), { recursive: true });
  symlinkSync(join(work, "src"), at("hic/src"));
  symlinkSync(join(work, "hic"), at("hic/skills/hic"));
  put("settings.json", '{"packages":["./hic"]}');
  expect(carryOut(makePlan(dir, at("hic")), "all", true)).toEqual([]);
  expect(all()).toEqual(files);
  expect(readdirSync(dir)).toEqual(["settings.json"]);
  // … or the whole of it, found by its own name or by where it leads.
  for (const folder of [at("hic"), work]) {
    symlinkSync(work, at("hic"));
    put("settings.json", '{"packages":["./hic"]}');
    expect(carryOut(makePlan(dir, folder), "all", true)).toEqual([]);
    expect(all()).toEqual(files);
    expect(readdirSync(dir)).toEqual(["settings.json"]);
    expect(get("settings.json")).toBe("{}");
  }
  rmSync(work, { recursive: true });
});

test("the command line: a plan changes nothing, and it does what it says", async () => {
  const { cpSync } = await import("node:fs");
  cpSync(join(import.meta.dir, "../hic/src"), at("hic/src"), { recursive: true });
  cpSync(join(import.meta.dir, "../hic/remove.mjs"), at("hic/remove.mjs"));
  put("settings.json", '{"packages":["./hic"],"a":1}');
  const run = (...a: string[]) => { const p = Bun.spawnSync([process.execPath, at("hic/remove.mjs"), ...a], { env: { ...process.env, PI_CODING_AGENT_DIR: dir } }); return { out: p.stdout.toString() + p.stderr.toString(), code: p.exitCode }; };
  expect(run().out).toContain("--plan");
  expect(run("--yes", "--plan").code).toBe(2);
  expect(run("--plan").out).toContain("this package");
  expect(get("settings.json")).toContain("./hic");
  expect(run("--yes")).toEqual({ out: expect.stringContaining("HIC is removed from pi"), code: 0 });
  expect(get("settings.json")).toBe('{"a":1}');
  expect(existsSync(at("hic"))).toBe(false);
});
