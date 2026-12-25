// The time the model is told in front of a message (accounts/clock.ts).

import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLOCK_EVERY_MS, clockFor, clockNote, readZone } from "../src/accounts/clock.ts";
import { type App, createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import type { NodeClient } from "../src/llm.ts";
import { type HistoryItem, toPiMessages } from "../src/llm.ts";
import { fetchAs } from "./helpers.ts";

const NOW = Date.UTC(2026, 11, 26, 1, 5); // the evening before in Toronto
const TORONTO = "<system-note>\nThe user's local time: Friday, December 25, 2026 at 8:05 PM GMT-05:00, time zone America/Toronto.\n</system-note>\n\n";

describe("the note", () => {
  test("has the day, the time and the zone where the person is", () => {
    expect(clockNote(clockFor([], "America/Toronto", "Asia/Tokyo", NOW))).toBe(TORONTO);
    expect(clockNote(clockFor([], null, "Asia/Tokyo", NOW))).toContain("Saturday, December 26, 2026 at 10:05 AM GMT+09:00, time zone Asia/Tokyo.");
    for (const device of [undefined, "", "Nowhere/Land", 5, "x".repeat(100)]) expect(clockNote(clockFor([], null, device, NOW))).toContain("time zone UTC.");
    expect(clockNote(null)).toBe("");
  });

  test("comes again after five minutes, or with another zone", () => {
    const path = [{ clock: null }, { clock: clockFor([], null, "Asia/Tokyo", NOW) }, { clock: null }, { clock: null }];
    const after = (ms: number, own: string | null = null) => clockFor(path, own, "Asia/Tokyo", NOW + ms) !== null;
    expect([after(1000), after(CLOCK_EVERY_MS - 1), after(CLOCK_EVERY_MS), after(1000, "America/Toronto"), after(1000, "Asia/Tokyo"), after(-1000)]).toEqual([false, false, true, true, false, true]);
  });

  test("a zone that doesn't exist can't be set", () => {
    expect([readZone(" America/Toronto "), readZone(""), readZone(null)]).toEqual(["America/Toronto", null, null]);
    for (const v of ["Nowhere/Land", 5, {}, "x".repeat(100)]) expect(() => readZone(v)).toThrow("time zone");
  });

  test("stands in front of the message, also with a picture", () => {
    const of = (o: Partial<HistoryItem>) => (toPiMessages([{ role: "user", text: "hi", before: TORONTO, timestamp: 1, ...o }], { id: "m" } as never)[0] as { content: unknown }).content;
    expect(of({})).toBe(`${TORONTO}hi`);
    expect(of({ images: [{ data: "x", mimeType: "image/png" }] })).toMatchObject([{ text: `${TORONTO}hi` }, { type: "image" }]);
    expect(of({ before: "" })).toBe("hi");
  });
});

describe("in a chat", () => {
  let app: App;
  let server: ReturnType<typeof Bun.serve>;
  let dir = "";
  afterEach(async () => {
    setSystemTime();
    server.stop(true);
    await app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  test("only the model sees it, and what it saw stays the same", async () => {
    dir = mkdtempSync(join(tmpdir(), "web-clock-"));
    const asked: HistoryItem[][] = [];
    const node = {
      status: () => ({ model: "m", maxContext: 1000, images: false, tools: false, effort: { levels: [], default: "none" }, reachable: true, none: false }),
      pickEffort: () => "none",
      refresh: async () => {},
      title: async () => null,
      generate: async (o: { history: HistoryItem[]; sink: { turnStart(): void; text(t: string): void; turnEnd(c: []): void } }) => {
        asked.push(structuredClone(o.history));
        o.sink.turnStart();
        o.sink.text("ok");
        o.sink.turnEnd([]);
        return { status: "done" };
      },
    } as unknown as NodeClient;
    app = createApp(parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: join(dir, "data"), ui_dir: dir, web_tools: "off" }, () => "test-key-0123456789"), { node, flushMs: 5, keepMs: 5 });
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, srv) => app.fetch(req, srv) });
    const call = fetchAs(app, "Ada");
    const api = async (method: string, path: string, body?: object) => {
      const r = await call(`http://127.0.0.1:${server.port}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as any };
    };
    const id = (await api("POST", "/api/chats", {})).body.chat.id as string;
    let last: string | null = null;
    const done = async (r: { status: number; body: any }) => {
      expect(r.status).toBe(202);
      last = r.body.messageId;
      for (let i = 0; i < 200 && (await api("GET", `/api/chats/${id}`)).body.messages.at(-1).status === "streaming"; i++) await Bun.sleep(5);
      return asked.at(-1)!.map((m) => m.before ?? null);
    };
    const send = async (text: string) => done(await api("POST", `/api/chats/${id}/messages`, { text, parentId: last, attachments: [], timeZone: "America/Toronto" }));

    setSystemTime(NOW);
    expect(await send("one")).toEqual([TORONTO]);
    setSystemTime(NOW + 60_000);
    expect(await send("two")).toEqual([TORONTO, null, ""]);
    setSystemTime(NOW + 6 * 60_000);
    const later = TORONTO.replace("8:05", "8:11");
    expect(await send("three")).toEqual([TORONTO, null, "", null, later]);

    // Another answer to the same message, later: it's told that time, and the first one's stays what it was.
    const first = last!;
    setSystemTime(NOW + 20 * 60_000);
    expect(await done(await api("POST", `/api/chats/${id}/retry`, { messageId: first, timeZone: "America/Toronto" }))).toEqual([TORONTO, null, "", null, TORONTO.replace("8:05", "8:25")]);
    expect((await api("POST", `/api/chats/${id}/switch`, { messageId: first })).status).toBe(200);
    last = first;

    // Their own zone goes before the device's, and a new one is told at once.
    expect((await api("PATCH", "/api/account", { timeZone: "Nowhere/Land" })).status).toBe(400);
    expect((await api("PATCH", "/api/account", { timeZone: "Asia/Tokyo" })).body.user).toMatchObject({ name: "Ada", timeZone: "Asia/Tokyo", evenApi: true });
    setSystemTime(NOW + 7 * 60_000);
    const notes = await send("four");
    expect(notes.slice(0, 5)).toEqual([TORONTO, null, "", null, later]);
    expect(notes.at(-1)).toContain("10:12 AM GMT+09:00, time zone Asia/Tokyo");
    expect((await api("PATCH", "/api/account", { timeZone: null })).body.user.timeZone).toBe(null);

    const seen = JSON.stringify((await api("GET", `/api/chats/${id}`)).body);
    expect(seen).not.toMatch(/system-note|clock|local time/);
    // A copy of the chat is the same to the model.
    const copy = (await api("POST", `/api/chats/${id}/branch`, { messageId: last })).body.chat.id;
    const clocks = (c: string) => app.store.messagesOf(c).filter((m) => m.role === "assistant").map((m) => m.clock);
    expect(clocks(copy).filter(Boolean)).toHaveLength(3);
  });
});
