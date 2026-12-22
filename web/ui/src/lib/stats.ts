// Formatting an answer's stats for the row under it and its details popover. The numbers come from
// the server (the node's usage and timings, and the server's own timing); nothing is computed here
// except the wording.

import type { AnswerStats, MessageStatus } from "./api";

const int = (n: number) => Math.round(n).toLocaleString("en-US");

/** "412 tokens", "1 token", "12,345 tokens". */
export function tokensLabel(n: number): string {
  return `${int(n)} ${Math.round(n) === 1 ? "token" : "tokens"}`;
}

/** Tokens per second: one decimal below 100, whole numbers above ("38.2", "1,450"). */
export function rate(tps: number): string {
  return tps < 100 ? (Math.round(tps * 10) / 10).toFixed(1) : int(tps);
}

/** A duration: "420 ms", "1.9 s", "12.3 s", "2 min 5 s". */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${(Math.round(s * 10) / 10).toFixed(1)} s`;
  const whole = Math.round(s);
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

/** The one-line summary next to the buttons; `short` drops the time to first token (phones). */
export function summaryParts(s: AnswerStats | null): { main: string[]; ttft: string | null } {
  if (!s) return { main: [], ttft: null };
  const main: string[] = [];
  if (s.outputTokens !== null) main.push(tokensLabel(s.outputTokens));
  if (s.generationTps !== null) main.push(`${rate(s.generationTps)} tok/s`);
  return { main, ttft: s.ttftMs !== null ? `${duration(s.ttftMs)} to first token` : null };
}

/** Why the reply ended, in plain words. */
export function stopReasonLabel(status: MessageStatus, stopReason: string | null | undefined): string | null {
  if (status === "stopped") return "Stopped by user";
  if (status === "error") return "Error";
  if (status === "interrupted") return "Interrupted (the server restarted)";
  if (status !== "done") return null;
  if (stopReason === "length") return "Hit the length limit";
  if (stopReason === "stop") return "Finished";
  return stopReason ? stopReason : null;
}

export interface DetailRow {
  label: string;
  value: string;
  hint?: string;
}

/** The popover's rows: only fields we actually have. */
export function detailRows(opts: {
  stats: AnswerStats | null;
  thinkingMs: number | null;
  effortLabel: string | null;
  status: MessageStatus;
  stopReason: string | null | undefined;
}): DetailRow[] {
  const s = opts.stats;
  const rows: DetailRow[] = [];
  // A reply that used tools ran the model several times; token counts and speeds cover all runs.
  const turns = s?.modelTurns ?? 1;
  const multi = turns > 1;
  if (s?.outputTokens != null) {
    rows.push({ label: "Output tokens", value: int(s.outputTokens), hint: multi ? `thinking, tool calls and answer, ${turns} model turns` : "thinking and answer" });
  }
  if (s?.generationTps != null) {
    rows.push({ label: "Generation speed", value: `${rate(s.generationTps)} tokens/s`, hint: multi ? "engine timing over all turns, tools excluded" : "after the first token" });
  }
  if (s?.ttftMs != null) {
    rows.push({
      label: "Time to first token",
      value: duration(s.ttftMs),
      hint: s.queueMs === null ? "from sending, incl. any wait for its turn" : s.queueMs >= 100 ? `from sending, incl. ${duration(s.queueMs)} waiting for its turn` : "from sending; no wait for its turn",
    });
  }
  if (s?.waitMs != null && s.waitMs >= 1000) rows.push({ label: "Waited in between", value: duration(s.waitMs), hint: "for its turn; not part of the speed" });
  if (opts.thinkingMs != null) rows.push({ label: "Thinking time", value: duration(opts.thinkingMs) });
  if (s?.totalMs != null) rows.push({ label: "Total time", value: duration(s.totalMs), hint: multi ? "from sending to the end, tools included" : "from sending to the end" });
  if (multi) rows.push({ label: "Model turns", value: int(turns), hint: "the model ran again after each round of tool calls" });
  if (s?.toolMs != null) rows.push({ label: "Tool time", value: duration(s.toolMs), hint: "searching and reading pages" });
  if (s?.promptTokens != null) {
    const cached = s.cachedTokens != null ? `${int(s.cachedTokens)} cached` : null;
    rows.push({
      label: "Prompt tokens",
      value: int(s.promptTokens),
      hint: multi ? `last turn${cached ? `; ${cached}` : ""}` : (cached ?? undefined),
    });
  }
  if (s?.promptTps != null) {
    const read = s.promptReadTokens;
    rows.push({
      label: "Prompt processing",
      value: `${rate(s.promptTps)} tokens/s`,
      hint: read !== null && s.promptMs != null ? `${int(read)} new ${read === 1 ? "token" : "tokens"} in ${duration(s.promptMs)}${multi ? ", all turns" : ""}` : undefined,
    });
  }
  if (opts.effortLabel) rows.push({ label: "Effort", value: opts.effortLabel });
  const reason = stopReasonLabel(opts.status, opts.stopReason);
  if (reason) rows.push({ label: "Stop reason", value: reason });
  return rows;
}
