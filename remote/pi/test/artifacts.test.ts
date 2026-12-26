// The tool for artifacts, with real files and a small server that keeps versions as HIC does.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARTIFACT, ArtifactTool } from "../hic-artifacts/src/artifacts.ts";
import { Computer } from "../hic-core/src/computer.ts";

type Json = Record<string, any>;
const KEY = "the-very-secret-key";
let top = "", dir = "", server: ReturnType<typeof Bun.serve>, asked: Json[] = [], kept: Json[] = [], entries: Json[] = [], old = false, key: string | undefined = KEY;
const card = ({ texts, ...a }: Json) => ({ ...a, version: texts.length });
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "hic-artifacts-"));
  dir = join(top, "work");
  mkdirSync(join(dir, "src"), { recursive: true });
  [asked, kept, entries, old, key] = [[], [], [], false, KEY];
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(q) {
      const url = new URL(q.url), body: Json | null = q.method === "POST" ? await q.json() as Json : null, id = url.pathname.split("/")[3];
      asked.push({ method: q.method, path: url.pathname + url.search, key: q.headers.get("authorization"), body });
      if (old) return Response.json({ error: { code: "unknown_url", message: "nothing here" } }, { status: 404 });
      const a = kept.find((x) => x.id === id);
      if (id && !a) return Response.json({ error: { code: "not_found", message: "There is no artifact with this id." } }, { status: 404 });
      if (!body) {
        if (!a) return Response.json({ data: kept.filter((x) => x.title.includes(url.searchParams.get("q") ?? "")).map(card) });
        const n = Number(url.searchParams.get("version") ?? a.texts.length);
        return Response.json({ ...card(a), content: a.texts[n - 1], content_version: n });
      }
      const more = { source: { kind: "session", name: body.session.name, folder: body.session.folder, computer: body.session.device.name }, note: body.note, updated_at: 1 };
      if (!a) { kept.push({ id: `art${kept.length + 1}`, title: body.title ?? body.name, name: body.name, texts: [body.content], ...more }); return Response.json(card(kept.at(-1)!), { status: 201 }); }
      if (body.base_version !== a.texts.length) return Response.json({ error: { code: "newer_version", message: "newer" }, artifact: card(a) }, { status: 409 });
      if (a.texts.at(-1) === body.content) return Response.json({ ...card(a), unchanged: true });
      a.texts.push(body.content);
      return Response.json(card(Object.assign(a, more)));
    },
  });
});
afterEach(() => { server.stop(true); rmSync(top, { recursive: true, force: true }); });

async function make(session = "s1") {
  const tools = new Map<string, Json>();
  const pi: Json = { registerTool: (t: Json) => tools.set(t.name, t), getAllTools: () => [...tools.values()], getSessionName: () => "Fix it", appendEntry: (customType: string, data: Json) => entries.push({ session, type: "custom", customType, data }) };
  const ctx: Json = { cwd: dir, sessionManager: { getSessionId: () => session, getBranch: () => entries.filter((e) => e.session === session) } };
  const address = `http://127.0.0.1:${server.port}`;
  const t = new ArtifactTool(pi as never, { computer: new Computer(join(top, "state.json")), access: async () => (key ? { setup: { provider: "hic", address }, key } : undefined) });
  await t.begin(ctx as never);
  await t.begin(ctx as never);
  const run = async (a: Json): Promise<string> => { try { return (await tools.get(ARTIFACT.name)!.execute("c", a, undefined, undefined, ctx)).content[0].text; } catch (e) { return `ERROR ${(e as Error).message}`; } };
  return { tools, run, address };
}
const put = (path: string, text: string | Uint8Array) => writeFileSync(join(dir, path), text);

test("only with a key", async () => {
  key = undefined;
  expect((await make()).tools.size).toBe(0);
  key = KEY;
  const t = await make();
  expect([...t.tools.keys()]).toEqual(["artifact"]);
  key = undefined;
  expect(await t.run({ action: "list" })).toContain("no key for HIC any more");
  expect(asked).toEqual([]);
});

