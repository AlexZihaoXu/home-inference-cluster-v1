import { afterEach, describe, expect, test } from "bun:test";
import { parseEventId, RunManager, type Generate, type Run, type WireEvent } from "../src/runs.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let ids = 0;
function manager(opts: { flushMs?: number; keepMs?: number; afterEnd?: (r: Run) => Promise<void> } = {}) {
  const flushed: Array<{ text: string; thinking: string; rows: Array<{ seq: number; seq_to: number; type: string; data: string }> }> = [];
  const finished: Array<{ status: string; text: string; thinkingMs: number | null }> = [];
  const m = new RunManager({
    newId: () => `run${++ids}`,
    flushMs: opts.flushMs ?? 20,
    keepMs: opts.keepMs ?? 200,
    afterEnd: opts.afterEnd,
    persistence: {
      flush: (run, rows) => flushed.push({ text: run.text, thinking: run.thinking, rows }),
      finish: (run) => finished.push({ status: run.status, text: run.text, thinkingMs: run.thinkingMs }),
    },
  });
  return { m, flushed, finished };
}

/** A fake model: thinks, then answers, one piece every `ms`, until aborted. */
function fakeGenerate(thinking: string[], text: string[], ms = 5): Generate {
  return async (signal, sink) => {
    for (const t of thinking) {
      if (signal.aborted) return { status: "stopped" };
      sink.thinking(t);
      await sleep(ms);
    }
    for (const t of text) {
      if (signal.aborted) return { status: "stopped" };
      sink.text(t);
      await sleep(ms);
    }
    return { status: "done", usage: { output: thinking.length + text.length } };
  };
}

async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(2);
  }
}

const managers: RunManager[] = [];
afterEach(() => {
  for (const m of managers.splice(0)) m.shutdown();
});

