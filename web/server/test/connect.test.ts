// Setting up a coding agent (INF-11): the settings the server makes for pi and opencode, and the two scripts that put them in.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { addressOf, connectScript, forBash, forPowerShell } from "../src/connect/scripts.ts";
import { KEY_PREFIX } from "../src/keys/store.ts";
import type { NodeModelInfo } from "../src/llm.ts";
import { forOpencode, forPi, modelLines, PROVIDER, type SetupOf } from "../src/outside/setup.ts";

type Json = Record<string, any>;
const root = mkdtempSync(join(tmpdir(), "web-connect-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BIG: NodeModelInfo = { id: "big/one", max_context: 300_000, capabilities: { thinking: true, tools: true, images: true }, thinking: { levels: ["none", "low", "high", "xhigh"], default: "low" } };
const SMALL: NodeModelInfo = { id: "small", max_context: 32_768, capabilities: { tools: true } };
const LIST = [{ info: BIG, name: "The big one" }, { info: SMALL, name: "small" }];
const OF: SetupOf = { product: "Ours", base: "http://host:8490/v1", maxOutput: 65_536 };

describe("the settings", () => {
  test("pi: what each model can do, and no key", () => {
    const p = (forPi(LIST, OF) as Json).providers[PROVIDER];
    expect(p).toMatchObject({ name: "Ours", baseUrl: "http://host:8490/v1", api: "openai-completions" });
    expect(p.apiKey).toBeUndefined();
    expect(p.models[0]).toMatchObject({
      id: "big/one", name: "The big one", reasoning: true, input: ["text", "image"], contextWindow: 300_000, maxTokens: 65_536,
      thinkingLevelMap: { off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: "xhigh", max: null },
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, compat: { supportsDeveloperRole: false, maxTokensField: "max_completion_tokens" },
    });
    // A small context keeps most of itself for the conversation.
    expect(p.models[1]).toMatchObject({ id: "small", reasoning: false, input: ["text"], contextWindow: 32_768, maxTokens: 8192 });
    expect(p.models[1].thinkingLevelMap).toBeUndefined();
  });

  test("opencode: the form both of its versions read, the key from a file, a default only when asked for", () => {
    const o = forOpencode(LIST, OF, null) as Json;
    expect(Object.keys(o)).toEqual(["$schema", "provider"]);
    const p = o.provider[PROVIDER];
    expect(p.options).toEqual({ baseURL: "http://host:8490/v1", apiKey: "{file:~/.local/share/opencode/inference-v1.key}" });
    expect(p.models["big/one"]).toMatchObject({ name: "The big one", tool_call: true, attachment: true, reasoning: true, limit: { context: 300_000, output: 65_536 }, cost: { input: 0, output: 0 } });
    expect(Object.keys(p.models["big/one"].variants)).toEqual(["none", "low", "high", "xhigh"]);
    expect(p.models.small).toMatchObject({ attachment: false, reasoning: false, modalities: { input: ["text"], output: ["text"] } });
    expect(p.models.small.variants).toBeUndefined();
    expect((forOpencode(LIST, OF, "small") as Json).model).toBe(`${PROVIDER}/small`);
  });

  test("the list: a line for each model, whatever its name has in it", () => {
    expect(modelLines([...LIST, { info: { ...SMALL, id: "x" }, name: "a\tb\nc" }])).toBe("big/one\tThe big one\nsmall\tsmall\nx\ta b c\n");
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

  test("both know what the server's settings go by", async () => {
    for (const path of ["/connect.sh", "/connect.ps1"]) {
      const text = await of("host")(path)!.text();
      for (const part of [PROVIDER, KEY_PREFIX, ".local/share/opencode/$ID.key".replace("$ID", path === "/connect.sh" ? "$ID" : "$Id"), "/v1/setup/models", "/v1/setup/pi", "/v1/setup/pi/default", "/v1/setup/opencode"]) expect(text).toContain(part);
    }
    // Saved as a file, Windows PowerShell 5.1 would read anything else in the computer's old code page.
    expect(await of("host")("/connect.ps1")!.text()).toMatch(/^[\x00-\x7f]*$/);
  });

  test("bash reads it, and one that breaks off does nothing", async () => {
    const sh = await of("host")("/connect.sh")!.text();
    expect(Bun.spawnSync(["bash", "-n"], { stdin: Buffer.from(sh) }).exitCode).toBe(0);
    expect(sh.trimEnd().split("\n").at(-1)).toBe('main "$@"');
    const cut = Bun.spawnSync(["bash"], { stdin: Buffer.from(sh.trimEnd().slice(0, -9)), env: { ...process.env, HOME: root } });
    expect(cut.stdout.toString()).toBe("");
  });

  /** What connect.sh makes of a file. */
  const merged = async (old: string, add: object) => {
    const sh = await of("host")("/connect.sh")!.text();
    writeFileSync(join(root, "sh"), sh.slice(0, sh.lastIndexOf('main "$@"')));
    writeFileSync(join(root, "old"), old);
    writeFileSync(join(root, "add"), `${JSON.stringify(add, null, 2)}\n`);
    const r = Bun.spawnSync(["bash", "-c", `. "$1/sh"; ID=${PROVIDER}; merge "$1/old" "$1/add" "$1/new"; echo $?`, "x", root]);
    const code = Number(r.stdout.toString());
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
});