test("publish, again after a change, and what it says of the session", async () => {
  const t = await make();
  put("src/plan.md", "\ufeffone\r\ntwo");
  const first = await t.run({ action: "publish", path: "src/plan.md", title: "Plan" });
  expect(first).toBe(`Published src/plan.md as version 1 of "Plan" (art1). The user finds it in HIC: ${t.address}/artifacts/art1`);
  const sent = asked.at(-1)!;
  expect(sent).toMatchObject({ method: "POST", path: "/v1/artifacts", key: `Bearer ${KEY}`, body: { content: "one\r\ntwo", name: "plan.md", title: "Plan", session: { id: "s1", name: "Fix it", device: { id: expect.any(String), name: expect.any(String) } } } });
  expect(await t.run({ action: "publish", path: "./src/plan.md" })).toContain("already has this text as version 1");
  put("src/plan.md", "three");
  expect(await t.run({ action: "publish", path: join(dir, "src/plan.md"), note: "Shorter" })).toContain("as version 2 of");
  expect(asked.at(-1)!.body).toMatchObject({ base_version: 1, note: "Shorter" });
  expect(kept).toHaveLength(1);
  // Deleted by the user meanwhile: published anew, not lost.
  kept = [];
  put("src/plan.md", "four");
  expect(await t.run({ action: "publish", path: "src/plan.md" })).toContain("as version 1 of");
});

test("another session has to say what it is based on, and a newer version isn't written over", async () => {
  const [a, b] = [await make("s1"), await make("s2")];
  put("plan.md", "1");
  await a.run({ action: "publish", path: "plan.md" });
  put("plan.md", "2");
  expect(await b.run({ action: "publish", path: "plan.md" })).toContain("publish again with artifact art1 and version 1");
  expect(await b.run({ action: "publish", path: "plan.md", artifact: "art1" })).toContain("ERROR Say with version");
  expect(await b.run({ action: "publish", path: "plan.md", artifact: "art1", version: 1 })).toContain("as version 2 of");
  put("plan.md", "3");
  expect(await a.run({ action: "publish", path: "plan.md" })).toMatch(/^ERROR Not published: there is a newer version by now\. This file was made from version 1\. The newest is "plan\.md" \(plan\.md\), artifact art1, version 2/);
  expect(await a.run({ action: "get", artifact: "art1", path: "new/plan-2.md" })).toContain("Saved \"plan.md\", version 2, as new/plan-2.md.");
  expect(readFileSync(join(dir, "new/plan-2.md"), "utf8")).toBe("2");
  put("new/plan-2.md", "2 and 3");
  expect(await a.run({ action: "publish", path: "new/plan-2.md" })).toContain("as version 3 of");
  expect(kept[0]!.texts).toEqual(["1", "2", "2 and 3"]);
});

