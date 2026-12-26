import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { member, parse, take } from "../hic-core/src/json.ts";
import { goes, plainText, removed } from "../hic-core/src/look.ts";
import { carryOut, clearFormer, makePlan } from "../hic-core/src/remove.ts";

let dir = "";
const ID = "chat.example.com", KEY = `sk-${"inf-"}abcdef1234`;
const at = (n: string) => join(dir, n), get = (n: string) => readFileSync(at(n), "utf8"), put = (n: string, t: string) => writeFileSync(at(n), t);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hic-"));
  for (const d of ["hic", "hic-core", "hic-core/src", "hic-core/skills", "hic-core/skills/hic"]) mkdirSync(at(d));
  put("hic-core/package.json", '{"name":"hic-core"}'); put("hic-core/src/index.ts", ""); put("hic-core/skills/hic/SKILL.md", ""); put("hic/state.json", '{"device":"d","allowed":[]}');
  put("hic-core/hic.json", JSON.stringify({ provider: ID, address: "https://chat.example.com" }));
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

test("what an update left of hic for a pi that was open goes after some days, and nothing else", () => {
  const left = () => readdirSync(at("hic")).sort(), old = () => utimesSync(at("hic/package.json"), 1, 1);
  put("hic/package.json", '{"name":"hic","version":"1.24.0"}'); put("hic/hic.json", "{}"); put("hic/notes.txt", "mine");
  clearFormer(dir);
  expect(left()).toEqual(["hic.json", "notes.txt", "package.json", "state.json"]);
  old();
  mkdirSync(at("hic/src")); put("hic/src/index.ts", ""); // still a package, as pi's settings have to be changed by hand
  clearFormer(dir);
  expect(left()).toContain("package.json");
  rmSync(at("hic/src"), { recursive: true });
  clearFormer(dir);
  expect(left()).toEqual(["notes.txt", "state.json"]);
  put("hic/package.json", '{"name":"other"}'); old();
  clearFormer(dir);
  expect(left()).toContain("package.json");
});

