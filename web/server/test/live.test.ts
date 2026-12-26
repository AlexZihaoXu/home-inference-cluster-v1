// What a node says from moment to moment (nodes/live.ts), to the electricity meter and to those who watch it.

import { afterEach, describe, expect, test } from "bun:test";
import { Energy } from "../src/electricity/energy.ts";
import { Meter } from "../src/electricity/meter.ts";
import { Turns } from "../src/node-queue.ts";
import { ComputeNode } from "../src/nodes/node.ts";
import type { StoredNode } from "../src/nodes/store.ts";
import { type Load, Loads } from "../src/remote/load.ts";
import { Store } from "../src/db.ts";

const until = async (what: () => unknown, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(2)) if (what()) return;
  throw new Error("timed out");
};
const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});

/** A node that says what the test wants. */
class Played {
  live: boolean | undefined = true;
  streams = 0;
  asked = 0;
  gpus: object[] = [{ power_w: 100, temp_edge_c: 40 }, { power_w: 8, integrated: true, temp_edge_c: 45 }];
  private open: ReadableStreamDefaultController<Uint8Array> | null = null;
  readonly server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    fetch: (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/v1/models") return Response.json({ data: [{ id: "m", max_context: 1000, status: "ready" }] });
      if (path === "/v1/node/load") return Response.json({ state: "ready", slots: 4, slots_busy: 0, queued: 0 });
      if (path === "/v1/node/info") return Response.json({ object: "node.info", name: "n", capabilities: { chat: true, ...(this.live === undefined ? {} : { live: this.live }) } });
      if (path === "/v1/node/stats") return this.asked++, Response.json({ gpus: this.gpus, engine: { slots_busy: 1 } });
      if (path !== "/v1/node/live" || !this.live) return Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
      this.streams++;
      return new Response(new ReadableStream<Uint8Array>({ start: (c) => { this.open = c; c.enqueue(new TextEncoder().encode(": hello\n\n")); }, cancel: () => void (this.open = null) }), { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  constructor() {
    ends.push(() => this.server.stop(true));
  }
  get followed() { return this.open !== null; }
  raw(text: string) { this.open!.enqueue(new TextEncoder().encode(text)); }
  say(o: object) { this.raw(`event: live\ndata: ${JSON.stringify({ gpu_w: null, soc_w: null, temp_edge_c: null, temp_hotspot_c: null, temp_mem_c: null, slots_busy: 0, ...o })}\n\n`); }
  drop() { this.open!.close(); this.open = null; }

  /** The node as the web server has it, with a meter that asks every 20 ms when it has to. */
  met(times: object = {}) {
    const store = new Store(":memory:");
    const row = { id: "n1", name: "", address: `http://127.0.0.1:${this.server.port}`, keys: { inference: "k" }, lost: [], paused: false, removing: false, web: false } as unknown as StoredNode;
    const node = new ComputeNode(row, { slice: 100, changed: () => {}, times: { checkMs: 50, liveAgainMs: 20, ...times } });
    let samples = 0;
    const meter = new Meter({ nodes: () => [node], energy: new Energy(store.db), machine: () => ({ idleW: 30, workingW: 80, efficiency: 100 }), everyMs: 20, quietMs: 20, sampled: () => void samples++ });
    ends.push(() => store.close(), () => node.close(), () => meter.stop());
    void node.look();
    return { node, meter, samples: () => samples };
  }
}

describe("a node that says by itself what it draws", () => {
  test("isn't asked: the power and heat are those of its stream, all chips together", async () => {
    const n = new Played();
    const { node, meter, samples } = n.met();
    await until(() => n.followed);
    n.say({ gpu_w: 200, soc_w: 40, temp_edge_c: 41, temp_hotspot_c: 66.5, temp_mem_c: 60, slots_busy: 1 });
    await until(() => node.tellsPower);
    expect([meter.wattsOf("n1"), meter.tempOf("n1")]).toEqual([320, 66.5]);
    await Bun.sleep(30); // one that was on its way
    const [asked, had] = [n.asked, samples()];
    await Bun.sleep(150);
    expect([n.asked, samples(), n.streams]).toEqual([asked, had, 1]);
    // In pieces, two at once, with things in between that nobody knows.
    n.raw('event: live\ndata: {"gpu_w":1');
    await Bun.sleep(5);
    n.raw('2,"soc_w":null,"slots_busy":0}\n\n: keep-alive\n\nevent: other\ndata: {}\n\nevent: live\ndata: {"gpu_w":14,"slots_busy":0}\n\n');
    await until(() => meter.wattsOf("n1") === 44);
    expect([samples() - had, meter.tempOf("n1")]).toEqual([2, null]);
  });

  test("is asked again while the stream is gone, silent or says nothing of it", async () => {
    const n = new Played();
    const { node, meter } = n.met({ liveSilentMs: 200 });
    await until(() => n.followed);
    n.say({}); // no sensor it knows
    const asked = n.asked;
    await until(() => n.asked > asked + 2);
    expect([node.tellsPower, meter.wattsOf("n1")]).toEqual([false, 188]);
    n.say({ gpu_w: 50 });
    await until(() => node.tellsPower);
    n.drop();
    await until(() => !node.tellsPower);
    await until(() => n.streams === 2 && n.followed); // soon again
    n.say({ gpu_w: 51 });
    await until(() => node.tellsPower);
    await until(() => !node.tellsPower); // not a word any more
    await until(() => n.streams === 3 && n.followed);
    n.say({ gpu_w: 52 });
    await until(() => node.tellsPower);
    await node.close();
    await until(() => !n.followed);
    await Bun.sleep(60);
    expect([node.tellsPower, n.streams]).toEqual([false, 3]);
  });

  test("an older node has no such stream", async () => {
    const n = new Played();
    n.live = undefined;
    const { node, meter } = n.met();
    await until(() => meter.wattsOf("n1") !== null);
    expect([meter.wattsOf("n1"), meter.tempOf("n1"), node.tellsPower, n.streams]).toEqual([188, 45, false, 0]);
    // It was updated.
    n.live = true;
    await until(() => n.followed);
  });

  test("one that moves to another address is followed there", async () => {
    const [a, b] = [new Played(), new Played()];
    const { node } = a.met();
    await until(() => a.followed);
    node.update({ ...node.row, address: `http://127.0.0.1:${b.server.port}` });
    void node.look();
    await until(() => b.followed && !a.followed);
  });
});

describe("those who watch", () => {
  const load = (watts: number): Load => ({ state: "ready", slots: 4, requests: 0, waiting: 0, speed: 62, watts, temp: 50 });

  test("hear of a change at once, ten times a second at most, and nothing when nothing is different", async () => {
    let [watts, looks] = [10, 0];
    const all = new Loads(() => (looks++, () => load(watts)), () => performance.now(), { loadMs: 60_000, loadQuietMs: 60_000, loadLeastMs: 50 });
    all.poke();
    expect(looks).toBe(0); // nobody is there
    const heard: Array<[number, number]> = [];
    const leave = all.follow("ada", (l) => void heard.push([performance.now(), l.watts!]));
    ends.push(() => all.stop());
    await Bun.sleep(5);
    const at = performance.now();
    watts = 20;
    all.poke();
    await until(() => heard.length === 2);
    expect(heard[1]![0] - at).toBeLessThan(40);
    for (const end = performance.now() + 500; performance.now() < end; await Bun.sleep(3)) watts++, all.poke();
    await Bun.sleep(80);
    expect(heard.at(-1)![1]).toBe(watts);
    expect(heard.length).toBeLessThanOrEqual(13);
    expect(heard.length).toBeGreaterThan(5);
    const [n, l] = [heard.length, looks];
    all.poke();
    await until(() => looks > l);
    expect(heard).toHaveLength(n);
    all.poke();
    leave();
    const after = looks;
    await Bun.sleep(80);
    expect(looks).toBe(after);
  });

  test("a request that begins, waits, leaves or ends is a change", async () => {
    const turns = new Turns(1);
    let n = 0;
    const changes = (what: () => unknown) => { n = 0; what(); return n > 0; };
    turns.onChange = () => void n++;
    const gone = new AbortController();
    const take = (chat: string, signal = new AbortController().signal) => void turns.take({ chat, short: false, goesOn: false }, signal, () => {}).catch(() => {});
    expect([changes(() => take("a")), changes(() => take("b", gone.signal)), changes(() => gone.abort()), changes(() => turns.give("a"))]).toEqual([true, true, true, true]);
  });
});
