// The tools for notifications, with a small server that answers as HIC does.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Computer } from "../hic-core/src/computer.ts";
import { NOTIFY, NotifyTools, SETTINGS } from "../hic-notify/src/notify.ts";

type Json = Record<string, any>;
const KEY = "the-very-secret-key";
const ON = { devices: 2, kinds: { pi_question: true, chat_done: true, pi_error: false, pi_message: true }, names: false, can_send: true, why: null };
let top = "", server: ReturnType<typeof Bun.serve>, asked: Json[] = [], answer: Json = {}, status = 200, key: string | undefined = KEY;
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "hic-notify-"));
  [asked, answer, status, key] = [[], {}, 200, KEY];
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(q) {
      asked.push({ method: q.method, path: new URL(q.url).pathname, key: q.headers.get("authorization"), body: q.method === "POST" ? await q.json() : null });
      return Response.json(answer, { status });
    },
  });
});
afterEach(() => { server.stop(true); rmSync(top, { recursive: true, force: true }); });

async function make(others: string[] = []) {
  const tools = new Map<string, Json>(others.map((name) => [name, { name }]));
  const pi: Json = { registerTool: (t: Json) => tools.set(t.name, t), getAllTools: () => [...tools.values()] };
  const ctx: Json = { sessionManager: { getSessionId: () => "s1" } }, computer = new Computer(join(top, "state.json"));
  const t = new NotifyTools(pi as never, { computer, access: async () => (key ? { setup: { provider: "hic", address: `http://127.0.0.1:${server.port}` }, key } : undefined) });
  await t.begin(ctx as never);
  await t.begin(ctx as never);
  const run = async (name: string, a: Json = {}): Promise<string> => { try { return (await tools.get(name)!.execute("c", a, undefined, undefined, ctx)).content[0].text; } catch (e) { return `ERROR ${(e as Error).message}`; } };
  return { tools, run, computer };
}

test("only with a key, and another package's tool stays", async () => {
  key = undefined;
  expect((await make()).tools.size).toBe(0);
  key = KEY;
  const t = await make();
  expect([...t.tools.keys()]).toEqual(["notify", "notification_settings"]);
  key = undefined;
  expect(await t.run("notify", { message: "Hello" })).toContain("no key for HIC any more");
  expect(asked).toEqual([]);
  key = KEY;
  const other = await make(["notify"]);
  expect(other.tools.get("notify")).toEqual({ name: "notify" });
  expect(other.tools.has("notification_settings")).toBe(true);
});

test("a message, on one line, without secrets, and with the session it's from", async () => {
  const t = await make();
  answer = { sent: true, devices: 2 };
  expect(await t.run("notify", { message: `  The tests fail:\n2 in login, key ${KEY} ` })).toBe("Sent to 2 devices.");
  expect(asked).toEqual([{ method: "POST", path: "/v1/notifications", key: `Bearer ${KEY}`, body: { message: expect.stringMatching(/^The tests fail: 2 in login, key /), session: { id: "s1", device: t.computer.device() } } }]);
  expect(asked[0]!.body.message).not.toContain(KEY);
  answer = { sent: true, devices: 1 };
  expect(await t.run("notify", { message: "Done", anyway: true })).toBe("Sent to 1 device.");
});

test("too long or empty isn't sent, and says so", async () => {
  const t = await make();
  expect(await t.run("notify", { message: "x".repeat(201) })).toBe("ERROR Not sent: the message has 201 characters. Say it in at most 200.");
  expect(await t.run("notify", { message: " \n" })).toContain("ERROR message is needed");
  expect(await t.run("notify")).toContain("ERROR message is needed");
  expect(asked).toEqual([]);
  answer = { sent: true, devices: 1 };
  expect(await t.run("notify", { message: "x".repeat(200) })).toContain("Sent");
});

test("not sent isn't an error: the reason in words", async () => {
  const t = await make();
  for (const [why, words] of [["off", "turned off messages from pi"], ["no_device", "no device of the user"], ["open", "anyway: true"], ["failed", "none of the user's devices"], ["new_reason", "HIC didn't say why"]] as const) {
    answer = { sent: false, why };
    const said = await t.run("notify", { message: "Done" });
    expect(said).toStartWith("Not sent: ");
    expect(said).toContain(words);
  }
});

test("what HIC refuses, and one that is older or gone", async () => {
  const t = await make();
  [answer, status] = [{ error: { code: "too_many_notifications", message: "At most 10 notifications in 10 minutes." } }, 429];
  expect(await t.run("notify", { message: "Done" })).toBe("ERROR At most 10 notifications in 10 minutes.");
  [answer, status] = [{ error: { code: "unknown_url", message: "nothing here" } }, 404];
  expect(await t.run("notify", { message: "Done" })).toContain("has no notifications yet");
  expect(await t.run("notification_settings")).toContain("has no notifications yet");
  server.stop(true);
  expect(await t.run("notify", { message: "Done" })).toContain("couldn't be reached");
});

test("the settings are asked for each time, and only read", async () => {
  const t = await make();
  answer = ON;
  const said = await t.run("notification_settings");
  expect(said).toContain("the user can change it at any time");
  expect(said).toContain("Devices that get notifications: 2");
  expect(said).toMatch(/asks a question.*: on\n.*web chat is ready: on\n.*with an error.*: off\n.*with notify: on\n/);
  expect(said).toContain("Session names in notifications: not shown");
  expect(said).toEndWith("A message with notify would be sent.");
  answer = { ...ON, kinds: { ...ON.kinds, pi_message: false }, can_send: false, why: "off" };
  const now = await t.run("notification_settings");
  expect(now).toContain("with notify: off");
  expect(now).toContain("wouldn't be sent: the user has turned off");
  expect(asked.map((a) => a.method)).toEqual(["GET", "GET"]);
});

test("pi's system prompt says when to use it, and that settings change", () => {
  for (const rule of NOTIFY.promptGuidelines) expect(rule).toContain("notify");
  expect(NOTIFY.promptGuidelines[0]).toContain("When you want the user's attention");
  expect(SETTINGS.description).toContain("change this whenever they like");
  expect(SETTINGS.promptGuidelines[0]).toContain("call it again each time");
});

test("a notification of pi's own, without a model that asked for it", async () => {
  const pi: Json = { registerTool: () => {}, getAllTools: () => [] }, ctx: Json = { sessionManager: { getSessionId: () => "s1" } }, computer = new Computer(join(top, "state.json"));
  const t = new NotifyTools(pi as never, { computer, access: async () => (key ? { setup: { provider: "hic", address: `http://127.0.0.1:${server.port}` }, key } : undefined) });
  await t.tell(ctx as never, "HIC is back");
  expect(asked).toEqual([{ method: "POST", path: "/v1/notifications", key: `Bearer ${KEY}`, body: { message: "HIC is back", session: { id: "s1", device: computer.device() } } }]);
  key = undefined;
  await expect(t.tell(ctx as never, "x")).rejects.toThrow();
});