test("only what is ours goes", () => {
  put("settings.json", `{
  "theme": "dark",
  "defaultProvider": "${ID}",
  "defaultModel": "m",
  "packages": [
    "npm:pi-web-access@0.49.0",
    "./hic-core",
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
  const plan = makePlan(dir, at("hic-core"));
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
  expect(carryOut(makePlan(dir, at("hic-core")), "all", true)).toEqual([]);
});

test("only the packages: the models, the key and the default stay", () => {
  put("settings.json", `{"defaultProvider":"${ID}","defaultModel":"m","packages":["${at("hic-core").replaceAll("\\", "\\\\")}"]}`);
  put("auth.json", `{"${ID}":{"key":"${KEY}"}}`);
  carryOut(makePlan(dir, at("hic-core")), "plugin", false);
  expect(get("settings.json")).toBe(`{"defaultProvider":"${ID}","defaultModel":"m"}`);
  expect(get("auth.json")).toContain(KEY);
  expect(existsSync(at("hic-core"))).toBe(false);
});

test("a file with comments stays, and it says what to do", () => {
  const t = `{\n  // mine\n  "providers": { "${ID}": { "models": [{}] } }\n}`;
  put("models.json", t);
  put("auth.json", "{ broken");
  const plan = makePlan(dir, at("hic-core"));
  expect(carryOut(plan, "all", true)).toEqual([]);
  expect(get("models.json")).toBe(t);
  expect(get("auth.json")).toBe("{ broken");
  expect(plainText(removed(plan, "all", [], false))).toContain(`models.json has comments, so it was left as it is. Take out "${ID}" there`);
});

test("what somebody else put into the folder stays, and a folder outside of pi's isn't touched", () => {
  put("hic-core/notes.txt", "mine");
  carryOut(makePlan(dir, at("hic-core")), "all", true);
  expect(readdirSync(at("hic-core"))).toEqual(["notes.txt"]);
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
  put("dots/s.json", '{"packages":["./hic-core"],"a":1}');
  symlinkSync("dots/s.json", at("settings.json"));
  carryOut(makePlan(dir, at("hic-core")), "all", true);
  expect(get("dots/s.json")).toBe('{"a":1}');
});

test.skipIf(process.platform === "win32")("links are taken away, and nothing behind them", () => {
  const work = mkdtempSync(join(tmpdir(), "hic-work-")), files = ["src/index.ts", "src/mine.ts", "hic/SKILL.md", "package.json", "hic.json", "state.json"];
  mkdirSync(join(work, "src")); mkdirSync(join(work, "hic"));
  const fill = () => { for (const f of files) writeFileSync(join(work, f), "work"); }, all = () => files.filter((f) => existsSync(join(work, f)));
  fill();
  // One of its folders is a link …
  rmSync(at("hic-core/src"), { recursive: true });
  rmSync(at("hic-core/skills/hic"), { recursive: true });
  symlinkSync(join(work, "src"), at("hic-core/src"));
  symlinkSync(join(work, "hic"), at("hic-core/skills/hic"));
  put("settings.json", '{"packages":["./hic-core"]}');
  expect(carryOut(makePlan(dir, at("hic-core")), "all", true)).toEqual([]);
  expect(all()).toEqual(files);
  expect(readdirSync(dir)).toEqual(["settings.json"]);
  // … or the whole of it, found by its own name or by where it leads.
  for (const folder of [at("hic-core"), work]) {
    symlinkSync(work, at("hic-core"));
    put("settings.json", '{"packages":["./hic-core"]}');
    expect(carryOut(makePlan(dir, folder), "all", true)).toEqual([]);
    expect(all()).toEqual(files);
    expect(readdirSync(dir)).toEqual(["settings.json"]);
    expect(get("settings.json")).toBe("{}");
  }
  rmSync(work, { recursive: true });
});

test("the command line: a plan changes nothing, and it does what it says", async () => {
  const { cpSync } = await import("node:fs");
  cpSync(join(import.meta.dir, "../hic-core/src"), at("hic-core/src"), { recursive: true });
  cpSync(join(import.meta.dir, "../hic-core/remove.mjs"), at("hic-core/remove.mjs"));
  put("settings.json", '{"packages":["./hic-core"],"a":1}');
  const run = (...a: string[]) => { const p = Bun.spawnSync([process.execPath, at("hic-core/remove.mjs"), ...a], { env: { ...process.env, PI_CODING_AGENT_DIR: dir } }); return { out: p.stdout.toString() + p.stderr.toString(), code: p.exitCode }; };
  expect(run().out).toContain("--plan");
  expect(run("--yes", "--plan").code).toBe(2);
  expect(run("--plan").out).toContain("this package");
  expect(get("settings.json")).toContain("./hic-core");
  expect(run("--yes")).toEqual({ out: expect.stringContaining("HIC is removed from pi"), code: 0 });
  expect(get("settings.json")).toBe('{"a":1}');
  expect(existsSync(at("hic-core"))).toBe(false);
});

test("the extras go too: those that are there, with or without an entry, and nobody else's of that name", () => {
  const part = (n: string, name = n) => { mkdirSync(at(`${n}/src`), { recursive: true }); put(`${n}/package.json`, JSON.stringify({ name })); put(`${n}/src/index.ts`, ""); };
  part("hic-subagents"); part("hic-todos"); part("hic-notify", "their-notify"); mkdirSync(at("hic-artifacts"));
  put("hic-todos/mine.txt", "mine");
  // hic-todos was taken out with pi remove, and of hic-background-tasks only the entry is left.
  put("settings.json", '{\n  "packages": ["hic-core", "npm:x", "./hic-subagents", { "source": "hic-background-tasks" }, "hic-notify", "hic-artifacts"]\n}\n');
  const plan = makePlan(dir, at("hic-core")), said = plainText(goes(plan));
  expect(said).toContain("the entries of this package and its extras");
  expect(said).toMatch(/2 folders in \S+ +its extras, hic-\*/);
  expect(carryOut(plan, "plugin", false)).toEqual([]);
  expect(get("settings.json")).toBe('{\n  "packages": ["npm:x", "hic-notify", "hic-artifacts"]\n}\n');
  expect(readdirSync(dir, { recursive: true }).map(String).sort()).toEqual(["hic-artifacts", "hic-notify", "hic-notify/package.json", "hic-notify/src", "hic-notify/src/index.ts", "hic-todos", "hic-todos/mine.txt", "settings.json"]);
  expect(plainText(goes({ ...plan, extras: plan.extras.slice(0, 1) }))).toMatch(/1 folder in \S+ +its extra, hic-subagents/);
});

test("what is left from before 1.25.0 goes too, under its old names: folders, entries, and the computer's id", () => {
  for (const n of ["hic", "hic-background", "hic-agents"]) { mkdirSync(at(`${n}/src`), { recursive: true }); mkdirSync(at(`${n}/skills/helpers`), { recursive: true }); put(`${n}/package.json`, JSON.stringify({ name: n })); put(`${n}/src/index.ts`, ""); put(`${n}/skills/helpers/SKILL.md`, ""); }
  put("hic-agents/mine.txt", "mine");
  put("settings.json", '{"packages":["hic-core","hic","./hic-background","hic-agents/","npm:hic"]}');
  expect(carryOut(makePlan(dir, at("hic-core")), "all", true)).toEqual([]);
  expect(get("settings.json")).toBe('{"packages":["npm:hic"]}');
  expect(readdirSync(dir, { recursive: true }).map(String).sort()).toEqual(["hic-agents", "hic-agents/mine.txt", "settings.json"]);
});

test.skipIf(process.platform === "win32")("extras that somebody works on: their entries go, and the folders stay", () => {
  const work = mkdtempSync(join(tmpdir(), "hic-work-"));
  for (const n of ["hic-core", "hic-subagents", "hic-todos"]) { mkdirSync(join(work, n)); writeFileSync(join(work, n, "package.json"), JSON.stringify({ name: n })); }
  symlinkSync(join(work, "hic-todos"), at("hic-todos"));
  put("settings.json", JSON.stringify({ packages: [join(work, "hic-core"), join(work, "hic-subagents"), "hic-todos", "npm:x"] }));
  expect(carryOut(makePlan(dir, join(work, "hic-core")), "all", true)).toEqual([]);
  expect(get("settings.json")).toBe('{"packages":["npm:x"]}');
  expect(existsSync(at("hic-todos"))).toBe(false);
  expect(readdirSync(work, { recursive: true }).map(String).filter((f) => f.endsWith("package.json")).length).toBe(3);
  rmSync(work, { recursive: true });
});

test("no file of the packages is forgotten when they're removed, and none of the packages", () => {
  const src = readFileSync(join(import.meta.dir, "../hic-core/src/remove.ts"), "utf8"), names = /\.\.\.\[([^\]]+)\]\.map\(\(n\) => `src/.exec(src)![1]!;
  for (const p of readdirSync(join(import.meta.dir, "..")).filter((n) => n.startsWith("hic"))) {
    const at = join(import.meta.dir, "..", p);
    if (p !== "hic-core") expect(src).toContain(`"${p}"`);
    for (const f of readdirSync(at, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(at.length + 1).replaceAll("\\", "/"))) {
      const known = dirname(f) === "src" ? names.includes(`"${basename(f, ".ts")}"`) : f.startsWith("skills/hic-knowledge/") && dirname(f) !== "skills/hic-knowledge" ? src.includes(`"${basename(dirname(f))}"`) : src.includes(`"${f}"`);
      expect([p, f, known]).toEqual([p, f, true]);
    }
  }
});
