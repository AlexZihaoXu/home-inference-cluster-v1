// Setting up a coding agent (INF-11): the settings the server makes for pi and opencode, and the two scripts that put them in.

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { addressOf, connectScript, forBash, forPowerShell } from "../src/connect/scripts.ts";
import { KEY_PREFIX } from "../src/keys/store.ts";
import type { NodeModelInfo } from "../src/llm.ts";
import { forOpencode, forPi, modelLines, offers, OLD_PROVIDER, piDefault, providerId, type SetupModel, type SetupOf } from "../src/outside/setup.ts";

type Json = Record<string, any>;
// Some run a whole setup several times.
setDefaultTimeout(30_000);
const root = mkdtempSync(join(tmpdir(), "web-connect-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BIG: NodeModelInfo = { id: "big/one", max_context: 300_000, capabilities: { thinking: true, tools: true, images: true }, thinking: { levels: ["none", "low", "high", "xhigh"], default: "low" } };
const SMALL: NodeModelInfo = { id: "small", max_context: 32_768, capabilities: { tools: true } };
const PRICES = { input: 0.25, cached: 0.025, output: 1 };
const LIST: SetupModel[] = [{ info: BIG, id: "the-big-one", name: "The big one", prices: PRICES, others: ["big/one"] }, { info: SMALL, id: "small", name: "small", prices: null, others: [] }];
const PROVIDER = "host.example";
const OF: SetupOf = { id: PROVIDER, product: "Ours", base: "http://host:8490/v1", maxOutput: 65_536 };

describe("the settings", () => {
  test("pi: what each model can do, and no key", () => {
    const p = (forPi(LIST, OF) as Json).providers[PROVIDER];
    expect(p).toMatchObject({ name: "Ours", baseUrl: "http://host:8490/v1", api: "openai-completions" });
    expect(p.apiKey).toBeUndefined();
    expect(p.models[0]).toMatchObject({
      id: "the-big-one", name: "The big one", reasoning: true, input: ["text", "image"], contextWindow: 300_000, maxTokens: 65_536,
      thinkingLevelMap: { off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" },
      cost: { input: 0.25, output: 1, cacheRead: 0.025, cacheWrite: 0 }, compat: { supportsDeveloperRole: false, maxTokensField: "max_completion_tokens" },
    });
    // A small context keeps most of itself for the conversation.
    expect(p.models[1]).toMatchObject({ id: "small", reasoning: false, input: ["text"], contextWindow: 32_768, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
    expect(p.models[1].thinkingLevelMap).toBeUndefined();
  });

  test("Minimal is there for both agents exactly when the model has it", () => {
    const list = [{ ...LIST[0]!, info: { ...BIG, thinking: { levels: ["none", "minimal", "low", "high", "xhigh"], default: "low" } } }];
    expect((forPi(list, OF) as Json).providers[PROVIDER].models[0].thinkingLevelMap).toEqual({ off: "none", minimal: "minimal", low: "low", medium: null, high: "high", xhigh: null, max: "max" });
    const { variants } = (forOpencode(list, OF, null) as Json).provider[PROVIDER].models["the-big-one"];
    expect([Object.keys(variants), variants.minimal]).toEqual([["none", "minimal", "low", "high", "max"], { reasoningEffort: "minimal" }]);
  });

  test("opencode: the form both of its versions read, the key from a file, a default only when asked for", () => {
    const o = forOpencode(LIST, OF, null) as Json;
    expect(Object.keys(o)).toEqual(["$schema", "provider"]);
    const p = o.provider[PROVIDER];
    expect(p.options).toEqual({ baseURL: "http://host:8490/v1", apiKey: "{file:~/.local/share/opencode/host.example.key}" });
    const big = p.models["the-big-one"];
    expect(big).toMatchObject({ name: "The big one", tool_call: true, attachment: true, reasoning: true, limit: { context: 300_000, output: 65_536 } });
    expect(big.cost).toEqual({ input: 0.25, output: 1, cache_read: 0.025 });
    expect(p.models.small.cost).toEqual({ input: 0, output: 0 });
    expect(Object.keys(big.variants)).toEqual(["none", "low", "high", "max"]);
    expect(big.variants.max).toEqual({ reasoningEffort: "max" });
    expect(p.models.small).toMatchObject({ attachment: false, reasoning: false, modalities: { input: ["text"], output: ["text"] } });
    expect(p.models.small.variants).toBeUndefined();
    expect((forOpencode(LIST, OF, "small") as Json).model).toBe(`${PROVIDER}/small`);
  });

  test("the provider goes by the host name, in a form both agents take", () => {
    const names = { "https://Chat.Example.org": "chat.example.org", "http://100.64.0.1:8490": "100.64.0.1", "http://[fd7a::1]:8490": "fd7a--1", "http://localhost:8490": "localhost-server", "http://inference": "inference-server" };
    for (const [address, id] of Object.entries(names)) expect(providerId(address)).toBe(id);
  });

  test("the list: a line for each model, whatever its name has in it, and more columns only when asked for", () => {
    const list = offers([...LIST, { ...LIST[1]!, id: "x", name: "a\tb\nc" }], OF.maxOutput);
    expect(modelLines(list, false)).toBe("the-big-one\tThe big one\nsmall\tsmall\nx\ta b c\n");
    const more = (ids: string) => `the-big-one\tThe big one\t300000\t65536\tpictures${ids}\nsmall\tsmall\t32768\t8192\ttext\nx\ta b c\t32768\t8192\ttext\n`;
    expect(modelLines(list, true)).toBe(more(""));
    expect(modelLines(list, true, true)).toBe(more("\tbig/one"));
  });

  test("what is said about a model is what both agents get", () => {
    const pi = (forPi(LIST, OF) as Json).providers[PROVIDER].models, opencode = (forOpencode(LIST, OF, null) as Json).provider[PROVIDER].models;
    offers(LIST, OF.maxOutput).forEach((o, i) => {
      expect(pi[i]).toMatchObject({ id: o.id, name: o.name, contextWindow: o.context, maxTokens: o.answer });
      expect(opencode[o.id]).toMatchObject({ name: o.name, limit: { context: o.context, output: o.answer }, attachment: o.images });
      expect(pi[i].input.includes("image")).toBe(o.images);
    });
  });
});

// What was in the folder of the package when all was in one, and in its first version.
const V1_21 = `README.md package.json remove.mjs ${["artifacts", "background-commands", "helpers", "hic", "hic-knowledge"].map((s) => `skills/${s}/SKILL.md`).join(" ")} ${"account/admins account/privacy account/settings account/usage-and-electricity api/errors-and-limits api/using-the-api basics/models basics/speed chat/artifacts-and-sharing chat/files-and-tools chat/using-the-chat pi/code-page pi/helpers-and-workflows pi/setup pi/tools-and-commands problems/chat problems/pi".split(" ").map((p) => `skills/hic-knowledge/${p}.md`).join(" ")} ${"agent agents artifacts background browse commands computer feed files find flows follow footer glide helpers ignore index items json link load look monitor notify pattern programs protocol provider ps questions remove sandbox search secrets share tell threads todo tree treeview view waiting wake watch workflow".split(" ").map((n) => `src/${n}.ts`).join(" ")}`;
const V1_0 = `package.json remove.mjs skills/hic/SKILL.md ${"feed index items json link look permission protocol questions remove secrets share view".split(" ").map((n) => `src/${n}.ts`).join(" ")}`;

describe("the scripts", () => {
  const site = (raw: object = {}) => createApp(parseConfig({ data_dir: join(root, "data"), ui_dir: root, web_tools: "off", ...raw }, () => ""));
  const from = async (raw: object, path: string, host: string, method = "GET") => {
    const app = site(raw);
    const r = await app.fetch(new Request(`http://${host}${path}`, { method, headers: { host } }), null as never);
    await app.shutdown();
    return { status: r.status, type: r.headers.get("content-type"), cache: r.headers.get("cache-control"), text: await r.text() };
  };
  const of = (host: string, https = false, productName = "Ours") => (path: string) => connectScript(new Request("http://x/", { headers: { host } }), path, { https, productName });

  test("for anyone, as text, with the address they were asked at", async () => {
    for (const path of ["/connect.sh", "/connect.ps1"]) {
      const s = await from({ allowed_hosts: ["host:8490"], product_name: "Ours" }, path, "host:8490");
      expect([s.status, s.type, s.cache]).toEqual([200, "text/plain; charset=utf-8", "no-store"]);
      expect(s.text).toContain("'http://host:8490'");
      expect(s.text).toContain("'Ours'");
      expect(s.text).not.toContain("@@");
      expect((await from({ allowed_hosts: ["host:8490"] }, path, "other:8490")).status).toBe(421);
    }
    expect((await from({ allowed_hosts: ["host"], https: true }, "/connect.sh", "host")).text).toContain("'https://host'");
  });

  test("nothing of a request can become code: a host is only taken when it is one", () => {
    const ask = (host: string) => addressOf(new Request("http://x/", { headers: { host } }), false);
    for (const host of ["a.b-c.example:80", "100.100.1.3:8490", "[fd7a::1]:8490", "localhost"]) expect(ask(host)).toBe(`http://${host}`);
    for (const host of ["", "a'b", "a;id", "$(id)", "a b", "`id`", "a/b", "a@b", "a:b", "-a", "a\xe9b", "[::1", "a:123456", "x".repeat(300)]) expect(ask(host)).toBeNull();
    expect(of("a';id;'")("/connect.sh")!.status).toBe(421);
    expect(of("host")("/connect.toString")).toBeNull();
  });

  test("a name with quotes in it stays a text", async () => {
    const name = "O'Neil \u2019s $(id) `id` \"x\"\n$&";
    const sh = await of("host", false, name)("/connect.sh")!.text();
    const line = sh.split("\n").find((l) => l.startsWith("  PRODUCT="))!;
    const said = Bun.spawnSync(["bash", "-c", `${line}\nprintf %s "$PRODUCT"`]).stdout.toString();
    expect(said).toBe("O'Neil \u2019s $(id) `id` \"x\" $&");
    expect(forBash("a'b")).toBe(`a'\\''b`);
    expect(forPowerShell("O'Neil \u2019s")).toBe("O''Neil \u2019\u2019s");
  });

  /** Of a script, what a line has between single quotes after this. */
  const said = (script: string, before: string) => script.slice(script.indexOf(before) + before.length).split("'")[1]!;
  test("the packages for pi: all of them as text, and both scripts have its hash, and know the packages and every file in them", async () => {
    const s = await from({ allowed_hosts: ["host:8490"] }, "/connect-pi.txt", "host:8490");
    expect([s.status, s.type]).toEqual([200, "text/plain; charset=utf-8"]);
    const at = resolve(import.meta.dir, "../../../remote/pi"), files = [...s.text.matchAll(/^=====> ([^\n]+)\n([\s\S]*?)(?=^=====> |$(?![\s\S]))/gm)].map((m) => [m[1]!, m[2]!] as const);
    for (const [name, text] of files) expect([name, readFileSync(join(at, name), "utf8") === text]).toEqual([name, true]);
    const names = files.map(([n]) => n), packages = readdirSync(at).filter((n) => n.startsWith("hic-")).sort();
    expect([...new Set(names.map((n) => n.split("/")[0]!))].sort()).toEqual(packages);
    for (const p of packages) {
      const here = (readdirSync(join(at, p), { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice(at.length + 1));
      expect(names.filter((n) => n.startsWith(`${p}/`)).sort()).toEqual(here.sort());
    }
    const sha = new Bun.CryptoHasher("sha256").update(s.text).digest("hex"), { version } = JSON.parse(files.find(([n]) => n === "hic-core/package.json")![1]) as { version: string };
    const inside = new Set([...names.map((n) => n.slice(n.indexOf("/") + 1)), ...V1_21.split(" "), ...V1_0.split(" ")]);
    for (const path of ["/connect.sh", "/connect.ps1"]) {
      const text = await of("host")(path)!.text();
      expect(text).toContain(`'${sha}'`); expect(text).toContain(`'${version}'`); expect(text).not.toContain("@@");
      expect([...text.matchAll(/hic(?:-[a-z]+)+(?=[ )'])/g)].map((m) => m[0]).filter((n) => !["hic-knowledge", "hic-background", "hic-agents"].includes(n) && !packages.includes(n))).toEqual([]);
      for (const p of packages) expect(text).toContain(p);
      const all = said(text, path.endsWith("sh") ? "HIC_FILES=" : "$HicFiles = ").split(" "), folders = said(text, path.endsWith("sh") ? "HIC_FOLDERS=" : "$HicFolders = ").split(" ");
      expect([...inside].filter((n) => !all.includes(n))).toEqual([]);
      expect(folders.at(-1)).toBe("src");
      for (const f of all) if (f.includes("/")) expect(folders).toContain(dirname(f));
      for (const f of folders) for (const g of folders) if (g.startsWith(`${f}/`)) expect(folders.indexOf(g)).toBeLessThan(folders.indexOf(f));
    }
  });

  test("no function in connect.ps1 has the name of an alias: PowerShell would run the other one", async () => {
    const aliases = "ac asnp cat cd chdir clc clear clhy cli clp cls clv cnsn compare copy cp cpi cpp curl cvpa dbp del diff dir dnsn ebp echo epal epcsv epsn erase etsn exsn fc fhx fl foreach ft fw gal gbp gc gci gcm gcs gdr ghy gi gjb gl gm gmo gp gps gpv group gsn gsnp gsv gu gv gwmi h history icm iex ihy ii ipal ipcsv ipmo ipsn irm ise iwmi iwr kill lp ls man md measure mi mount move mp mv nal ndr ni nmo npssc nsn nv ogv oh popd ps pushd pwd r rbp rcjb rcsn rd rdr ren ri rjb rm rmdir rmo rni rnp rp rsn rsnp rujb rv rvpa rwmi sajb sal saps sasv sbp sc select set shcm si sl sleep sls sort sp spjb spps spsv start sujb sv swmi tee trcm type wget where wjb write".split(" ");
    const made = [...(await of("host")("/connect.ps1")!.text()).matchAll(/^\s*function (\w+)/gm)].map((m) => m[1]!.toLowerCase());
    expect(made.length).toBeGreaterThan(40);
    expect(made.filter((n) => aliases.includes(n) || made.indexOf(n) !== made.lastIndexOf(n))).toEqual([]);
  });

  test("both know what the server's settings go by", async () => {
    for (const path of ["/connect.sh", "/connect.ps1"]) {
      const text = await of("host")(path)!.text();
      for (const part of [OLD_PROVIDER, "'host-server'", KEY_PREFIX, ".local/share/opencode", "/v1/setup/models", "/v1/setup/pi", "/v1/setup/pi/default", "/v1/setup/opencode"]) expect(text).toContain(part);
    }
    // Saved as a file, Windows PowerShell 5.1 would read anything else in the computer's old code page.
    expect(await of("host")("/connect.ps1")!.text()).toMatch(/^[\x00-\x7f]*$/);
  });

  test("nothing that the bash and stty of a Mac show wrong", async () => {
    const sh = await Bun.file(new URL("../src/connect/connect.sh", import.meta.url)).text();
    // Its bash 3.2 takes the first byte of a sign like "›" for a part of the name before it: ${NAME}› instead.
    expect(sh.match(/\$[A-Za-z_]\w*[^\x00-\x7f]/g)).toBeNull();
    // Its stty warns on the screen, unless it's asked in one of the two ways that keep quiet.
    expect(sh.split("\n").filter((l) => /\bstty\b/.test(l) && !/^\s*#/.test(l) && !l.includes("2>/dev/null") && !l.includes("stty -g"))).toEqual([]);
  });
  test("bash reads it, and one that breaks off does nothing", async () => {
    const sh = await of("host")("/connect.sh")!.text();
    expect(Bun.spawnSync(["bash", "-n"], { stdin: Buffer.from(sh) }).exitCode).toBe(0);
    expect(sh.trimEnd().split("\n").at(-1)).toBe('main "$@"');
    const cut = Bun.spawnSync(["bash"], { stdin: Buffer.from(sh.trimEnd().slice(0, -9)), env: { ...process.env, HOME: root } });
    expect(cut.stdout.toString()).toBe("");
  });

  /** Runs some of connect.sh; $1 is a folder with the files. */
  const bash = async (code: string, files: Record<string, string> = {}, host = "host", https = false) => {
    const sh = await of(host, https)("/connect.sh")!.text();
    writeFileSync(join(root, "sh"), sh.slice(0, sh.lastIndexOf('main "$@"')));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    return Bun.spawnSync(["bash", "-c", `. "$1/sh"; ID=${PROVIDER} OLD_ID=${OLD_PROVIDER} ADDRESS='${https ? "https" : "http"}://${host}'; ${code}`, "x", root]).stdout.toString();
  };
  const file = (v: object) => `${JSON.stringify(v, null, 2)}\n`;
  /** What connect.sh makes of a file. */
  const merged = async (old: string, add: object) => {
    const code = Number(await bash('merge "$1/old" "$1/add" "$1/new"; echo $?', { old, add: file(add) }));
    return { code, text: code === 0 ? await Bun.file(join(root, "new")).text() : null };
  };
  const ADD = { $schema: "s", model: `${PROVIDER}/m`, provider: { [PROVIDER]: { options: { a: [1] } } } };

  test("only our part of a file changes, to the last space", async () => {
    const old = '{\n    "model": "acme/x",\n    "big": 12345678901234567890, "list": [ 1,2 ],\n    "provider": {\n        "acme": {"name": "\\u00e9 // no comment"}\n    }\n}';
    const { code, text } = await merged(old, ADD);
    expect(code).toBe(0);
    expect(text).toBe(old.replace("acme/x", `${PROVIDER}/m`).replace('comment"}\n', `comment"},\n        "${PROVIDER}": {\n            "options": {\n                "a": [\n                    1\n                ]\n            }\n        }\n`));
    expect((await merged(text!, ADD)).code).toBe(3); // a second time there is nothing to do
    const changed = await merged(text!, { ...ADD, provider: { [PROVIDER]: { options: {} } } });
    expect(JSON.parse(changed.text!)).toEqual({ ...JSON.parse(old), big: 12345678901234567890, model: `${PROVIDER}/m`, provider: { acme: { name: "é // no comment" }, [PROVIDER]: { options: {} } } });
  });

  test("on one line, with Windows' line ends, empty", async () => {
    const one = await merged('{"providers":{"a":{}}}', { providers: { [PROVIDER]: { x: 1 } } });
    expect(JSON.parse(one.text!)).toEqual({ providers: { a: {}, [PROVIDER]: { x: 1 } } });
    expect((await merged(one.text!, { providers: { [PROVIDER]: { x: 1 } } })).code).toBe(3);
    expect((await merged('{\r\n\t"a": 1\r\n}\r\n', { b: 2 })).text).toBe('{\r\n\t"a": 1,\r\n\t"b": 2\r\n}\r\n');
    for (const empty of ["", "\n", "{}", " { } "]) expect(JSON.parse((await merged(empty, { b: 2 })).text!)).toEqual({ b: 2 });
  });

  test("what isn't plain JSON, or has something else in our place, is left alone", async () => {
    for (const old of ['{ // mine\n "a": 1 }', '{"a": 1,}', "{'a': 1}", '{"a": 01}', '{"a": 1', "[]", '"a"', '{"a": 1} x', '{"provider": []}', '{"provider": null}', '{"a": "\t"}']) expect([old, (await merged(old, ADD)).code]).toEqual([old, 4]);
  });

  test("what is there already isn't written again, however it's laid out, and in a file with comments it's found too", async () => {
    const ours = JSON.stringify(ADD);
    expect((await merged(ours, ADD)).code).toBe(3);
    expect((await merged(ours.replace("{", "{ // mine\n").replace("[1]", "[1, /* one */]"), ADD)).code).toBe(3);
    expect((await merged(ours.replace("{", "{ // mine\n").replace("[1]", "[2]"), ADD)).code).toBe(4);
  });

  const KEY = `${KEY_PREFIX}${"a".repeat(39)}Wx1Z`;
  test("what an earlier run set up is read back, from either agent's files", async () => {
    const facts = (v: string) => bash('facts "$1/f"', { f: v });
    const models = "model\tthe-big-one\tThe big one\t300000\t65536\tpictures\toff, low, high, max\t0.25\t0.025\t1\nmodel\tsmall\tsmall\t32768\t8192\ttext\tnone\t0\t0\t0\n";
    expect(await facts(file(forPi(LIST, OF)))).toBe(`address\t${OF.base}\n${models}`);
    expect(await facts(file(forOpencode(LIST, OF, "small")))).toBe(`address\t${OF.base}\n${models}default\t${PROVIDER}/small\n`);
    expect(await facts(`// mine\n${file(piDefault(PROVIDER, "small"))}`)).toBe(`default\t${PROVIDER}/small\n`);
    expect(await facts(file({ other: { key: "x" }, [PROVIDER]: { type: "api_key", key: KEY } }))).toBe(`key\t${KEY}\n`);
    for (const none of ["", "{}", "[]", "{", '{"provider": {"acme": {"models": {"a": {}}}}}', `{"providers": {"${PROVIDER}": []}}`]) expect([none, await facts(none)]).toEqual([none, ""]);
  });

  test("a key from before only goes to the server it was for", async () => {
    const same = async (was: string, host: string, https = false) => (await bash(`same_server '${was}' && echo yes`, {}, host, https)) === "yes\n";
    expect(await same("http://host:8490/v1", "host:8490")).toBe(true);
    expect(await same("https://Host/v1", "host", true)).toBe(true);
    expect(await same("http://host/v1", "host", true)).toBe(true);
    expect(await same("https://host/v1", "host")).toBe(false); // it would go out unencrypted
    for (const was of ["", "host", "http://host:8491/v1", "http://100.64.0.1:8490/v1", "http://host.example/v1", "http://host@other/v1", "http://host/@other:80", "ftp://host/v1"]) expect([was, await same(was, "host:8490")]).toEqual([was, false]);
  });

  test("what changed, in words, and never the key", async () => {
    const changes = async (old: object, now: object, list = LIST) =>
      (await bash('facts "$1/a" >"$1/fa"; facts "$1/b" >"$1/fb"; awk -F "\\t" -v ID="$ID" "$CHANGES" "$1/list" "$1/fa" "$1/fb"', { a: file(old), b: file(now), list: modelLines(offers(list, OF.maxOutput), true, true) })).split("\n").slice(0, -1);
    const [big, small] = LIST as [SetupModel, SetupModel];
    const more = [{ ...big, info: { ...BIG, max_context: 200_000, capabilities: { ...BIG.capabilities, images: false } }, name: "Big" }, { ...small, id: "gone", name: "Gone" }];
    for (const make of [(l: SetupModel[]) => forPi(l, OF), (l: SetupModel[]) => forOpencode(l, OF, null)]) {
      // From when it went by the node's id and had no prices.
      const was = { ...big, id: "big/one", name: "big/one", prices: null };
      expect(await changes(make([was]), make([big]))).toEqual(["names\tmodel renamed: big/one \u2192 the-big-one", "prices\tprices for a million tokens: $0.25 in, $0.025 cached, $1 out"]);
      expect(await changes(make([big]), make([{ ...big, prices: null }]))).toEqual(["prices\tno prices any more"]);
      expect(await changes(make(more), make(LIST))).toEqual([
        "names\tmodel renamed: Big \u2192 The big one", "context\tThe big one: context 200,000 \u2192 300,000", "longest answer\tThe big one: longest answer 50,000 \u2192 65,536",
        "pictures\tThe big one: reads pictures now", "models\tmodel added: small, 32,768 tokens of context", "models\tmodel removed: Gone",
      ]);
      expect(await changes({}, make(LIST))).toEqual([]); // nothing of ours was there
    }
    expect(await changes(forPi(LIST.slice(1), { ...OF, base: "http://old/v1", maxOutput: 100 }), forPi(LIST.slice(1), OF))).toEqual(["new address\tnew address: http://host:8490", "longest answer\tlongest answer 100 \u2192 8,192"]);
    const xhigh = JSON.parse(JSON.stringify(forPi(LIST, OF)).replace('"xhigh":null,"max":"max"', '"xhigh":"xhigh","max":null'));
    expect(await changes(xhigh, forPi(LIST, OF))).toEqual(["thinking levels\tThe big one: thinking levels: off, low, high, max"]);
    expect(await changes(forPi(LIST, OF), forPi(LIST, { ...OF, product: "Other" }))).toEqual(["other settings\tother settings of the models"]);
    expect(await changes({ [PROVIDER]: { key: "sk-inf-old" } }, { [PROVIDER]: { key: KEY } })).toEqual(["new key\tnew key, ending in Wx1Z"]);
    expect(await changes({ defaultProvider: "acme", defaultModel: "x" }, piDefault(PROVIDER, "the-big-one"))).toEqual(["first model\tfirst model acme/x \u2192 The big one"]);
    expect(await changes(piDefault(PROVIDER, "big/one"), piDefault(PROVIDER, "the-big-one"))).toEqual([]);
  });

  test("what has the old name gets the new one, wherever the agents have it, and nothing else changes", async () => {
    const renamed = async (f: string) => { const code = Number(await bash('MOVE=(1) TMP=$1; rename "$1/f" 0 >"$1/g"; echo $?', { f })); return code ? code : await Bun.file(join(root, "g")).text(); };
    const now = (t: string) => t.replaceAll(OLD_PROVIDER, PROVIDER).replaceAll("KEEP", OLD_PROVIDER);
    const settings = '{"defaultProvider": "inference-v1",\t"defaultModel": "a/b", "enabledModels": ["x/*", "inference-v1/a/b:high"], "modelThinkingLevels": {"inference-v1/a/b": "xhigh"}, "compaction": {"modelOverrides": {"inference-v1/a/b": {}}}, "other": "KEEP/x", "theme": "KEEP"}';
    const opencode = '{\r\n  "model": "inference-v1/a/b", "small_model": "inference-v1/s", "instructions": ["KEEP/AGENTS.md"],\r\n  "enabled_providers": ["inference-v1"], "agent": {"x": {"model": "inference-v1/s", "prompt": "KEEP/s"}},\r\n  "provider": { "acme": {}, "inference-v1" : { "name": "KEEP" } }\r\n}';
    for (const f of [settings, opencode, '{"inference-v1": {"key": "k"}}']) expect(await renamed(f.replaceAll("KEEP", OLD_PROVIDER))).toBe(now(f));
    // With both names there, the new one stays.
    for (const both of ['"inference-v1": {"a": 1}, "host.example": {}', '"host.example": {}, "inference-v1": {"a": 1}']) expect(await renamed(`{"providers": {${both}}}`)).toBe('{"providers": {"host.example": {}}}');
    expect(await renamed('{"model": "acme/x"}')).toBe(3);
    expect(await renamed(`// mine\n${settings}`)).toBe(4);
  });

  test("a model gets the id it has now wherever the agents have the one from before, and nothing else changes", async () => {
    const list = modelLines(offers([{ ...LIST[0]!, others: ["pub/Big-One", "big"] }], OF.maxOutput), true, true);
    const renamed = async (f: string, move = "") => {
      const [code, ...said] = (await bash(`MOVE=(${move}) NAMED=("$1/list") TMP=$1; rename "$1/f" 0 >"$1/g"; echo $?; cat "$1/said"`, { f, list })).trimEnd().split("\n");
      return code === "0" ? [await Bun.file(join(root, "g")).text(), ...said] : [Number(code), ...said];
    };
    const [P, NEW] = [PROVIDER, "the-big-one"], line = `names\tmodel renamed: pub/Big-One \u2192 ${NEW}`;
    const settings = (id: string, key = id) => `{"defaultProvider": "${P}", "defaultModel": "${key}", "enabledModels": ["x/*", "${P}/${id}:high", "acme/${"pub/Big-One"}", "${P}/*"], "modelThinkingLevels": {"${P}/${key}": "xhigh"},\t"compaction": {"modelOverrides": {"${P}/${key}": {}}}, "theme": "pub/Big-One"}`;
    expect(await renamed(settings("pub/Big-One"))).toEqual([settings(NEW), line]);
    expect(await renamed(settings("pub\\/Big-One"))).toEqual([settings(NEW), line]);
    expect(await renamed(settings("big"))).toEqual([settings(NEW), `names\tmodel renamed: big \u2192 ${NEW}`]);
    expect(await renamed(settings(NEW))).toEqual([3]);
    const opencode = (id: string) => `{\r\n  "model": "${P}/${id}", "small_model": "${P}/${id}#high", "agent": {"x": {"model": "${P}/${id}", "prompt": "${P}/big"}}, "command": {"y": {"model": "acme/big"}}\r\n}`;
    expect(await renamed(opencode("pub/Big-One"))).toEqual([opencode(NEW), line]);
    // Together with the old name of the server, and that of another server stays.
    expect(await renamed(settings("big").replaceAll(P, OLD_PROVIDER), "1")).toEqual([settings(NEW), `new name\tnew name: ${OLD_PROVIDER} \u2192 ${P}`, `names\tmodel renamed: big \u2192 ${NEW}`]);
    expect(await renamed(settings("big").replaceAll(P, OLD_PROVIDER))).toEqual([3]);
    // Both there: the new one stays as it is.
    expect(await renamed(`{"modelThinkingLevels": {"${P}/big": "low", "${P}/${NEW}": "high"}}`)).toEqual([3]);
    // With comments it's only found.
    expect(await renamed(`// mine\n${settings("big")}`)).toEqual([4]);
    expect(await bash('NAMED=("$1/list") TMP=$1; rename "$1/f" 0 1; cat "$1/said"')).toBe(`names\tmodel renamed: big \u2192 ${NEW}\n`);
  });

  test("our packages among pi's: each added once and written like the others, and out again to the last space", async () => {
    const PI = "/h/.pi/agent", at = `PI_DIR=${PI} HOME=/h OURS="hic hic-agents hic-todos"; `;
    const put = async (f: string, packages = ["hic"]) => { const code = Number(await bash(`${at}merge "$1/f" "$1/add" "$1/g"; echo $?`, { f, add: file({ packages }) })); return code ? code : Bun.file(join(root, "g")).text(); };
    const out = async (f: string, only = "") => { const code = Number(await bash(`${at}json "$1/f" "" "" strip "" "${only}" >"$1/g"; echo $?`, { f })); return code ? code : Bun.file(join(root, "g")).text(); };
    for (const [before, after] of [
      ['{\n  "a": 1\n}\n', '{\n  "a": 1,\n  "packages": [\n    "hic"\n  ]\n}\n'],
      ['{"packages": ["npm:x"]}', '{"packages": ["npm:x", "hic"]}'],
      ['{"packages": ["npm:x","y"]}', '{"packages": ["npm:x","y","hic"]}'],
      ['{\r\n\t"packages": [\r\n\t\t{ "source": "../y" }\r\n\t]\r\n}', '{\r\n\t"packages": [\r\n\t\t{ "source": "../y" },\r\n\t\t"hic"\r\n\t]\r\n}'],
    ] as const) {
      expect(await put(before)).toBe(after);
      expect(await put(after)).toBe(3);
      expect(await out(after)).toBe(before);
      expect(await out(after, "plugin")).toBe(before);
      expect(await out(before)).toBe(3);
    }
    expect(await put('{"packages": []}')).toBe('{"packages": ["hic"]}');
    // However it's written, and nothing that only looks like it.
    for (const ours of ['"./hic"', '"hic/"', '"~/.pi/agent/hic"', '"/h/.pi/agent/./hic"', '{ "source": "./hic", "skills": [] }']) expect([ours, await put(`{"packages": [${ours}]}`)]).toEqual([ours, 3]);
    for (const other of ['"npm:hic"', '"../hic"', '"/x/hic"', '"hic2"']) expect([other, await put(`{"packages": [${other}]}`)]).toEqual([other, `{"packages": [${other}, "hic"]}`]);
    expect(await put('{"packages": "x"}')).toBe(4);
    // All of them, and those that are missing.
    const ALL = ["hic", "hic-agents", "hic-todos"];
    for (const [before, after] of [
      ['{\n  "a": 1\n}\n', '{\n  "a": 1,\n  "packages": [\n    "hic",\n    "hic-agents",\n    "hic-todos"\n  ]\n}\n'],
      ['{"packages": ["npm:x"]}', '{"packages": ["npm:x", "hic", "hic-agents", "hic-todos"]}'],
      ['{\r\n\t"packages": [\r\n\t\t{ "source": "../y" }\r\n\t]\r\n}', '{\r\n\t"packages": [\r\n\t\t{ "source": "../y" },\r\n\t\t"hic",\r\n\t\t"hic-agents",\r\n\t\t"hic-todos"\r\n\t]\r\n}'],
    ] as const) {
      expect(await put(before, ALL)).toBe(after);
      expect(await put(after, ALL)).toBe(3);
      expect(await out(after, "plugin")).toBe(before);
    }
    expect(await put('{"packages": ["./hic", "npm:x", "hic-todos/"], "a": 1}', ALL)).toBe('{"packages": ["./hic", "npm:x", "hic-todos/", "hic-agents"], "a": 1}');
    expect(await put('{"packages": ["hic", "npm:x"]} // c', ["hic"])).toBe(3);
    expect(await put('{"packages": ["hic", "npm:x"]} // c', ALL)).toBe(4);
    // One that isn't in OURS is somebody else's.
    expect(await out('{"packages": ["hic", "hic-notify"]}')).toBe('{"packages": ["hic-notify"]}');
    expect(await put('{"packages": ["hic", /* c */]}')).toBe(3);
  });

  test("taking all of it out: what is ours, in words, and all else as it was", async () => {
    const out = async (f: string) => { const say = await bash('PI_DIR=/h/a OURS=hic; ours_in "$1/f" "$ID"; echo; json "$1/f" "" "" strip >"$1/g"; echo $?', { f }); return [say.split("\n")[0], (await Bun.file(join(root, "g")).text())]; };
    const ID = PROVIDER;
    expect(await out(`{\n  "defaultProvider": "${ID}",\n  "theme": "x",\n  "defaultModel": "m",\n  "packages": ["hic"],\n  "enabledModels": ["${ID}/m", "a/b"],\n  "modelThinkingLevels": {"${ID}/m": "high"},\n  "compaction": {"modelOverrides": {"${ID}/m": {}}}\n}\n`))
      .toEqual(["first model, the package, choices for its models", '{\n  "theme": "x",\n  "enabledModels": ["a/b"]\n}\n']);
    expect(await out(`{"defaultProvider": "acme", "defaultModel": "${ID}/x"}`)).toEqual(["", ""]);
    expect(await out(`{\n  "model": "${ID}/m", "small_model": "${ID}/s",\n  "agent": { "b": { "model": "${ID}/m", "prompt": "${ID}/m" } },\n  "provider": { "a": {}, "${ID}": { "models": { "m": {}, "s": {} } } }\n}`))
      .toEqual(["first model, small model, models of agents, 2 models", `{\n  "agent": { "b": { "prompt": "${ID}/m" } },\n  "provider": { "a": {} }\n}`]);
    expect(await out(`{\n  "${ID}": { "type": "api_key", "key": "k" },\n  "acme": { "key": "z" }\n}\n`)).toEqual(["your key", '{\n  "acme": { "key": "z" }\n}\n']);
    // Put in and taken out, on one line too.
    for (const before of ['{"providers":{"a":{}}}', '{ "providers": { "a": {} } }', '{\n    "providers": {\n        "a": {}\n    }\n}\n']) {
      const there = await merged(before, { providers: { [ID]: { models: [{ id: "m" }] } } });
      expect((await out(there.text!))).toEqual(["1 model", before]);
    }
  });

  // ---- the packages on a computer: the steps of connect.sh after the questions about agents, with the keyboard, the server's
  // settings and curl made up ----

  const EXTRAS = ["hic-background-tasks", "hic-subagents", "hic-cron", "hic-todos", "hic-artifacts", "hic-notify"], NOW = (JSON.parse(readFileSync(resolve(import.meta.dir, "../../../remote/pi/hic-core/package.json"), "utf8")) as { version: string }).version;
  let homes = 0;
  const computer = () => {
    const home = join(root, `home${homes++}`), pi = join(home, ".pi/agent");
    mkdirSync(pi, { recursive: true });
    const put = (name: string, text: string) => { mkdirSync(dirname(join(pi, name)), { recursive: true }); writeFileSync(join(pi, name), text); };
    const get = (name: string) => readFileSync(join(pi, name), "utf8"), has = (name: string) => existsSync(join(pi, name));
    return {
      home, pi, put, get, has,
      folders: () => readdirSync(pi).filter((n) => n.startsWith("hic")).sort(),
      files: (name = "") => readdirSync(join(pi, name), { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.name.includes(".backup-")).map((f) => join(f.parentPath, f.name).slice(join(pi, name).length + 1)).sort(),
      packages: () => (JSON.parse(get("settings.json")) as { packages?: string[] }).packages,
      /** What was there before 1.25.0, as the script of its version put it there: the package, or a list of names of its files when that was all, and
       * its extras by the names they had. */
      old: (version: string, extras: string[] = [], names = "README.md remove.mjs src/index.ts src/look.ts skills/hic/SKILL.md") => {
        for (const n of names.split(" ")) put(`hic/${n}`, "old\n");
        for (const x of extras) { for (const f of ["src/index.ts", "src/part.ts", "README.md"]) put(`${x}/${f}`, "old\n"); put(`${x}/package.json`, `{"name": "${x}", "version": "${version}"}`); }
        put("hic/package.json", `{"name": "hic", "version": "${version}"}`);
        put("hic/hic.json", `{\n  "provider": "${PROVIDER}",\n  "address": "http://host",\n  "web": "no"\n}\n`);
        put("hic/state.json", STATE);
        put("settings.json", JSON.stringify({ packages: ["hic", ...extras] }));
        put("auth.json", `{\n  "${PROVIDER}": {\n    "type": "api_key",\n    "key": "${KEY}"\n  }\n}\n`);
        put("models.json", file(forPi(LIST, OF)));
      },
      /** Runs it: what is chosen at the start, the extras that are picked ("1 0 0 1 0 1"), 1 for no to following pi, and what else. */
      run: async (what: string, o: { pick?: string; no?: boolean; first?: string } = {}) => {
        const pack = join(root, "pack.txt");
        if (!existsSync(pack)) writeFileSync(pack, await of("host")("/connect-pi.txt")!.text());
        writeFileSync(join(root, "models.txt"), modelLines(offers(LIST, OF.maxOutput), true, true));
        writeFileSync(join(root, "pi.txt"), file(forPi(LIST, OF)));
        return bash(`HOME='${home}'; unset PI_CODING_AGENT_DIR XDG_CONFIG_HOME
          eval "$(sed -n '/^main() {/,/^  umask/p' "$1/sh" | sed 1d)"; ID=${PROVIDER} ADDRESS=http://host KEY=${KEY}
          TMP=$(mktemp -d "$1/tmp.XXXXXX") COLS=100 ROWS=60 WIDE=76 VALUES=17 FANCY=; cp "$1/models.txt" "$TMP/models"; NAMED=("$TMP/models" "$TMP/models")
          while IFS=$'\t' read -r id name _; do MODEL_IDS+=("$id") MODEL_NAMES+=("$name"); done <"$TMP/models"
          curl() { while [ $# -gt 0 ]; do [ "$1" != -o ] || cp '${pack}' "$2"; shift; done; }
          settings() { cp '${join(root, "pi.txt")}' "$2"; }
          menu() { draw; case $1 in one) AT=${o.no ? 1 : 0} ;; *) echo "picked at first: \${ON[*]}"; ${o.pick ? `ON=(${o.pick})` : ":"} ;; esac; }
          find_earlier; WHAT='${what}' PICKED=(1 0) INSTALLED=(1 0) BEGIN=('' '')
          ${o.first ?? ""}
          if [ "$WHAT" = remove ]; then remove; else ask_follow; ask_extras; prepare; write_files; summary; show_written; by_hand; fi`);
      },
    };
  };
  const ALL = ["hic-core", ...EXTRAS], sorted = [...ALL].sort(), STATE = '{"device":"d","allowed":[]}';
  /** What stays of the folder hic for a pi that is open with the package of that version. */
  const STAYS = ["hic.json", "package.json", "state.json"], stays = (c: ReturnType<typeof computer>, version: string) => { expect(JSON.parse(c.get("hic/package.json"))).toMatchObject({ name: "hic", version }); expect(JSON.parse(c.get("hic/package.json"))).not.toHaveProperty("pi"); expect(c.get("hic/state.json")).toBe(STATE); };
  const WERE: Record<string, string> = { hic: "hic-core", "hic-background": "hic-background-tasks", "hic-agents": "hic-subagents" }, now = (n: string) => WERE[n] ?? n;
  /** Every file of a package as the server hands it out, and nothing else but these. */
  const whole = (c: ReturnType<typeof computer>, name: string, more: string[] = name === "hic-core" ? ["hic.json"] : []) => {
    const at = resolve(import.meta.dir, "../../../remote/pi", name), files = readdirSync(at, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice(at.length + 1));
    expect([name, c.files(name)]).toEqual([name, [...files, ...more].sort()]);
    for (const f of files) expect([f, c.get(`${name}/${f}`) === readFileSync(join(at, f), "utf8")]).toEqual([f, true]);
  };

  test("new: all extras are picked, and each package gets its folder and its entry", async () => {
    const c = computer();
    c.put("settings.json", '{\n  "theme": "x",\n  "packages": ["npm:y"]\n}\n');
    const out = await c.run("set up");
    expect(out).toContain("Which extras for pi?");
    expect(out).toContain("picked at first: 1 1 1 1 1 1");
    expect(out).toMatch(/Extras +all/);
    expect(c.folders()).toEqual(sorted);
    for (const n of ALL) whole(c, n);
    expect(c.get("settings.json")).toBe(`{\n  "theme": "x",\n  "packages": ["npm:y", ${ALL.map((n) => `"${n}"`).join(", ")}]\n}\n`);
    // Again: nothing to do.
    const before = c.files();
    expect(await c.run("update")).toContain("Nothing was written");
    expect(c.files()).toEqual(before);
  });

  test("new: with none, with some, and without following pi", async () => {
    const none = computer();
    expect(await none.run("set up", { pick: "0 0 0 0 0 0" })).toMatch(/Extras +none/);
    expect([none.folders(), none.packages()]).toEqual([["hic-core"], ["hic-core"]]);
    const some = computer();
    expect(await some.run("set up", { pick: "0 1 0 1 0 0" })).toMatch(/Extras +Subagents, To-do list/);
    expect([some.folders(), some.packages()]).toEqual([["hic-core", "hic-subagents", "hic-todos"], ["hic-core", "hic-subagents", "hic-todos"]]);
    const no = computer(), out = await no.run("set up", { no: true });
    expect(out).not.toContain("extras");
    expect(no.files("hic-core")).toEqual(["hic.json"]);
    expect(no.has("settings.json")).toBe(false);
  });

  test("an update from when all was in one package: every extra comes along, and what isn't the package's stays", async () => {
    for (const [names, version] of [[V1_21, "1.21.1"], [V1_0, "1.0.0"]] as const) {
      const c = computer();
      c.old(version, [], names);
      c.put("hic/notes.txt", "mine"); c.put("hic/src/mine.ts", "mine"); c.put("hic/skills/mine/SKILL.md", "mine");
      const settings = '{\r\n\t"packages": [\r\n\t\t"npm:y",\r\n\t\t{ "source": "./hic", "themes": [] },\r\n\t\t"../z"\r\n\t]\r\n}';
      c.put("settings.json", settings);
      const answers = c.get("hic/hic.json"), out = await c.run("update");
      expect(out).not.toContain("Which extras");
      expect(out).toContain(`hic ${version} → hic-core ${NOW}\n`);
      expect(out.split("hic is in parts now, each in a folder of its own").length).toBe(2);
      expect(c.folders()).toEqual(["hic", ...sorted]);
      for (const n of ALL) whole(c, n);
      expect(c.files("hic")).toEqual([...STAYS, "notes.txt", "skills/mine/SKILL.md", "src/mine.ts"].sort());
      stays(c, version);
      expect([c.get("hic-core/hic.json"), c.get("hic/hic.json"), c.get("hic/src/mine.ts")]).toEqual([answers, answers, "mine"]);
      expect(c.get("settings.json")).toBe(settings.replace("./hic", "hic-core").replace('"../z"', `"../z"${EXTRAS.map((n) => `,\r\n\t\t"${n}"`).join("")}`));
      expect(await c.run("update")).toContain("Nothing was written");
    }
  });

  test("an update from the names before 1.25.0: each entry gets the new name where it is, and the extras that were chosen stay", async () => {
    for (const [version, extras] of [["1.24.0", ["hic-background", "hic-agents", "hic-cron", "hic-todos", "hic-artifacts", "hic-notify"]], ["1.23.0", ["hic-agents", "hic-todos"]], ["1.22.0", ["hic-background"]], ["1.24.0", []]] as const) {
      const c = computer();
      c.old(version, [...extras]);
      c.put("hic-agents-mine/package.json", "{}");
      c.put("settings.json", JSON.stringify({ packages: [extras[0] ?? "npm:x", { source: "./hic" }, "npm:y", ...extras.slice(1)] }));
      const out = await c.run("update"), left = extras.length ? [] : ["npm:x"];
      expect(out).toContain(`hic ${version} → hic-core ${NOW}\n`);
      expect(out).not.toContain("Which extras");
      expect(c.packages() as unknown[]).toEqual([...left, ...extras.slice(0, 1).map(now), { source: "hic-core" }, "npm:y", ...extras.slice(1).map(now)]);
      expect(c.folders()).toEqual(["hic", "hic-agents-mine", "hic-core", ...extras.map(now)].sort());
      for (const n of ["hic-core", ...extras.map(now)]) whole(c, n);
      expect(c.files("hic")).toEqual(STAYS);
      stays(c, version);
      expect(await c.run("update")).toContain("Nothing was written");
      // With Change they're picked as they were, and with no to following pi all goes but the answers.
      expect(await c.run("change")).toContain(`picked at first: ${EXTRAS.map((n) => (extras.map(now).includes(n) ? 1 : 0)).join(" ")}\n`);
      await c.run("change", { no: true });
      expect([c.folders(), c.files("hic-core"), c.packages()]).toEqual([["hic-agents-mine", "hic-core"], ["hic.json"], [...left, "npm:y"]]);
    }
  });

  test("changing or removing right from the names before 1.25.0", async () => {
    const before = () => { const c = computer(); c.old("1.24.0", ["hic-background", "hic-agents", "hic-todos"]); c.put("hic-agents/mine.txt", "mine"); return c; };
    const some = before(), out = await some.run("change", { pick: "1 0 0 0 1 0" });
    expect(out).toContain("picked at first: 1 1 0 1 0 0");
    expect(out).toContain("extra added: Artifacts");
    expect(out).toContain("extra removed: Subagents");
    expect([some.packages(), some.folders()]).toEqual([["hic-core", "hic-background-tasks", "hic-artifacts"], ["hic", "hic-agents", "hic-artifacts", "hic-background-tasks", "hic-core"]]);
    expect(some.files("hic-agents")).toEqual(["mine.txt"]);
    const none = before();
    expect(await none.run("change", { no: true })).toContain("not followed from");
    expect([none.packages(), none.files().filter((f) => f.startsWith("hic"))]).toEqual([undefined, ["hic-agents/mine.txt", "hic-core/hic.json"]]);
    expect(none.get("hic-core/hic.json")).toContain('"web": "no"');
    // And the no is remembered, also one from before.
    none.put("hic/hic.json", none.get("hic-core/hic.json"));
    rmSync(join(none.pi, "hic-core"), { recursive: true });
    await none.run("change", { no: true });
    expect(none.files().filter((f) => f.startsWith("hic"))).toEqual(["hic-agents/mine.txt", "hic-core/hic.json"]);
    for (const c of [before(), before()]) {
      const updated = c.home.endsWith(`home${homes - 1}`);
      if (updated) await c.run("update");
      const gone = await c.run("remove");
      expect(gone).toContain(updated ? "what it keeps" : "~/.pi/agent/hic ");
      expect(c.files().filter((f) => f.startsWith("hic"))).toEqual(["hic-agents/mine.txt"]);
      expect(c.packages()).toBeUndefined();
    }
  });

  test("an update that was cut off before: the next one makes it whole, and pi never had both names in its settings", async () => {
    // The power goes at each of its steps: when a folder or a file is put in its place, or an old one is taken out.
    for (const step of ["put_packages", "put_file .*settings.json", "drop_former .*hic$", "drop_former .*hic-agents$", "take_ours .*agent/hic$"]) {
      const c = computer();
      c.old("1.24.0", ["hic-background", "hic-agents"]);
      const [f, at = ""] = step.split(" ");
      await c.run("update", { first: `eval "real_$(declare -f ${f})"; ${f}() { if [[ "${f} $*" =~ ${f}.*${at.replace(".*", "")} ]]; then ${f === "put_packages" ? "real_put_packages;" : ""} exit 1; fi; real_${f} "$@"; }` });
      const packages = c.packages()!;
      expect([step, packages.length, new Set(packages.map(now)).size]).toEqual([step, 3, 3]);
      expect([step, packages.some((n) => n in WERE) && packages.some((n) => !(n in WERE))]).toEqual([step, false]);
      // What pi loads is whole.
      for (const n of packages) if (n in WERE) expect(c.has(`${n}/src/index.ts`)).toBe(true); else whole(c, n);
      await c.run("update");
      expect([step, c.packages(), c.folders()]).toEqual([step, ["hic-core", "hic-background-tasks", "hic-subagents"], ["hic", "hic-background-tasks", "hic-core", "hic-subagents"]]);
      stays(c, "1.24.0");
      expect(c.files("hic")).toEqual(STAYS);
    }
  });

  test("somebody works on hic, or has another folder of that name: hands off", async () => {
    const c = computer(), work = join(c.home, "work");
    c.old("1.24.0");
    cpSync(join(c.pi, "hic"), work, { recursive: true }); rmSync(join(c.pi, "hic"), { recursive: true }); symlinkSync(work, join(c.pi, "hic"));
    expect(await c.run("update")).toContain("Nothing was written");
    expect([c.folders(), c.packages()]).toEqual([["hic"], ["hic"]]);
    const other = computer();
    other.put("hic/package.json", '{"name": "their-hic"}'); other.put("hic/src/index.ts", "theirs");
    other.put("settings.json", '{"packages": ["hic"]}');
    await other.run("set up", { pick: "0 0 0 0 0 0" });
    expect([other.packages(), other.get("hic/src/index.ts")]).toEqual([["hic", "hic-core"], "theirs"]);
    await other.run("remove");
    expect([other.packages(), other.files("hic")]).toEqual([["hic"], ["package.json", "src/index.ts"]]);
    const taken = computer();
    taken.put("hic-core/package.json", '{"name": "theirs"}');
    expect(await taken.run("set up")).toContain("can't follow pi. There is another folder ~/.pi/agent/hic-core");
    expect(taken.files("hic-core")).toEqual(["package.json"]);
  });

  test("an update keeps the extras that are there, also when one was taken out with pi remove", async () => {
    const c = computer();
    await c.run("set up", { pick: "1 1 0 0 0 0" });
    c.put("settings.json", '{"packages": ["hic-core", "hic-subagents"]}');
    for (const n of ["hic-core", "hic-subagents", "hic-background-tasks"]) c.put(`${n}/package.json`, `{"name": "${n}", "version": "1.22.0-before"}`);
    c.put("hic-subagents/mine.txt", "mine");
    await c.run("update");
    whole(c, "hic-core"); whole(c, "hic-subagents", ["mine.txt"]);
    expect([c.packages(), c.folders()]).toEqual([["hic-core", "hic-subagents"], ["hic-background-tasks", "hic-core", "hic-subagents"]]);
    expect(c.get("hic-background-tasks/package.json")).toContain("before");
    // With Change it isn't picked, and what is left of it goes; picked, it comes back.
    expect(await c.run("change")).toContain("picked at first: 0 1 0 0 0 0");
    expect([c.packages(), c.folders()]).toEqual([["hic-core", "hic-subagents"], ["hic-core", "hic-subagents"]]);
    expect(await c.run("change", { pick: "1 1 0 0 0 0" })).toContain("extra added: Background commands");
    expect(c.packages()).toEqual(["hic-core", "hic-subagents", "hic-background-tasks"]);
    // Only its entry is there: an update puts the folder back.
    rmSync(join(c.pi, "hic-subagents"), { recursive: true });
    await c.run("update");
    whole(c, "hic-subagents");
  });

  test("change: extras are added and taken out, and all of them go with hic", async () => {
    const c = computer();
    await c.run("set up", { pick: "1 1 0 0 0 0" });
    c.put("hic-subagents/mine.txt", "mine");
    const out = await c.run("change", { pick: "1 0 0 1 0 0" });
    expect(out).toContain("extra added: To-do list");
    expect(out).toContain("extra removed: Subagents");
    expect([c.packages(), c.files("hic-subagents")]).toEqual([["hic-core", "hic-background-tasks", "hic-todos"], ["mine.txt"]]);
    // What is left isn't ours, so it's in the way.
    expect(await c.run("change")).toContain("Subagents can't be added. There is another folder\n    ~/.pi/agent/hic-subagents");
    rmSync(join(c.pi, "hic-subagents"), { recursive: true });
    await c.run("change", { no: true });
    expect([c.folders(), c.files("hic-core"), c.get("settings.json")]).toEqual([["hic-core"], ["hic.json"], "{\n}\n".replace("\n", "")]);
  });

  test("scheduled jobs come with subagents, and go with them", async () => {
    const c = computer();
    expect(await c.run("set up", { pick: "0 0 1 0 0 0" })).toMatch(/Extras +Subagents, Scheduled jobs\n.*Scheduled jobs need Subagents: both in/);
    expect(c.packages()).toEqual(["hic-core", "hic-subagents", "hic-cron"]);
    whole(c, "hic-cron");
    const out = await c.run("change", { pick: "0 0 0 1 0 0" });
    expect(out).not.toContain("need Subagents");
    expect(c.packages()).toEqual(["hic-core", "hic-todos"]);
    // The keys: what is changed takes the other one along.
    const pairs = (on: string, at: number) => bash(`eval "$(sed -n '/^in_pairs() {/,/^}/p' "$1/sh")"; LABELS=(A Subagents Jobs) pair='2 1' said='' ON=(${on}); in_pairs ${at}; printf '%s|%s' "\${ON[*]}" "$said"`);
    expect(await Promise.all([pairs("0 0 1", 2), pairs("1 0 1", 1), pairs("0 1 0", 1), pairs("0 1 1", 2), pairs("0 0 0", 1)])).toEqual(["0 1 1|Jobs need Subagents: both in", "1 0 0|Jobs need Subagents: both out", "0 1 0|", "0 1 1|", "0 0 0|"]);
  });

  test("the update from the version before scheduled jobs tells of them once, and doesn't add them", async () => {
    const c = computer(), NEW = "There is a new extra, Scheduled jobs. Change adds it";
    c.old("1.22.0", ["hic-background", "hic-agents"]);
    expect((await c.run("update")).split(NEW).length).toBe(2);
    expect(c.packages()).toEqual(["hic-core", "hic-background-tasks", "hic-subagents"]);
    expect(await c.run("update")).not.toContain(NEW);
    expect(await c.run("change", { pick: "1 1 1 0 0 0" })).toContain("extra added: Scheduled jobs");
    expect(c.packages()).toEqual(["hic-core", "hic-background-tasks", "hic-subagents", "hic-cron"]);
  });

  test("a folder of somebody else with the name of an extra is never touched, nor its entry", async () => {
    const c = computer(), theirs = '{"name": "their-agents"}';
    c.old("1.21.1", [], V1_21);
    c.put("hic-subagents/package.json", theirs); c.put("hic-subagents/src/index.ts", "theirs"); c.put("hic-todos/x", "theirs");
    c.put("settings.json", '{"packages": ["hic", "hic-subagents"]}');
    expect(await c.run("update")).toContain("Subagents can't be added. There is another folder\n    ~/.pi/agent/hic-subagents");
    expect(c.packages()).toEqual(["hic-core", "hic-subagents", "hic-background-tasks", "hic-artifacts", "hic-notify"]);
    expect(await c.run("change")).toMatch(/Scheduled jobs can't be added without Subagents[^]*picked at first: 1 1 1\n/);
    await c.run("remove");
    expect(c.get("settings.json")).toBe('{"packages": ["hic-subagents"]}');
    expect(c.files().filter((f) => f.startsWith("hic"))).toEqual(["hic-subagents/package.json", "hic-subagents/src/index.ts", "hic-todos/x"]);
    expect(c.get("hic-subagents/package.json")).toBe(theirs);
  });

  test("removing takes out all that is there: some are missing, one is without its entry, one is a link", async () => {
    const c = computer();
    await c.run("set up", { pick: "1 1 0 1 0 0" });
    c.put("hic/state.json", "{}"); c.put("hic-todos/mine.txt", "mine");
    const work = join(c.home, "work");
    cpSync(join(c.pi, "hic-background-tasks"), work, { recursive: true });
    rmSync(join(c.pi, "hic-background-tasks"), { recursive: true });
    symlinkSync(work, join(c.pi, "hic-background-tasks"));
    c.put("settings.json", '{"packages": ["hic-core", "npm:y", "hic-background-tasks", "hic-todos"]}');
    const out = await c.run("remove");
    expect(out).toMatch(/~\/\.pi\/agent\/hic-core +the package\n +~\/\.pi\/agent\/hic +what it keeps\n/);
    expect(out).toMatch(/3 folders in ~\/\.pi\/agent +its extras, hic-\*/);
    expect(out).toMatch(/settings\.json +the packages\n/);
    expect(c.get("settings.json")).toBe('{"packages": ["npm:y"]}');
    expect(c.files().filter((f) => f.startsWith("hic"))).toEqual(["hic-todos/mine.txt"]);
    expect(existsSync(join(work, "src/index.ts"))).toBe(true);
    // A link isn't written to either.
    symlinkSync(work, join(c.pi, "hic-background-tasks"));
    writeFileSync(join(work, "package.json"), '{"name": "hic-background-tasks", "version": "0"}');
    c.put("settings.json", '{"packages": ["hic-background-tasks"]}');
    await c.run("change", { pick: "1 0 0 0 0" });
    expect(readFileSync(join(work, "package.json"), "utf8")).toContain('"0"');
    expect(c.packages()).toEqual(["hic-background-tasks", "hic-core", "hic-subagents"]);
  });

  test("when something can't be written, all is as it was before", async () => {
    for (const first of [
      "mv() { case $2 in */hic-todos) return 1 ;; esac; command mv \"$@\"; }", // half of the folders are in their places
      "cp() { case $2 in */hic-todos/.) return 1 ;; esac; command cp \"$@\"; }",
      "put_file() { return 1; }", // that is settings.json
    ]) {
      const c = computer();
      c.old("1.21.1", [], V1_21);
      const before = c.files().map((f) => [f, c.get(f)]);
      expect(await c.run("update", { first })).toContain("Couldn't write");
      expect(c.files().map((f) => [f, c.get(f)])).toEqual(before);
      expect(c.folders()).toEqual(["hic"]);
      // And the next time it works.
      await c.run("update");
      expect([c.folders(), c.packages()]).toEqual([["hic", ...sorted], ALL]);
    }
  });

  test("settings with comments: the folders are there, and it says which entries to add or to take out", async () => {
    const c = computer();
    c.old("1.21.1", [], V1_21);
    c.put("settings.json", '{\n  // mine\n  "packages": ["hic"]\n}\n');
    const old = c.files("hic"), out = await c.run("update");
    expect(out).toContain("settings.json has comments or isn't plain JSON, so it was");
    expect(out).toContain("package renamed: hic → hic-core\n");
    expect(out).toContain('"hic-subagents",\n');
    expect([c.folders(), c.get("settings.json")]).toEqual([["hic", ...sorted], '{\n  // mine\n  "packages": ["hic"]\n}\n']);
    // pi goes on with the old one until then, also after another update.
    expect(await c.run("update")).toContain("package renamed: hic → hic-core\n");
    expect(c.files("hic")).toEqual(old);
    c.put("settings.json", `{\n  // mine\n  "packages": ${JSON.stringify(ALL)}\n}\n`);
    await c.run("update");
    expect(c.files("hic")).toEqual(STAYS);
    expect(await c.run("update")).toContain("Nothing was written");
    const less = await c.run("change", { pick: "1 0 0 1 1 0" });
    expect(less).toContain("Take out of packages there: hic-subagents hic-cron hic-notify");
    expect(less).not.toContain("Add this");
    expect(c.folders()).toEqual(["hic", "hic-artifacts", "hic-background-tasks", "hic-core", "hic-todos"]);
  });
});
