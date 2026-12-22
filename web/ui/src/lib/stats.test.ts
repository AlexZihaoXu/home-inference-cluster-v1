// Wording of the answer stats (run with `bun test src` in web/ui; the Docker ui stage runs it).

import { describe, expect, test } from "bun:test";
import type { AnswerStats } from "./api";
import { detailRows, duration, glide, liveLine, rate, stopReasonLabel, summaryParts, tokensLabel } from "./stats";

const FULL: AnswerStats = {
  outputTokens: 412, promptTokens: 1200, cachedTokens: 1100, newTokens: 37, contextTokens: 1612, promptTps: 1452.6, promptReadTokens: 100, promptMs: 68.8,
  generationTps: 38.24, generationSource: "engine", ttftMs: 1934, queueMs: 0, waitMs: 0, totalMs: 12_310, effort: "low",
  modelTurns: 1, toolMs: null,
};

describe("numbers", () => {
  test("tokens, rates and durations", () => {
    expect(tokensLabel(1)).toBe("1 token");
    expect(tokensLabel(12345)).toBe("12,345 tokens");
    expect(rate(38.24)).toBe("38.2");
    expect(rate(4)).toBe("4.0");
    expect(rate(1452.6)).toBe("1,453");
    expect(duration(420.4)).toBe("420 ms");
    expect(duration(1934)).toBe("1.9 s");
    expect(duration(59_960)).toBe("60.0 s");
    expect(duration(125_000)).toBe("2 min 5 s");
  });
});

describe("summary line", () => {
  test("tokens · speed, and the time to first token separately (phones hide it)", () => {
    expect(summaryParts(FULL)).toEqual({ input: "37", output: "412", context: "1,612", speed: "38.2 tok/s", ttft: "1.9 s to first token" });
  });
  test("a stopped reply has only its time to first token; older answers nothing", () => {
    const stopped: AnswerStats = { ...FULL, outputTokens: null, generationTps: null, generationSource: null, promptTokens: null, cachedTokens: null, newTokens: null, contextTokens: null, promptTps: null, promptReadTokens: null };
    expect(summaryParts(stopped)).toEqual({ input: null, output: null, context: null, speed: null, ttft: "1.9 s to first token" });
    expect(summaryParts(null)).toEqual({ input: null, output: null, context: null, speed: null, ttft: null });
  });
});

