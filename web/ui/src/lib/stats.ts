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

/** The one-line summary next to the buttons: tokens in (this turn's, not the chat before) and out, the whole chat's size, speed, time to the first token (not on phones). */
export interface Summary {
  input: string | null;
  output: string | null;
  context: string | null;
  speed: string | null;
  ttft: string | null;
}
export function summaryParts(s: AnswerStats | null): Summary {
  const written = s?.outputTokens ?? null;
  return {
    input: written !== null && s?.newTokens != null ? int(s.newTokens) : null,
    output: written !== null ? int(written) : null,
    context: s?.contextTokens != null ? int(s.contextTokens) : null,
    speed: s?.generationTps != null ? `${rate(s.generationTps)} tok/s` : null,
    ttft: s?.ttftMs != null ? `${duration(s.ttftMs)} to first token` : null,
  };
}

/** Seconds that count up: "7 s", "1 min 5 s". */
const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

/** The line under a reply while it's written, in parts; "" for one that isn't shown. */
export interface LiveLine {
  note: string;
  input: string;
  output: string;
  context: string;
  speed: string;
  time: string;
}
/** `final`: the node's own numbers, once it has ended. */
export function liveLine(p: { tokens: number; input: number | null; context: number | null; tps: number | null; ms: number; waiting: boolean; final: AnswerStats | null }): LiveLine {
  const none = { note: "", input: "", output: "", context: "", speed: "", time: "" };
  if (p.final) {
    const f = summaryParts(p.final);
    return { ...none, input: f.input ?? "", output: f.output ?? "", context: f.context ?? "", speed: f.speed ?? "" };
  }
  // What goes on before the first token stands above (BeforeWriting).
  if (p.tokens < 1 && p.input === null) return p.ms < 1000 ? none : { ...none, time: clock(p.ms) };
  return {
    note: p.waiting ? "Waiting for its turn…" : "",
    input: p.input !== null ? int(p.input) : "",
    output: int(p.tokens),
    context: p.context !== null ? int(p.context) : "",
    speed: p.tps !== null && !p.waiting ? `${int(p.tps)} tok/s` : "",
    time: clock(p.ms),
  };
}

/** The numbers come a few times a second; in between, the shown ones glide towards them. */
export interface Glide {
  tokens: number;
  input: number | null;
  context: number | null;
  tps: number | null;
}
/** On its way from one number to another, `dt` ms later: `ms` is how long most of it takes. */
export const follow = (from: number, to: number, dt: number, ms: number) => to + (from - to) * Math.exp(-dt / ms);
/** One frame later (`dt` ms). `age`: how old the last numbers are; until the next ones come it goes on at their speed. */
export function glide(shown: Glide, last: Glide, age: number, dt: number, writing: boolean): Glide {
  const ahead = writing && last.tps !== null ? (last.tps * Math.min(age, 400)) / 1000 : 0;
  const near = (from: number | null, to: number | null, ms: number) => (from === null || to === null ? to : follow(from, to, dt, ms));
  return {
    tokens: Math.max(shown.tokens, follow(shown.tokens, last.tokens + ahead, dt, 160)), // never back
    context: near(shown.context, last.context === null ? null : last.context + ahead, 160),
    input: near(shown.input, last.input, 120),
    tps: near(shown.tps, last.tps, 600),
  };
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
  if (s?.newTokens != null) rows.push({ label: "New input tokens", value: int(s.newTokens), hint: multi ? "your message and what the tools returned" : "your message" });
  if (s?.contextTokens != null) rows.push({ label: "Context", value: int(s.contextTokens), hint: "the whole chat as the model has it, with this answer" });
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
      hint: read !== null && s.promptMs != null ? `${int(read)} ${read === 1 ? "token" : "tokens"} read in ${duration(s.promptMs)}${multi ? ", all turns" : ""}` : undefined,
    });
  }
  if (opts.effortLabel) rows.push({ label: "Effort", value: opts.effortLabel });
  const reason = stopReasonLabel(opts.status, opts.stopReason);
  if (reason) rows.push({ label: "Stop reason", value: reason });
  return rows;
}
