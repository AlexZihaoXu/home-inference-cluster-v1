// Follows a chat's server-side run over SSE. EventSource reconnects by itself and sends
// Last-Event-ID, so after a dropped connection the server replays what was missed. After a page
// load the first event is a snapshot of the reply so far.

import { useCallback, useEffect, useRef, useState } from "react";
import type { AnswerStats, FileDraft, Phase, Round, RunSnapshot, Step, StepView } from "./api";

export interface LiveRun {
  runId: string;
  messageId: string;
  phase: Phase;
  status: "running" | "done" | "stopped" | "error";
  thinking: string;
  text: string;
  thinkingMs: number | null;
  error: string | null;
  steps: Step[];
  /** The model turns so far, in order. */
  rounds: Round[];
  /** Files being written right now. */
  drafts: FileDraft[];
  /** Set when the reply ended (from the "end" event), until the chat reloads. */
  stats?: AnswerStats | null;
  stopReason?: string | null;
}

interface Handlers {
  /** The run is over and saved; reload the chat. */
  onClosed: () => void;
  onTitle: (title: string) => void;
}

export function useRun(chatId: string | null, follow: boolean, handlers: Handlers) {
  const [live, setLive] = useState<LiveRun | null>(null);
  const liveRef = useRef<LiveRun | null>(null);
  const pending = useRef<{ thinking: string; text: string }>({ thinking: "", text: "" });
  const frame = useRef<number | null>(null);
  const h = useRef(handlers);
  h.current = handlers;

  const commit = useCallback((next: LiveRun | null) => {
    liveRef.current = next;
    setLive(next);
  }, []);

  // Deltas arrive many times a second: apply them at most once per animation frame.
  const flush = useCallback(() => {
    frame.current = null;
    const cur = liveRef.current;
    const p = pending.current;
    if (!cur || (!p.thinking && !p.text)) return;
    commit({ ...cur, thinking: cur.thinking + p.thinking, text: cur.text + p.text });
    pending.current = { thinking: "", text: "" };
  }, [commit]);

  const flushNow = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    flush();
  }, [flush]);

  useEffect(() => {
    if (!chatId || !follow) return;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let done = false;

    const schedule = () => {
      if (frame.current === null) frame.current = requestAnimationFrame(flush);
    };
    const parse = (e: MessageEvent) => {
      try {
        return JSON.parse(e.data as string) as Record<string, unknown>;
      } catch {
        return {};
      }
    };

    const open = () => {
      es = new EventSource(`/api/chats/${chatId}/stream`);
      es.addEventListener("snapshot", (e) => {
        const s = parse(e as MessageEvent) as unknown as RunSnapshot;
        pending.current = { thinking: "", text: "" };
        commit({
          runId: s.runId, messageId: s.messageId, phase: s.phase, status: s.status,
          thinking: s.thinking, text: s.text, thinkingMs: s.thinkingMs, error: null, steps: s.steps ?? [], rounds: s.rounds ?? [], drafts: s.drafts ?? [],
        });
      });
      es.addEventListener("start", (e) => {
        const d = parse(e as MessageEvent);
        pending.current = { thinking: "", text: "" };
        commit({
          runId: String(d.runId), messageId: String(d.messageId), phase: "waiting", status: "running",
          thinking: "", text: "", thinkingMs: null, error: null, steps: [], rounds: [], drafts: [],
        });
      });
      es.addEventListener("turn", (e) => {
        flushNow();
        const d = parse(e as MessageEvent);
        const cur = liveRef.current;
        const i = Number(d.i);
        if (!cur || i !== cur.rounds.length) return;
        commit({ ...cur, rounds: [...cur.rounds, { thinkingAt: Number(d.thinkingAt) || 0, textAt: Number(d.textAt) || 0, thinkingMs: null }] });
      });
      es.addEventListener("thinking", (e) => {
        pending.current.thinking += String(parse(e as MessageEvent).d ?? "");
        // Thinking starts again after each round of tool calls.
        if (liveRef.current && liveRef.current.phase !== "thinking") {
          flushNow();
          commit({ ...liveRef.current!, phase: "thinking" });
        }
        schedule();
      });
      es.addEventListener("thinking_end", (e) => {
        flushNow();
        const cur = liveRef.current;
        if (!cur) return;
        const d = parse(e as MessageEvent);
        const turn = typeof d.turn === "number" ? d.turn : -1;
        const rounds = cur.rounds.map((r, i) => (i === turn ? { ...r, thinkingMs: (d.turnMs as number | null) ?? null } : r));
        commit({ ...cur, thinkingMs: Number(d.ms), phase: "answering", rounds });
      });
      es.addEventListener("text", (e) => {
        pending.current.text += String(parse(e as MessageEvent).d ?? "");
        if (liveRef.current && liveRef.current.phase !== "answering") commit({ ...liveRef.current, phase: "answering" });
        schedule();
      });
      // A file being written: what's new since the last event, from position `from`.
      es.addEventListener("file", (e) => {
        flushNow();
        const d = parse(e as MessageEvent);
        const cur = liveRef.current;
        if (!cur) return;
        const old = cur.drafts.find((x) => x.id === d.id);
        const next: FileDraft = {
          id: String(d.id), name: d.name === "edit" ? "edit" : "write", path: String(d.path ?? ""),
          text: (old?.text ?? "").slice(0, Number(d.from) || 0) + String(d.d ?? ""), lines: Number(d.lines) || 0,
        };
        commit({ ...cur, phase: "tool", drafts: old ? cur.drafts.map((x) => (x === old ? next : x)) : [...cur.drafts, next] });
      });
      es.addEventListener("tool_start", (e) => {
        flushNow();
        const d = parse(e as MessageEvent);
        const cur = liveRef.current;
        if (!cur || cur.steps.some((s) => s.id === d.id)) return;
        const step: Step = {
          id: String(d.id), name: String(d.name), args: (d.args as Record<string, unknown>) ?? {}, at: Number(d.at) || 0,
          status: "running", view: null, turn: typeof d.turn === "number" ? d.turn : undefined,
        };
        commit({ ...cur, phase: "tool", steps: [...cur.steps, step] });
      });
      es.addEventListener("tool_end", (e) => {
        const d = parse(e as MessageEvent);
        const cur = liveRef.current;
        if (!cur) return;
        const steps = cur.steps.map((s) =>
          s.id === d.id
            ? { ...s, status: d.isError ? ("error" as const) : ("done" as const), view: (d.view as StepView | null) ?? null, ...(d.skipped ? { skipped: true as const } : {}) }
            : s,
        );
        commit({ ...cur, steps, drafts: cur.drafts.filter((x) => x.id !== d.id) });
      });
      es.addEventListener("end", (e) => {
        flushNow();
        const d = parse(e as MessageEvent);
        const cur = liveRef.current;
        if (cur) {
          commit({
            ...cur, drafts: [], phase: "ended", status: d.status as LiveRun["status"], error: (d.error as string | null) ?? null,
            thinkingMs: (d.thinkingMs as number | null) ?? cur.thinkingMs,
            stats: (d.stats as AnswerStats | null) ?? null,
            stopReason: ((d.usage as { stopReason?: string } | null)?.stopReason) ?? null,
          });
        }
      });
      es.addEventListener("title", (e) => h.current.onTitle(String(parse(e as MessageEvent).title ?? "")));
      const finish = () => {
        done = true;
        es?.close();
        flushNow();
        h.current.onClosed();
      };
      es.addEventListener("closed", finish);
      es.addEventListener("idle", finish);
      es.onerror = () => {
        // The browser retries on its own while the connection is CONNECTING; reopen if it gave up.
        if (es && es.readyState === EventSource.CLOSED && !done) {
          es = null;
          retry = setTimeout(open, 2000);
        }
      };
    };
    open();
    return () => {
      done = true;
      es?.close();
      if (retry) clearTimeout(retry);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [chatId, follow, commit, flush, flushNow]);

  const reset = useCallback(() => {
    pending.current = { thinking: "", text: "" };
    commit(null);
  }, [commit]);

  return { live, reset };
}
