// Setting up a coding agent (INF-11): the settings the server makes for pi and opencode, and the two scripts that put them in.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { addressOf, connectScript, forBash, forPowerShell } from "../src/connect/scripts.ts";
import { KEY_PREFIX } from "../src/keys/store.ts";
import type { NodeModelInfo } from "../src/llm.ts";
import { forOpencode, forPi, modelLines, offers, OLD_PROVIDER, piDefault, providerId, type SetupModel, type SetupOf } from "../src/outside/setup.ts";

type Json = Record<string, any>;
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

  test("the package for pi: all of it as text, and both scripts have its hash", async () => {
    const s = await from({ allowed_hosts: ["host:8490"] }, "/connect-pi.txt", "host:8490");
    expect([s.status, s.type]).toEqual([200, "text/plain; charset=utf-8"]);
    const at = resolve(import.meta.dir, "../../../remote/pi"), files = [...s.text.matchAll(/^=====> ([^\n]+)\n([\s\S]*?)(?=^=====> |$(?![\s\S]))/gm)].map((m) => [m[1]!, m[2]!] as const);
    for (const [name, text] of files) expect([name, readFileSync(join(at, name), "utf8") === text]).toEqual([name, true]);
    const names = files.map(([n]) => n);
    for (const name of ["package.json", "remove.mjs", "README.md", "skills/hic/SKILL.md", "skills/helpers/SKILL.md", "skills/background-commands/SKILL.md", "skills/artifacts/SKILL.md", "skills/hic-knowledge/SKILL.md", "skills/hic-knowledge/basics/speed.md", ...readdirSync(join(at, "src")).map((f) => `src/${f}`)]) expect(names).toContain(name);
    expect(names.some((n) => n.startsWith("test"))).toBe(false);
    const sha = new Bun.CryptoHasher("sha256").update(s.text).digest("hex"), { version } = JSON.parse(files.find(([n]) => n === "package.json")![1]) as { version: string };
    for (const path of ["/connect.sh", "/connect.ps1"]) { const text = await of("host")(path)!.text(); expect(text).toContain(`'${sha}'`); expect(text).toContain(`'${version}'`); expect(text).not.toContain("@@"); }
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

  test("our package among pi's: added once and written like the others, and out again to the last space", async () => {
    const PI = "/h/.pi/agent", at = `PI_DIR=${PI} HOME=/h; `;
    const put = async (f: string) => { const code = Number(await bash(`${at}merge "$1/f" "$1/add" "$1/g"; echo $?`, { f, add: file({ packages: ["hic"] }) })); return code ? code : Bun.file(join(root, "g")).text(); };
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
    expect(await put('{"packages": ["hic", /* c */]}')).toBe(3);
  });

  test("taking all of it out: what is ours, in words, and all else as it was", async () => {
    const out = async (f: string) => { const say = await bash('PI_DIR=/h/a; ours_in "$1/f" "$ID"; echo; json "$1/f" "" "" strip >"$1/g"; echo $?', { f }); return [say.split("\n")[0], (await Bun.file(join(root, "g")).text())]; };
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
});