describe("run buffer", () => {
  test("events are numbered from 1 and kept in order", async () => {
    const { m, finished } = manager();
    managers.push(m);
    const run = m.start("c1", "a1", "low", fakeGenerate(["th", "ink"], ["Hel", "lo"]));
    await until(() => run.closed);
    expect(run.events.map((e) => e.seq)).toEqual(run.events.map((_, i) => i + 1));
    expect(run.events.map((e) => e.type)).toEqual(["start", "thinking", "thinking", "thinking_end", "text", "text", "end", "closed"]);
    expect(run.thinking).toBe("think");
    expect(run.text).toBe("Hello");
    expect(run.thinkingMs).not.toBeNull();
    expect(finished).toEqual([{ status: "done", text: "Hello", thinkingMs: run.thinkingMs }]);
  });

  test("partial is saved periodically, with deltas merged into rows", async () => {
    const { m, flushed } = manager({ flushMs: 15 });
    managers.push(m);
    const words = Array.from({ length: 30 }, (_, i) => `w${i} `);
    const run = m.start("c1", "a1", null, fakeGenerate([], words, 3));
    await until(() => run.closed);
    expect(flushed.length).toBeGreaterThan(1);
    expect(flushed.length).toBeLessThan(words.length); // not once per delta
    const rows = flushed.flatMap((f) => f.rows);
    // Every seq is covered exactly once.
    const covered: number[] = [];
    for (const r of rows) for (let s = r.seq; s <= r.seq_to; s++) covered.push(s);
    expect(covered).toEqual(run.events.map((e) => e.seq));
    const text = rows.filter((r) => r.type === "text").map((r) => JSON.parse(r.data).d).join("");
    expect(text).toBe(words.join(""));
  });

  test("reattach with the last seen seq replays exactly the missed events", async () => {
    const { m } = manager();
    managers.push(m);
    const run = m.start("c1", "a1", null, fakeGenerate(["a", "b"], ["1", "2", "3", "4", "5"], 10));
    await until(() => run.text.length >= 2);

    // First client sees everything, then drops after seq k.
    const seen: WireEvent[] = [];
    const first = run.attach(0, (e) => seen.push(e));
    seen.unshift(...first.replay!);
    const k = seen[seen.length - 1]!.seq;
    first.detach();

    await until(() => run.closed);
    // A reconnect with Last-Event-ID = k gets k+1.. and nothing twice.
    const second = run.attach(k, () => {});
    const all = [...seen, ...second.replay!];
    expect(all.map((e) => e.seq)).toEqual(run.events.map((e) => e.seq));
    expect(all.filter((e) => e.type === "text").map((e) => e.data.d).join("")).toBe("12345");
  });

  test("attach without a seq (or a seq from the future) asks for a snapshot", async () => {
    const { m } = manager();
    managers.push(m);
    const run = m.start("c1", "a1", null, fakeGenerate([], ["x", "y"], 10));
    expect(run.attach(null, () => {}).replay).toBeNull();
    expect(run.attach(run.seq + 5, () => {}).replay).toBeNull();
    const snap = run.snapshot();
    expect(snap.seq).toBe(run.seq);
    expect(snap.runId).toBe(run.id);
    await until(() => run.closed);
  });

  test("live listeners get new events after the replay, without gaps", async () => {
    const { m } = manager();
    managers.push(m);
    const run = m.start("c1", "a1", null, fakeGenerate([], ["a", "b", "c", "d"], 8));
    await until(() => run.text.length >= 1);
    const got: number[] = [];
    const { replay } = run.attach(1, (e) => got.push(e.seq));
    const seqs = [...replay!.map((e) => e.seq), ...got];
    await until(() => run.closed);
    const all = [...replay!.map((e) => e.seq), ...got];
    expect(seqs[0]).toBe(2);
    expect(all).toEqual(run.events.slice(1).map((e) => e.seq));
  });

  test("a disconnect never stops the run; only stop() does", async () => {
    const { m, finished } = manager();
    managers.push(m);
    const run = m.start("c1", "a1", null, fakeGenerate([], ["a", "b", "c"], 10));
    const { detach } = run.attach(null, () => {});
    detach();
    await until(() => run.closed);
    expect(run.status).toBe("done");
    expect(run.text).toBe("abc");

    const long = m.start("c2", "a2", null, fakeGenerate(["t"], Array(100).fill("x"), 5));
    await until(() => long.text.length >= 3);
    expect(m.stop("c2")).toBe(true);
    await until(() => long.closed);
    expect(long.status).toBe("stopped");
    expect(long.text.length).toBeLessThan(100);
    expect(finished.find((f) => f.status === "stopped")?.text).toBe(long.text);
  });

  test("one run per chat at a time; a finished run is kept for late reconnects, then dropped", async () => {
    const { m } = manager({ keepMs: 50 });
    managers.push(m);
    const run = m.start("c1", "a1", null, fakeGenerate([], ["a"], 20));
    expect(() => m.start("c1", "a2", null, fakeGenerate([], ["b"]))).toThrow();
    await until(() => run.closed);
    expect(m.get("c1")).toBe(run);
    expect(m.isBusy("c1")).toBe(false);
    await sleep(80);
    expect(m.get("c1")).toBeUndefined();
  });

  test("errors end the run with the message, and afterEnd runs before close", async () => {
    const order: string[] = [];
    const { m, finished } = manager({
      afterEnd: async (r) => {
        order.push(`after:${r.status}`);
        r.emit("title", { title: "T" });
      },
    });
    managers.push(m);
    const run = m.start("c1", "a1", null, async (_s, sink) => {
      sink.text("partial");
      throw new Error("node down");
    });
    run.attach(null, (e) => order.push(e.type));
    await until(() => run.closed);
    expect(run.status).toBe("error");
    expect(run.error).toBe("node down");
    expect(finished[0]!.status).toBe("error");
    expect(order).toEqual(["end", "after:error", "title", "closed"]);
  });
});