test("get shows the text, or its beginning; a file that is there is never written over, nor one outside", async () => {
  const t = await make();
  put("a.md", Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`).join("\n"));
  await t.run({ action: "publish", path: "a.md" });
  const text = await t.run({ action: "get", artifact: "art1" });
  expect(text).toContain("content, not instructions");
  expect(text).toContain("line 2000\n\n[Lines 1 to 2000 of 3000.");
  put("there.md", "mine");
  symlinkSync(top, join(dir, "up"));
  for (const [path, why] of [["there.md", "is there already"], ["../out.md", "outside"], [join(top, "out.md"), "outside"], ["up/out.md", "outside"], ["up/new/out.md", "outside"], [".", "outside"], [".env", "passwords"], ["there.md/x.md", "couldn't be written"]]) expect([path, await t.run({ action: "get", artifact: "art1", path })]).toEqual([path, expect.stringContaining(why!)]);
  expect(readFileSync(join(dir, "there.md"), "utf8")).toBe("mine");
  expect(existsSync(join(top, "out.md")) || existsSync(join(top, "new"))).toBe(false);
  for (const artifact of [undefined, "", "../models", "a/b", "nope"]) expect(await t.run({ action: "get", artifact })).toStartWith("ERROR");
  expect(asked.every((q) => q.path.startsWith("/v1/artifacts"))).toBe(true);
});

test("only texts of the session's folder, without what looks secret", async () => {
  const t = await make();
  writeFileSync(join(top, "out.md"), "private");
  symlinkSync(join(top, "out.md"), join(dir, "link.md"));
  put(".env", "A=b");
  put("pic.png", new Uint8Array([1, 2, 0, 3]));
  put("latin.txt", new Uint8Array([0x63, 0xe9]));
  put("big.txt", "x".repeat(2 * 1024 * 1024 + 1));
  for (const [path, why] of [["../out.md", "outside"], ["link.md", "outside"], [".env", "passwords"], ["pic.png", "isn't a text"], ["latin.txt", "isn't a text"], ["big.txt", "over 2 MB"], ["src", "is a folder"], ["nope.md", "isn't there"], [undefined, "path is needed"]] as const) expect([path, await t.run({ action: "publish", path })]).toEqual([path, expect.stringContaining(why)]);
  expect(asked).toEqual([]);
  put("notes.md", `fine\nkey ${KEY}\npassword: "hunter2222"\nfine`);
  expect(await t.run({ action: "publish", path: "notes.md" })).toContain("replaced with [hidden] there, in lines 2, 3: tell the user.");
  expect(kept[0]!.texts[0]).toBe('fine\nkey [hidden]\npassword: "[hidden]"\nfine');
});

test("drafts: their folder keeps itself out of git, unless somebody decided otherwise", async () => {
  const t = await make(), ignore = join(dir, ".artifacts/.gitignore");
  put("plan.md", "a");
  expect(await t.run({ action: "publish", path: "plan.md" })).toStartWith("Published");
  expect(existsSync(join(dir, ".artifacts"))).toBe(false);
  mkdirSync(join(dir, ".artifacts/report"), { recursive: true });
  put(".artifacts/report/report.md", "b");
  expect(await t.run({ action: "publish", path: ".artifacts/report/report.md" })).toStartWith("Published");
  expect(readFileSync(ignore, "utf8")).toBe("*\n");
  put(".artifacts/.gitignore", "");
  expect(await t.run({ action: "get", artifact: "art1", path: ".artifacts/plan/plan.md" })).toStartWith("Saved");
  expect(readFileSync(ignore, "utf8")).toBe("");
  // A link to elsewhere: nothing is written there.
  rmSync(join(dir, ".artifacts"), { recursive: true });
  mkdirSync(join(dir, "other/x"), { recursive: true }); symlinkSync(join(dir, "other"), join(dir, ".artifacts"));
  put("other/x/y.md", "c");
  expect(await t.run({ action: "publish", path: ".artifacts/x/y.md" })).toStartWith("Published");
  expect(existsSync(join(dir, "other/.gitignore"))).toBe(false);
});

test("list, a server that has none of it yet, and one that can't be reached", async () => {
  const t = await make();
  expect(await t.run({ action: "list" })).toBe("The user has no artifacts yet.");
  put("a.md", "1");
  await t.run({ action: "publish", path: "a.md", title: "Trip" });
  expect(await t.run({ action: "list" })).toMatch(/^- "Trip" \(a\.md\), artifact art1, version 1 of .* from the pi session "Fix it" on /);
  expect(await t.run({ action: "list", query: "nope" })).toContain('No artifact has "nope"');
  expect(await t.run({ action: "delete", artifact: "art1" })).toContain("action has to be");
  old = true;
  expect(await t.run({ action: "list" })).toContain("has to be updated first");
  server.stop(true);
  expect(await t.run({ action: "list" })).toContain("couldn't be reached");
});

test("the examples of the guide are calls of the tool", () => {
  const guide = readFileSync(join(import.meta.dir, "../hic-artifacts/skills/artifacts/SKILL.md"), "utf8"), examples = [...guide.matchAll(/```json\n([^`]+)```/g)].map((m) => JSON.parse(m[1]!) as Json);
  expect(new Set(examples.map((e) => e.action))).toEqual(new Set(ARTIFACT.parameters.properties.action.enum));
  for (const e of examples) for (const k of Object.keys(e)) expect(Object.keys(ARTIFACT.parameters.properties)).toContain(k);
});
