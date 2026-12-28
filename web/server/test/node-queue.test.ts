// The queue at the node: whose turn it is, and slices joined into one ordinary stream.

import { describe, expect, test } from "bun:test";
import { CUT_OFF, NodeQueue, Turns, type Caller } from "../src/node-queue.ts";
import type { Count, Course } from "../src/usage/ledger.ts";

const never = new AbortController().signal;
const tick = () => Bun.sleep(1);

describe("turns", () => {
  /** Takes a turn and notes when it comes. */
  const setup = (slots: number) => {
    const turns = new Turns(slots);
    const order: string[] = [];
    const take = (name: string, t: { short?: boolean; goesOn?: boolean; signal?: AbortSignal } = {}) =>
      turns.take({ chat: name[0]!, short: !!t.short, goesOn: !!t.goesOn }, t.signal ?? never, () => {}).then(() => void order.push(name));
    return { turns, order, take };
  };

  test("how many requests one person has, whatever they do", async () => {
    const turns = new Turns(2);
    const take = (chat: string, person?: string) => void turns.take({ chat, person, short: false, goesOn: false }, never, () => {});
    take("a", "ada");
    take("b", "bob");
    take("c", "ada");
    take("d");
    turns.stepAside("a");
    expect([turns.of("ada"), turns.of("bob"), turns.of("d")]).toEqual([2, 1, 0]);
    turns.stepBack("a");
    turns.give("a");
    expect([turns.of("ada"), turns.of("bob")]).toEqual([1, 1]);
  });

  test("one that waits in the node takes turns too, though it has a slot by our count", async () => {
    let t = 0;
    const turns = new Turns(4, undefined, () => t);
    for (const chat of ["a", "b", "c"]) await turns.take({ chat, short: false, goesOn: false }, never, () => {});
    turns.stuck("b", true);
    turns.stuck("b", true);
    expect(turns.slicing).toBe(0); // not from one moment to the next
    t += 1500;
    expect([turns.slicing, turns.count.writing]).toEqual([1, 3]);
    turns.stuck("b", false);
    turns.stuck("c", true); // another one now: it stays one
    t += 2000;
    expect(turns.slicing).toBe(1);
    turns.give("c"); // stopped while it waited
    t += 5000;
    expect(turns.slicing).toBe(0);
    turns.stuck("gone", true);
    t += 5000;
    expect(turns.slicing).toBe(0);
  });

  describe("slots that share their room", () => {
    const setup = (room: number) => {
      const turns = new Turns(4);
      turns.setRoom(room);
      const order: string[] = [];
      const take = (chat: string, size: number, signal = never) => turns.take({ chat, size, short: false, goesOn: false }, signal, () => {}).then(() => void order.push(chat), () => {});
      const now = async () => (await tick(), turns.holders.length);
      return { turns, order, take, now };
    };

    test("two long ones take turns, though slots are free", async () => {
      const { turns, order, take, now } = setup(500);
      void take("a", 400);
      void take("b", 400);
      expect([await now(), turns.someoneWaits, turns.tight, turns.share]).toEqual([1, true, true, 0.625]);
      turns.give("a");
      void take("a", 410);
      expect([await now(), order.join("")]).toEqual([1, "ab"]);
      turns.give("b");
      void take("b", 410);
      expect([await now(), order.join("")]).toEqual([1, "aba"]);
      turns.give("a");
      expect([await now(), order.join(""), turns.tight, turns.share]).toEqual([1, "abab", false, 1]);
    });
    test("one alone may have more than the room, but only alone", async () => {
      const { turns, order, take, now } = setup(300);
      void take("small", 10);
      void take("huge", 400);
      void take("late", 10);
      expect([await now(), order.join()]).toEqual([1, "small"]);
      turns.give("small");
      expect([await now(), order.join()]).toEqual([1, "small,huge"]);
      turns.give("huge");
      expect([await now(), order.join()]).toEqual([1, "small,huge,late"]);
    });
    test("small ones pass the first in line, unless it has to wait longer for that", async () => {
      const { turns, order, take, now } = setup(500);
      void take("a", 300);
      void take("b", 440);
      void take("c", 50); // beside a, and beside b as well
      expect([await now(), order.join("")]).toEqual([2, "ac"]);
      void take("d", 50); // beside a, but not beside b and c
      expect([await now(), order.join("")]).toEqual([2, "ac"]);
      turns.give("c");
      void take("c", 50); // d is before it now
      expect([await now(), order.join("")]).toEqual([2, "acd"]);
      turns.give("a");
      expect([await now(), order.join("")]).toEqual([2, "acdb"]);
      turns.give("b");
      expect([await now(), order.join("")]).toEqual([2, "acdbc"]);
    });
    test("when the first in line leaves, those behind it can begin", async () => {
      const { turns, order, take, now } = setup(500);
      const gone = new AbortController();
      void take("a", 200);
      void take("b", 450, gone.signal);
      void take("c", 200);
      expect([await now(), order.join("")]).toEqual([1, "a"]);
      gone.abort();
      expect([await now(), order.join("")]).toEqual([2, "ac"]);
      expect(turns.someoneWaits).toBe(false);
    });
    test("they outgrow the room, or it gets smaller or larger", async () => {
      const { turns, order, take, now } = setup(500);
      void take("a", 200);
      expect(turns.resize("a", 600)).toBe(true); // alone
      turns.resize("a", 200);
      void take("b", 200);
      expect(await now()).toBe(2);
      expect([turns.resize("a", 290), turns.resize("a", 310)]).toEqual([true, false]);
      void take("c", 100);
      expect(await now()).toBe(2);
      turns.setRoom(Infinity);
      expect([await now(), order.join("")]).toEqual([3, "abc"]);
    });
  });

  test("how many take turns: those without a slot, once that has lasted, also while slots that are too small are free", () => {
    let t = 0;
    const turns = new Turns(4, undefined, () => t);
    const take = (chat: string) => void turns.take({ chat, short: false, goesOn: false }, never, () => {});
    const after = (ms: number) => ((t += ms), turns.slicing);
    ["a", "b", "c"].forEach(take);
    expect(after(5000)).toBe(0);
    // b needs one of the large slots, which the others have: 3 of 4 slots, and yet one waits.
    turns.stepAside("b");
    expect([after(0), after(900), after(200)]).toEqual([0, 0, 1]);
    // It gets a's, which comes back for it a moment later, and so on.
    for (const [on, off] of [["b", "a"], ["a", "b"], ["b", "a"]] as const) {
      turns.stepBack(on);
      expect(after(300)).toBe(1);
      turns.stepAside(off);
      expect(after(700)).toBe(1);
    }
    // One goes on alone: it's said for a few seconds more.
    turns.stepBack("a");
    expect([after(2900), after(200)]).toEqual([1, 0]);
    // More than slots. Each only waits a moment, but someone always does.
    ["d", "e", "f"].forEach(take);
    for (let i = 0; i < 6; i++) {
      after(400);
      turns.give("abcdef"[i]!);
      take("abcdef"[i]!);
    }
    expect([turns.count, turns.slicing]).toEqual([{ writing: 4, waiting: 2 }, 2]);
    turns.give("a");
    turns.give("b");
    expect([after(100), after(3000)]).toEqual([2, 0]);
    // A short wait isn't one.
    ["g", "h", "i"].forEach(take);
    after(600);
    ["g", "h", "i"].forEach((x) => turns.count.waiting > 0 && turns.give("cdef"[["g", "h", "i"].indexOf(x)]!));
    expect(after(500)).toBe(0);
  });

  test("no more at once than slots, then in the order they came", async () => {
    const { turns, order, take } = setup(2);
    for (const n of ["a", "b", "c", "d"]) void take(n);
    await tick();
    expect(order).toEqual(["a", "b"]);
    expect(turns.someoneWaits).toBe(true);
    turns.give("b");
    await tick();
    expect(order).toEqual(["a", "b", "c"]);
    turns.give("a");
    turns.give("c");
    await tick();
    expect(order).toEqual(["a", "b", "c", "d"]);
    expect(turns.someoneWaits).toBe(false);
  });

  test("short work first, then replies back from a tool, then the rest", async () => {
    const { turns, order, take } = setup(1);
    void take("a");
    void take("b");
    void take("c", { goesOn: true });
    void take("d", { short: true });
    for (const n of ["a", "d", "c"]) {
      turns.give(n);
      await tick();
    }
    expect(order).toEqual(["a", "d", "c", "b"]);
  });

  test("a chat with many requests gets no more turns than the others", async () => {
    const { turns, order, take } = setup(1);
    for (const n of ["a1", "a2", "a3", "a4", "b1", "c1", "b2"]) void take(n);
    for (let i = 0; i < 6; i++) {
      await tick();
      turns.give(order.at(-1)![0]!);
    }
    await tick();
    expect(order).toEqual(["a1", "b1", "c1", "a2", "b2", "a3", "a4"]);
    // with two slots, a chat that already writes goes behind one that doesn't
    const two = setup(2);
    for (const n of ["a1", "b1", "a2", "c1"]) void two.take(n);
    two.turns.give("b");
    await tick();
    expect(two.order).toEqual(["a1", "b1", "c1"]);
  });

  test("only so many people take turns; the others wait in line until one of them has no reply left", async () => {
    let people = 2;
    const turns = new Turns(1, () => people);
    const order: string[] = [];
    const ahead: Record<string, Array<number | null>> = {};
    const take = (name: string, t: { short?: boolean; seated?: boolean } = {}) =>
      turns.take({ chat: name, person: name[0]!, short: !!t.short, goesOn: false, seated: !!t.seated }, never, (n) => {
        const l = (ahead[name] ??= []);
        if (l.at(-1) !== n) l.push(n);
      }).then(() => void order.push(name));
    for (const n of ["a1", "b1", "c1", "d1", "c2"]) void take(n);
    await tick();
    expect(order).toEqual(["a1"]);
    turns.give("a1"); // a slice is over; b comes in, and with that two are in
    void take("a1", { seated: true });
    await tick();
    expect(order).toEqual(["a1", "b1"]);
    expect([ahead.c1!.at(-1), ahead.d1!.at(-1), ahead.c2!.at(-1)]).toEqual([0, 1, 0]); // people, not chats
    // They take turns; a second chat of someone inside is let in too, and so is a title of anyone.
    void take("b2");
    void take("d title", { short: true });
    for (const n of ["b1", "d title", "a1", "b2"]) {
      turns.give(n);
      await tick();
    }
    expect(order.slice(2)).toEqual(["d title", "a1", "b2"]);
    // The slot is free, but a's reply isn't over (a tool runs): nobody else is let in, and nobody has to make room for them.
    expect([turns.count, turns.someoneWaits]).toEqual([{ writing: 0, waiting: 3 }, false]);
    turns.leave("b");
    await tick();
    expect(order.at(-1)).toBe("b2"); // b's other reply is still there
    turns.leave("b");
    await tick();
    expect(order.at(-1)).toBe("c1");
    expect(ahead.d1).toEqual([null, 1, 0]); // until b came in there was still room
    turns.give("c1");
    await tick();
    expect(order.at(-1)).toBe("c2");
    people = 3;
    turns.changed();
    turns.give("c2");
    await tick();
    expect(order.at(-1)).toBe("d1");
  });

  test("who gives up waiting is gone from the queue; more slots let more in", async () => {
    const { turns, order, take } = setup(1);
    const stop = new AbortController();
    void take("a");
    const b = take("b", { signal: stop.signal }).catch((e: Error) => e.name);
    void take("c");
    stop.abort();
    expect(await b).toBe("AbortError");
    turns.setSlots(2);
    await tick();
    expect(order).toEqual(["a", "c"]);
  });
});