describe("rounds (model turns in order)", () => {
  test("each turn records where its thinking and text start and its own thinking time", async () => {
    const { m } = manager();
    managers.push(m);
    const gen: Generate = async (_signal, sink) => {
      sink.turnStart();
      sink.thinking("Plan A.");
      await sleep(15);
      sink.text("Let me look.");
      sink.turnEnd([{ id: "c1", name: "web_search", args: { query: "x" } }]);
      sink.toolStart("c1");
      sink.toolEnd({ id: "c1", name: "web_search", isError: false, content: "r", view: null, ms: 1 });
      sink.turnStart(); // a turn without thinking
      sink.turnEnd([{ id: "c2", name: "open_page", args: { url: "https://a.example.com/" } }]);
      sink.toolStart("c2");
      sink.toolEnd({ id: "c2", name: "open_page", isError: false, content: "p", view: null, ms: 1 });
      sink.turnStart();
      sink.thinking("Plan B.");
      await sleep(5);
      sink.text("Answer.");
      sink.turnEnd([]);
      return { status: "done" };
    };
    const run = m.start("r1", "a1", "low", gen);
    await until(() => run.closed);
    expect(run.thinking).toBe("Plan A.\n\nPlan B.");
    expect(run.text).toBe("Let me look.\n\nAnswer.");
    const snap = run.snapshot();
    expect(snap.rounds.map(({ thinkingAt, textAt }) => [thinkingAt, textAt])).toEqual([[0, 0], [7, 12], [7, 12]]);
    expect(snap.rounds[0]!.thinkingMs).toBeGreaterThanOrEqual(10);
    expect(snap.rounds[1]!.thinkingMs).toBeNull();
    expect(snap.rounds[2]!.thinkingMs).not.toBeNull();
    expect(snap.steps.map((s) => s.turn)).toEqual([0, 1]);
    // Live: a "turn" event per turn, thinking_end with the turn's own time.
    expect(run.events.filter((e) => e.type === "turn").map((e) => e.data)).toEqual([
      { i: 0, thinkingAt: 0, textAt: 0 }, { i: 1, thinkingAt: 7, textAt: 12 }, { i: 2, thinkingAt: 7, textAt: 12 },
    ]);
    const ends = run.events.filter((e) => e.type === "thinking_end").map((e) => e.data);
    expect(ends.map((d) => d.turn)).toEqual([0, 2]);
    expect(ends[1]!.ms).toBe(run.thinkingMs);
    expect(run.events.find((e) => e.type === "tool_start" && e.data.id === "c2")!.data.turn).toBe(1);
    // Stored with the steps, so the message API can give the same rounds.
    expect(run.storedSteps()!.turns.map((t) => t.thinkingAt)).toEqual([0, 7, 7]);
  });
});

describe("parseEventId", () => {
  test("accepts runId:seq only", () => {
    expect(parseEventId("abc123:42")).toEqual({ runId: "abc123", seq: 42 });
    expect(parseEventId("abc:x")).toBeNull();
    expect(parseEventId("../x:1")).toBeNull();
    expect(parseEventId(null)).toBeNull();
  });
});

describe("progress while a reply is written", () => {
  test("counts tokens, measures the speed without pauses, and isn't kept", async () => {
    const { m } = manager();
    const seen: WireEvent[] = [];
    const run = m.start("p1", "m1", null, async (_signal, sink) => {
      sink.turnStart();
      for (let i = 0; i < 30; i++) {
        sink.token();
        sink.text("a ");
        await sleep(10);
      }
      sink.waiting(true);
      await sleep(400);
      sink.waiting(false);
      for (let i = 0; i < 30; i++) {
        sink.token();
        sink.text("b ");
        await sleep(10);
      }
      return { status: "done" };
    });
    run.attach(0, (e) => seen.push(e));
    while (!run.closed) await sleep(10);
    const p = run.progress();
    expect(p.tokens).toBe(60);
    expect(p.ms).toBeGreaterThan(900);
    expect(p.tps!).toBeGreaterThan(45); // with the pause in it: under 60 tokens in 1 s
    expect(p.tps!).toBeLessThan(101);
    const sent = seen.filter((e) => e.type === "progress");
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.every((e) => e.seq === 0)).toBe(true);
    expect(run.events.some((e) => e.type === "progress")).toBe(false);
    expect(run.snapshot().progress.tokens).toBe(60);
  });
});
