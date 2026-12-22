// What a reply says when the node can't be reached.

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { NODE_OFFLINE } from "../src/nodes/pool.ts";
import { fetchAs } from "./helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "web-offline-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("off from the start, off since a moment ago, and an error of the node itself", async () => {
  const models = { data: [{ id: "m", status: "ready", max_context: 1000, thinking: { levels: ["low"] } }] };
  const fake = () => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => (r.method === "GET" ? Response.json(models) : Response.json({ error: { message: "out of memory" } }, { status: 500 })) });
  const node = fake();
  const app = createApp(parseConfig({ node: { url: `http://127.0.0.1:${node.port}`, key_file: "k" }, data_dir: dir, ui_dir: dir, web_tools: "off" }, () => "test-key-0123456789"), { flushMs: 5, keepMs: 5 });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
  const as = fetchAs(app);
  const api = async (path: string, body?: unknown) => (await as(`http://127.0.0.1:${server.port}${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<any>;
  const error = async () => {
    const { chat } = await api("/api/chats", {});
    await api(`/api/chats/${chat.id}/messages`, { text: "hello" });
    for (;;) {
      const v = await api(`/api/chats/${chat.id}`);
      if (!v.run) return [v.messages[1].status, v.messages[1].error];
      await Bun.sleep(10);
    }
  };
  await app.node.refresh();
  const [status, text] = await error();
  expect(status).toBe("error");
  expect(text).toContain("out of memory");
  node.stop(true);
  expect(await error()).toEqual(["error", NODE_OFFLINE]); // the model list is still remembered
  const again = createApp(parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: join(dir, "b"), web_tools: "off" }, () => "test-key-0123456789"));
  await expect(again.node.refresh()).rejects.toThrow(NODE_OFFLINE);
  await again.shutdown();
  server.stop(true);
  await app.shutdown();
}, 30_000);