type J = Record<string, any>;

/** A node that writes `script` (one delta per token) and pauses like the real one. */
class FakeNode {
  paused = new Map<string, { at: number; script: J[] }>();
  requests: J[] = [];
  freed: string[] = [];
  most = 0;
  writing = 0;
  pauses = true;
  /** Answers before the next requests are looked at. */
  answers: Array<(body: J) => Response | null> = [];
  delay = 0;
  /** Others use it too: this many of the next requests have to wait there first. */
  full = 0;
  finish = "tool_calls";
  /** With slots of different sizes: who has the one large slot, and those who wait for it. Its models are "large". */
  large = false;
  queue: Array<() => void> = [];
  order: string[] = [];
  constructor(readonly script: J[]) {}

  static error(status: number, code: string) {
    return Response.json({ error: { code, message: `${code} happened` } }, { status });
  }
  static late(code: string) {
    return new Response(`data: ${JSON.stringify({ id: "n", created: 1, choices: [{ index: 0, delta: { role: "assistant", content: "" } }] })}\n\ndata: ${JSON.stringify({ error: { code, message: `${code} happened` } })}\n\n`);
  }

  fetch = async (url: string, init: RequestInit): Promise<Response> => {
    if (init.method === "DELETE") {
      const id = url.split("/").at(-1)!;
      this.freed.push(id);
      return new Response(null, { status: this.paused.delete(id) ? 204 : 404 });
    }
    const body = JSON.parse(init.body as string) as J;
    this.requests.push(body);
    const early = this.answers.shift()?.(body);
    if (early) return early;
    if (body.resume_id && !this.paused.has(body.resume_id)) return FakeNode.late("resume_not_found");
    if (body.resume_id) expect(body.messages).toBeUndefined();
    const from = body.resume_id ? this.paused.get(body.resume_id)! : { at: 0, script: this.script };
    this.paused.delete(body.resume_id);
    this.most = Math.max(this.most, ++this.writing);
    const id = `part${this.requests.length}`;
    const resume = `rsm_${this.requests.length}`;
    const signal = init.signal!;
    const enc = new TextEncoder();
    const self = this;
    async function* write() {
      const line = (o: J) => enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: self.requests.length, model: "m", ...o })}\n\n`);
      try {
        yield enc.encode(": keep-alive\n\n");
        yield line({ choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }], ...(body.resume_id ? {} : { reasoning_effort: "low" }) });
        if (self.full-- > 0) for (const queued of [true, false]) yield line({ choices: [], queued });
        if (body.model.startsWith("large")) {
          while (self.large) {
            yield line({ choices: [], queued: true, queue: { slots: 1, waiting: self.queue.length + 1 } });
            await new Promise<void>((r) => self.queue.push(r));
            if (signal.aborted) self.queue.shift()?.();
            signal.throwIfAborted();
          }
          if (self.large) throw new Error("two in one slot");
          self.large = true;
          yield line({ choices: [], queued: false });
        }
        self.order.push(body.model);
        let at = from.at;
        let paused = "";
        for (; at < from.script.length; at++) {
          if (self.pauses && body.pause_after && at - from.at >= body.pause_after) {
            paused = resume;
            self.paused.set(paused, { at, script: from.script });
            break;
          }
          if (self.delay) await Bun.sleep(self.delay);
          signal.throwIfAborted();
          yield line({ choices: [{ index: 0, delta: from.script[at], finish_reason: null }] });
        }
        self.writing--;
        if (body.model.startsWith("large")) {
          self.large = false;
          self.queue.shift()?.();
        }
        yield line({ choices: [{ index: 0, delta: {}, finish_reason: paused ? "paused" : self.finish, ...(paused ? { resume_id: paused } : {}) }] });
        const n = at - from.at;
        yield line({
          choices: [],
          usage: { prompt_tokens: 10 + from.at, completion_tokens: n, total_tokens: 10 + at, prompt_tokens_details: { cached_tokens: from.at ? 10 + from.at : 4 } },
          timings: { queue_ms: 2, prompt_n: from.at ? 0 : 6, prompt_ms: 5, predicted_n: n, predicted_ms: n * 10 },
        });
        yield enc.encode("data: [DONE]\n\n");
      } catch (err) {
        self.writing--;
        throw err;
      }
    }
    return new Response(write() as unknown as ReadableStream);
  };
}

const SCRIPT: J[] = [
  { reasoning_content: "Let me " }, { reasoning_content: "think é" }, { reasoning_content: "." },
  { content: "Here" }, { content: " it is 你" },
  { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "write", arguments: '{"a":' } }] },
  { tool_calls: [{ index: 0, function: { arguments: '"b' } }] }, { tool_calls: [{ index: 0, function: { arguments: 'c"}' } }] },
  { tool_calls: [{ index: 1, id: "call_2", type: "function", function: { name: "ls", arguments: "{}" } }] },
];
const URL = "http://node/v1/chat/completions";

const ask = (q: NodeQueue, c: Caller | typeof fetch, o: { signal?: AbortSignal; usage?: boolean; model?: string } = {}) =>
  (typeof c === "function" ? c : q.caller(c))(URL, {
    method: "POST", signal: o.signal, headers: { Authorization: "Bearer k" },
    body: JSON.stringify({ model: o.model ?? "m", messages: [{ role: "user", content: "hi" }], stream: true, ...(o.usage === false ? {} : { stream_options: { include_usage: true } }) }),
  });

async function read(res: Response) {
  const text = await res.text();
  const events = text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6));
  const chunks = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e) as J);
  return {
    text, chunks, done: events.at(-1) === "[DONE]",
    deltas: chunks.map((c) => c.choices?.[0]?.delta).filter((d) => d && Object.keys(d).length > 0),
    finishes: chunks.map((c) => c.choices?.[0]?.finish_reason).filter(Boolean),
    usage: chunks.find((c) => c.usage),
    error: chunks.find((c) => c.error)?.error,
  };
}

describe("a room for all", () => {
  test("replies that don't fit together are written in slices, one after the other, and come out whole", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 2;
    const q = new NodeQueue(2, { fetch: node.fetch });
    q.turns.setSlots(4);
    q.turns.setRoom(20); // each is guessed at 10 tokens, and has 14 and more once the node said how long its prompt is
    const all = await Promise.all(["a", "b", "c"].map((chat) => ask(q, { chat }, { model: chat }).then(read)));
    for (const r of all) expect([r.deltas, r.done, r.usage?.usage.completion_tokens]).toEqual([[{ role: "assistant", content: "" }, ...SCRIPT], true, SCRIPT.length]);
    // Two only at the start, by the guess.
    expect(node.most).toBeLessThanOrEqual(2);
    expect(node.order.join("")).toMatch(/a.*b.*c.*a.*b/);
    expect(q.turns.count).toEqual({ writing: 0, waiting: 0 });
  });
  test("with room enough all write at once", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 2;
    const q = new NodeQueue(2, { fetch: node.fetch });
    q.turns.setSlots(4);
    q.turns.setRoom(1000);
    await Promise.all(["a", "b", "c"].map((chat) => ask(q, { chat }, { model: chat }).then(read)));
    expect(node.most).toBe(3);
  });
});

describe("slices", () => {
  test("cut anywhere, it's the same single stream", async () => {
    for (let slice = 1; slice <= SCRIPT.length + 1; slice++) {
      const node = new FakeNode(SCRIPT);
      const r = await read(await ask(new NodeQueue(slice, { fetch: node.fetch }), { chat: "a" }));
      expect(r.deltas).toEqual([{ role: "assistant", content: "" }, ...SCRIPT]);
      expect(new Set(r.chunks.map((c) => `${c.id}/${c.created}`)).size).toBe(1);
      expect(r.finishes).toEqual(["tool_calls"]);
      expect(r.done).toBe(true);
      expect(node.requests.length).toBe(Math.ceil(SCRIPT.length / slice));
      expect(r.usage!.usage).toEqual({ prompt_tokens: 10, completion_tokens: 9, total_tokens: 19, prompt_tokens_details: { cached_tokens: 4 } });
      expect(r.usage!.timings).toMatchObject({ prompt_n: 6, prompt_ms: 5, predicted_n: 9, predicted_ms: 90 });
      expect(r.chunks.filter((c) => c.usage).length).toBe(1);
      expect(node.freed).toEqual([]);
      expect(node.paused.size).toBe(0);
    }
  });

  test("usage only for a caller that asked; a node that can't pause writes it all", async () => {
    const node = new FakeNode(SCRIPT);
    node.pauses = false;
    const r = await read(await ask(new NodeQueue(2, { fetch: node.fetch }), { chat: "a" }, { usage: false }));
    expect(r.deltas.length).toBe(SCRIPT.length + 1);
    expect(r.usage).toBeUndefined();
    expect(node.requests.length).toBe(1);
  });

  test("three chats on one slot take turns, and each stream is whole", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 1;
    const q = new NodeQueue(3, { fetch: node.fetch });
    q.turns.setSlots(1);
    const waits: Record<string, boolean[]> = { a: [], b: [], c: [] };
    const rs = await Promise.all(["a", "b", "c"].map(async (chat) => read(await ask(q, { chat, onWait: (w) => waits[chat]!.push(w) }))));
    for (const r of rs) {
      expect(r.deltas).toEqual([{ role: "assistant", content: "" }, ...SCRIPT]);
      expect(r.usage!.usage.completion_tokens).toBe(9);
    }
    expect(node.most).toBe(1);
    expect(node.requests.length).toBe(9);
    // a, b, c, a, b, c, …: nobody writes two slices in a row while others wait
    expect(node.requests.slice(0, 3).every((b) => b.messages)).toBe(true);
    expect(waits.a!.slice(0, 2)).toEqual([true, false]);
    expect(waits.b!.length % 2).toBe(0);
    expect(rs[0]!.usage!.timings.paused_ms).toBeGreaterThan(0);
    expect(rs[2]!.usage!.timings.queue_ms).toBeGreaterThan(2);
  });

  test("while others wait it says how long a round is and which part of it is its own; alone it says nothing of it", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 1;
    const q = new NodeQueue(3, { fetch: node.fetch });
    q.turns.setSlots(2);
    const rounds: Record<string, unknown[]> = { a: [], b: [], c: [] };
    const say = (chat: string) => ask(q, { chat, onRound: (r) => rounds[chat]!.push(r) }).then(read);
    await say("a");
    expect(rounds.a!.length).toBeGreaterThan(0);
    expect(rounds.a!.every((r) => r === null)).toBe(true);
    await Promise.all(["a", "b", "c"].map(say));
    // Nothing is measured yet: 3 tokens at 50 a second, over two thirds of the time.
    for (const chat of ["b", "c"]) expect(rounds[chat]).toContainEqual({ ms: 90, share: 2 / 3 });
  });

  test("a reply's next request goes on with its turn until it's used up", async () => {
    const node = new FakeNode(SCRIPT); // 9 tokens
    const q = new NodeQueue(20, { fetch: node.fetch });
    const c = q.caller({ chat: "a" });
    for (let i = 0; i < 3; i++) await read(await ask(q, c));
    // 20, then 11 left, then 2 left: too few, so a new turn
    expect(node.requests.map((r) => r.pause_after)).toEqual([20, 11, 20]);
  });

  test("stopped while it waits: the queue and the node are free again at once", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 5;
    const q = new NodeQueue(2, { fetch: node.fetch });
    q.turns.setSlots(1);
    const stop = new AbortController();
    const waiting = Promise.withResolvers<void>();
    let n = 0;
    const a = ask(q, { chat: "a", onWait: (w) => w && waiting.resolve() }, { signal: stop.signal });
    const b = ask(q, { chat: "b", onWait: () => n++ });
    await waiting.promise; // a wrote its slice and is paused
    expect(node.paused.size).toBe(1);
    stop.abort();
    expect(await a.then(read).catch((e: Error) => e.name)).toBe("AbortError");
    expect(node.paused.size).toBe(0);
    expect(node.freed.length).toBe(1);
    const r = await b.then(read);
    expect(r.deltas.length).toBe(SCRIPT.length + 1);
    expect(q.turns.someoneWaits).toBe(false);
  });

  test("stopped before its first turn, and while writing", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 5;
    const q = new NodeQueue(100, { fetch: node.fetch });
    q.turns.setSlots(1);
    const [sa, sb] = [new AbortController(), new AbortController()];
    const a = ask(q, { chat: "a" }, { signal: sa.signal });
    const b = ask(q, { chat: "b" }, { signal: sb.signal });
    const c = ask(q, { chat: "c" });
    await Bun.sleep(12);
    sb.abort();
    sa.abort();
    expect(await a.then(read).catch((e: Error) => e.name)).toBe("AbortError");
    expect(await b.then(read).catch((e: Error) => e.name)).toBe("AbortError");
    expect((await c.then(read)).finishes).toEqual(["tool_calls"]);
    expect(node.requests.length).toBe(2); // b never reached the node
  });

  test("a consumer that stops reading ends it too", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 5;
    const q = new NodeQueue(100, { fetch: node.fetch });
    q.turns.setSlots(1);
    const res = await ask(q, { chat: "a" });
    await res.body!.cancel();
    const r = await read(await ask(q, { chat: "b" }));
    expect(r.finishes).toEqual(["tool_calls"]);
  });

  test("the node lost the paused reply: what's written stays, once, with a note", async () => {
    for (const lose of [(n: FakeNode) => n.paused.clear(), (n: FakeNode) => n.answers.push(() => { throw new TypeError("Unable to connect"); }), (n: FakeNode) => n.answers.push(() => FakeNode.error(503, "engine_unavailable"))]) {
      const node = new FakeNode(SCRIPT);
      const q = new NodeQueue(4, { fetch: async (u, i) => {
        if (node.requests.length === 1 && i.method === "POST") lose(node);
        return node.fetch(u, i);
      } });
      const r = await read(await ask(q, { chat: "a" }));
      expect(r.deltas).toEqual([{ role: "assistant", content: "" }, ...SCRIPT.slice(0, 4)]);
      expect(r.error).toMatchObject({ message: CUT_OFF });
      expect(r.finishes).toEqual([]);
      expect(r.usage!.usage.completion_tokens).toBe(4);
      expect(node.requests.length).toBe(2);
      expect(q.turns.someoneWaits).toBe(false);
    }
  });

  test("a reply keeps its place in all its slices, and frees it however it ends", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 1;
    const q = new NodeQueue(2, { fetch: node.fetch, people: () => 1 });
    q.turns.setSlots(2);
    const line: Array<number | null> = [];
    const stop = new AbortController();
    const a = read(await ask(q, { chat: "a", person: "A" }));
    const b = ask(q, { chat: "b", person: "B", onWait: (w, n) => w && line.push(n) }).then(read);
    const c = ask(q, { chat: "c", person: "C" }, { signal: stop.signal }).then(read).catch(() => "stopped");
    await Bun.sleep(3);
    expect(node.most).toBe(1); // though there are two slots
    stop.abort();
    expect((await a).deltas.length).toBe(SCRIPT.length + 1);
    expect((await b).deltas.length).toBe(SCRIPT.length + 1);
    expect(await c).toBe("stopped");
    expect([line, node.most]).toEqual([[0], 1]);
    // Nothing is left behind, also after an error.
    node.answers = [() => FakeNode.error(400, "context_length_exceeded")];
    await ask(q, { chat: "d", person: "D" });
    expect((await ask(q, { chat: "e", person: "E" }).then(read)).done).toBe(true);
    expect([q.turns.count, q.turns.letsIn("F")]).toEqual([{ writing: 0, waiting: 0 }, true]);
  });

  test("a full node is asked again, at first and in the middle", async () => {
    const node = new FakeNode(SCRIPT);
    node.answers = [() => FakeNode.error(429, "queue_full"), () => FakeNode.late("queue_timeout"), () => null, () => FakeNode.error(429, "queue_full"), () => FakeNode.late("queue_timeout")];
    const waits: boolean[] = [];
    const r = await read(await ask(new NodeQueue(5, { fetch: node.fetch, retryMs: 1 }), { chat: "a", onWait: (w) => waits.push(w) }));
    expect(r.deltas).toEqual([{ role: "assistant", content: "" }, ...SCRIPT]);
    expect(r.finishes).toEqual(["tool_calls"]);
    expect(node.requests.length).toBe(6);
    expect(waits).toEqual([true, false, true, false]);
  });

  test("a wait inside the node, behind others' requests, is one too, and nothing of it reaches the caller", async () => {
    const node = new FakeNode(SCRIPT);
    node.full = 2;
    const waits: boolean[] = [];
    const r = await read(await ask(new NodeQueue(5, { fetch: node.fetch }), { chat: "a", onWait: (w) => waits.push(w) }));
    expect(waits).toEqual([true, false, true, false]);
    expect(r.deltas).toEqual([{ role: "assistant", content: "" }, ...SCRIPT]);
    expect(r.chunks.some((c: J) => "queued" in c)).toBe(false);
  });

  test("two that need the large slot take turns there and don't take the others' turns", async () => {
    const node = new FakeNode(Array.from({ length: 24 }, (_, i) => ({ content: `${i} ` })));
    node.delay = 2;
    node.finish = "stop";
    const q = new NodeQueue(3, { fetch: node.fetch });
    q.turns.setSlots(3); // two small ones and a large one
    const rounds: Record<string, Array<{ ms: number; share: number } | null>> = {};
    const waits: Record<string, boolean[]> = {};
    const say = (name: string) => ask(q, { chat: name, onWait: (w) => (waits[name] ??= []).push(w), onRound: (r) => (rounds[name] ??= []).push(r) }, { model: name }).then(read);
    const big = [say("large1")];
    await Bun.sleep(30); // it has written a few parts alone
    big.push(say("large2"));
    await Bun.sleep(10);
    expect([q.turns.count, q.turns.aside]).toEqual([{ writing: 1, waiting: 0 }, 1]);
    const small = [say("s1"), say("s2")]; // both have a slot at once, though three came before the second
    await Bun.sleep(4);
    expect([q.turns.count, q.turns.aside]).toEqual([{ writing: 3, waiting: 0 }, 1]);
    expect(q.turns["without"]["now"]).toBe(1);
    const all = await Promise.all([...big, ...small]);
    for (const r of all) expect(r.deltas.map((d) => d.content).join("")).toBe(Array.from({ length: 24 }, (_, i) => `${i} `).join(""));
    expect([waits.s1, waits.s2]).toEqual([undefined, undefined]);
    expect(rounds.s1!.every((r) => r === null)).toBe(true);
    // One after the other in the large slot; from the second turn on each has twice as long there.
    const turns = node.order.filter((m) => m.startsWith("large"));
    const both = turns.slice(turns.indexOf("large2"), turns.lastIndexOf("large1") + 1);
    expect(both.length).toBeGreaterThan(2);
    expect(both.every((m, i) => m !== both[i - 1])).toBe(true);
    expect(node.requests.filter((r) => r.model === "large1").map((r) => r.pause_after)).toEqual(expect.arrayContaining([3, 6]));
    // Half of the time is theirs, and once one is over the other has it all.
    expect(rounds.large2!.some((r) => r?.share === 0.5)).toBe(true);
    expect([rounds.large1!.at(-1), rounds.large2!.at(-1)]).toContain(null); // on a busy machine either can be the last
    expect([q.turns.count, q.turns.aside]).toEqual([{ writing: 0, waiting: 0 }, 0]);
  });

  test("stopped while it waits for the large slot: nothing of it stays", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 5;
    const q = new NodeQueue(100, { fetch: node.fetch });
    q.turns.setSlots(2);
    const first = ask(q, { chat: "a" }, { model: "large1" }).then(read);
    await Bun.sleep(5);
    const stop = new AbortController();
    const second = ask(q, { chat: "b" }, { model: "large2", signal: stop.signal }).then(read).catch((e: Error) => e.name);
    await Bun.sleep(10);
    expect([q.turns.count, q.turns.aside]).toEqual([{ writing: 1, waiting: 0 }, 1]);
    stop.abort();
    expect(await second).toBe("AbortError");
    expect([q.turns.count, q.turns.aside]).toEqual([{ writing: 1, waiting: 0 }, 0]);
    expect((await first).done).toBe(true);
    expect([q.turns.count, q.turns.aside]).toEqual([{ writing: 0, waiting: 0 }, 0]);
  });

  test("the node's errors reach the caller as before", async () => {
    const node = new FakeNode(SCRIPT);
    node.answers = [() => FakeNode.error(400, "context_length_exceeded"), () => FakeNode.late("engine_error"), () => { throw new TypeError("Unable to connect"); }];
    const q = new NodeQueue(5, { fetch: node.fetch });
    q.turns.setSlots(1);
    const res = await ask(q, { chat: "a" });
    expect([res.status, (await res.json() as J).error.code]).toEqual([400, "context_length_exceeded"]);
    expect((await read(await ask(q, { chat: "a" }))).error.code).toBe("engine_error");
    expect(await ask(q, { chat: "a" }).catch((e: Error) => e.message)).toBe("Unable to connect");
    expect((await read(await ask(q, { chat: "a" }))).done).toBe(true); // the slot is free after each
  });

  test("the limit hit while thinking is only said when nothing else was written", async () => {
    const run = async (script: J[]) => {
      const node = new FakeNode(script);
      node.finish = "length";
      const q = new NodeQueue(1, { fetch: async (u, i) => {
        const res = await node.fetch(u, i);
        return new Response((await res.text()).replace('"finish_reason":"length"', '"finish_reason":"length","truncated_in_thinking":true'));
      } });
      return (await read(await ask(q, { chat: "a" }))).chunks.find((c) => c.choices?.[0]?.finish_reason)!.choices[0].truncated_in_thinking;
    };
    expect(await run([{ reasoning_content: "a" }, { reasoning_content: "b" }])).toBe(true);
    expect(await run([{ content: "a" }, { reasoning_content: "b" }])).toBeUndefined();
  });

  test("how it went: the wait, the first token, standing still and writing are apart", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 4;
    const went: Record<string, Array<{ c: Count; how: Course }>> = {};
    const q = new NodeQueue(5, { fetch: node.fetch, count: (use) => (c, how) => (went[use.person!] ??= []).push({ c, how: { ...how } }) });
    q.turns.setSlots(1);
    const t0 = performance.now();
    const a = ask(q, { chat: "a", person: "a", since: t0 - 1000 }).then(read);
    const b = ask(q, { chat: "b", person: "b" }).then(read);
    await Promise.all([a, b]);
    const all = performance.now() - t0;
    const [one, two] = [went.a!.at(-1)!, went.b!.at(-1)!];
    expect(went.b![0]!.how).toMatchObject({ counts: false, outcome: "running", waited: null, first: null, paused: null, wrote: null, took: null });
    expect(one.how).toMatchObject({ counts: true, outcome: "done", wrote: 90 });
    expect(one.c).toMatchObject({ input: 10, cached: 4, output: 9, estimated: false });
    expect(one.how.first!).toBeGreaterThan(1000); // from when the message came
    expect(one.how.first!).toBeLessThan(1000 + all);
    expect(one.how.waited!).toBeLessThan(60); // the node's 2 ms and next to nothing here, with room for a busy machine
    expect(one.how.paused!).toBeGreaterThan(15); // while b wrote its five
    expect(two.how.waited!).toBeGreaterThan(15); // while a wrote
    expect(two.how.first!).toBeGreaterThan(two.how.waited!);
    expect(two.how.took!).toBeLessThanOrEqual(all + 1);
    // A tool turn after it counts from its own start.
    const c = q.caller({ chat: "c", person: "c", since: performance.now() - 1000 });
    for (let i = 0; i < 2; i++) await read(await ask(q, c));
    expect(went.c!.filter((x) => x.how.outcome === "done").map((x) => x.how.took! > 1000)).toEqual([true, false]);
  });

  test("when the server stops, paused replies are freed", async () => {
    const node = new FakeNode(SCRIPT);
    node.delay = 5;
    const q = new NodeQueue(2, { fetch: node.fetch });
    q.turns.setSlots(1);
    const waiting = Promise.withResolvers<void>();
    const stop = new AbortController();
    const a = ask(q, { chat: "a", onWait: (w) => w && waiting.resolve() }, { signal: stop.signal });
    const b = ask(q, { chat: "b" }, { signal: stop.signal });
    await waiting.promise;
    await q.shutdown();
    expect(node.paused.size).toBe(0);
    stop.abort();
    await Promise.allSettled([a.then(read), b.then(read)]);
  });
});

test("people take turns, however many chats each has", async () => {
  const turns = new Turns(1);
  const order: string[] = [];
  const never = new AbortController().signal;
  // "a1x": person a, chat a1.
  const take = (name: string) => turns.take({ chat: name.slice(0, 2), person: name[0], short: false, goesOn: false }, never, () => {}).then(() => void order.push(name));
  for (const n of ["a1x", "a2x", "a3x", "a1y", "b1x", "c1x"]) void take(n);
  await Bun.sleep(0);
  for (let i = 0; i < 5; i++) {
    turns.give(order.at(-1)!.slice(0, 2));
    await Bun.sleep(0);
  }
  expect(order).toEqual(["a1x", "b1x", "c1x", "a2x", "a3x", "a1y"]);
});