describe("details", () => {
  test("every field with its label, in order", () => {
    const rows = detailRows({ stats: FULL, thinkingMs: 4200, effortLabel: "Low", status: "done", stopReason: "stop" });
    expect(rows.map((r) => [r.label, r.value, r.hint ?? ""])).toEqual([
      ["Output tokens", "412", "thinking and answer"],
      ["Generation speed", "38.2 tokens/s", "after the first token"],
      ["Time to first token", "1.9 s", "from sending; no wait for its turn"],
      ["Thinking time", "4.2 s", ""],
      ["Total time", "12.3 s", "from sending to the end"],
      ["New input tokens", "37", "your message"],
      ["Context", "1,612", "the whole chat as the model has it, with this answer"],
      ["Prompt tokens", "1,200", "1,100 cached"],
      ["Prompt processing", "1,453 tokens/s", "100 tokens read in 69 ms"],
      ["Effort", "Low", ""],
      ["Stop reason", "Finished", ""],
    ]);
  });
  test("queue time shows in the time-to-first-token hint when there was a wait", () => {
    const rows = detailRows({ stats: { ...FULL, queueMs: 2500 }, thinkingMs: null, effortLabel: null, status: "done", stopReason: "stop" });
    expect(rows.find((r) => r.label === "Time to first token")!.hint).toBe("from sending, incl. 2.5 s waiting for its turn");
    const waited = detailRows({ stats: { ...FULL, waitMs: 65_000 }, thinkingMs: null, effortLabel: null, status: "done", stopReason: "stop" });
    expect(waited.find((r) => r.label === "Waited in between")).toEqual({ label: "Waited in between", value: "1 min 5 s", hint: "for its turn; not part of the speed" });
    expect(rows.some((r) => r.label === "Waited in between")).toBe(false);
    const unknown = detailRows({ stats: { ...FULL, queueMs: null }, thinkingMs: null, effortLabel: null, status: "stopped", stopReason: null });
    expect(unknown.find((r) => r.label === "Time to first token")!.hint).toBe("from sending, incl. any wait for its turn");
  });
  test("an older answer without stats: only what the message itself knows", () => {
    const rows = detailRows({ stats: null, thinkingMs: 1200, effortLabel: "High", status: "done", stopReason: "length" });
    expect(rows.map((r) => r.label)).toEqual(["Thinking time", "Effort", "Stop reason"]);
    expect(rows[2]!.value).toBe("Hit the length limit");
  });
  test("a reply that used tools: totals over the model turns, tool time, prompt size of the last turn", () => {
    const multi: AnswerStats = { ...FULL, modelTurns: 3, toolMs: 2100 };
    const rows = detailRows({ stats: multi, thinkingMs: 4200, effortLabel: "Low", status: "done", stopReason: "stop" });
    expect(rows.map((r) => [r.label, r.value, r.hint ?? ""])).toEqual([
      ["Output tokens", "412", "thinking, tool calls and answer, 3 model turns"],
      ["Generation speed", "38.2 tokens/s", "engine timing over all turns, tools excluded"],
      ["Time to first token", "1.9 s", "from sending; no wait for its turn"],
      ["Thinking time", "4.2 s", ""],
      ["Total time", "12.3 s", "from sending to the end, tools included"],
      ["Model turns", "3", "the model ran again after each round of tool calls"],
      ["Tool time", "2.1 s", "searching and reading pages"],
      ["New input tokens", "37", "your message and what the tools returned"],
      ["Context", "1,612", "the whole chat as the model has it, with this answer"],
      ["Prompt tokens", "1,200", "last turn; 1,100 cached"],
      ["Prompt processing", "1,453 tokens/s", "100 tokens read in 69 ms, all turns"],
      ["Effort", "Low", ""],
      ["Stop reason", "Finished", ""],
    ]);
    expect(summaryParts(multi)).toEqual(summaryParts(FULL));
  });
  test("stop reasons in plain words", () => {
    expect(stopReasonLabel("done", "stop")).toBe("Finished");
    expect(stopReasonLabel("done", "length")).toBe("Hit the length limit");
    expect(stopReasonLabel("stopped", null)).toBe("Stopped by user");
    expect(stopReasonLabel("error", null)).toBe("Error");
    expect(stopReasonLabel("streaming", null)).toBeNull();
  });
});

describe("while a reply is written", () => {
  const p = { tokens: 0, input: null as number | null, context: null as number | null, tps: null as number | null, ms: 0, waiting: false, final: null };
  const shown = (x: Partial<typeof p> & { final?: AnswerStats | null }) => Object.values(liveLine({ ...p, ...x })).join("|");
  test("the line", () => {
    expect(shown({})).toBe("|||||");
    expect(shown({ ms: 2400 })).toBe("|||||2 s");
    expect(shown({ tokens: 1, ms: 900 })).toBe("||1|||0 s");
    expect(shown({ tokens: 1240, input: 96, context: 4436, tps: 88.6, ms: 65_300 })).toBe("|96|1,240|4,436|89 tok/s|1 min 5 s");
    expect(shown({ tokens: 1240, tps: 88.6, ms: 14_000, waiting: true })).toBe("Waiting for its turn…||1,240|||14 s");
    expect(shown({ tokens: 400, ms: 9000, final: FULL })).toBe("|37|412|1,612|38.2 tok/s|");
  });
  test("numbers glide: never back, never far ahead, and they arrive", () => {
    let s = { tokens: 100, input: null as number | null, context: null as number | null, tps: 90 as number | null };
    let max = 0;
    for (let age = 0; age < 3000; age += 16) {
      const n = glide(s, { tokens: 120, input: null, context: null, tps: 90 }, age, 16, true);
      expect(n.tokens).toBeGreaterThanOrEqual(s.tokens);
      max = Math.max(max, n.tokens - s.tokens);
      s = n;
    }
    expect(s.tokens).toBeLessThanOrEqual(120 + 36.01);
    expect(max).toBeLessThan(6);
    expect(glide({ tokens: 150, input: 10, context: 50, tps: 90 }, { tokens: 140, input: 10, context: 50, tps: 80 }, 0, 16, false).tokens).toBe(150);
    for (let i = 0; i < 200; i++) s = glide(s, { tokens: 500, input: null, context: null, tps: null }, 0, 16, false);
    expect(s).toEqual({ tokens: expect.closeTo(500, 1), input: null, context: null, tps: null });
  });
});
