// Follows a chat's server-side run over SSE. EventSource reconnects by itself and sends
// Last-Event-ID, so after a dropped connection the server replays what was missed. After a page
// load the first event is a snapshot of the reply so far.

import { useCallback, useEffect, useRef, useState } from "react";
import { checkSession } from "./session";
import type { AnswerStats, FileDraft, Phase, Progress, Round, RunSnapshot, Step, StepView } from "./api";

export interface LiveRun {
  runId: string;
  messageId: string;
  phase: Phase;
  /** It waits for its turn: others are being answered. */
  waiting: boolean;
  /** It waits in line to be let in, with so many people before it. */
  ahead: number | null;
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
  progress: LiveProgress;
  /** Set when the reply ended (from the "end" event), until the chat reloads. */
  stats?: AnswerStats | null;
  stopReason?: string | null;
}

export interface LiveProgress {
  tokens: number;
  input: number | null;
  context: number | null;
  tps: number | null;
  /** When this arrived and when the run started, on this page's clock (performance.now()). */
  at: number;
  startedAt: number;
}
const progressOf = (p: Partial<Progress> | undefined): LiveProgress => {
  const at = performance.now();
  return { tokens: Number(p?.tokens) || 0, input: typeof p?.input === "number" ? p.input : null, context: typeof p?.context === "number" ? p.context : null, tps: typeof p?.tps === "number" ? p.tps : null, at, startedAt: at - (Number(p?.ms) || 0) };
};

interface Handlers {
  /** The reply is over and saved: reload the chat. The run may go on for its title, which may wait for its turn. */
  onEnd: () => void;
  /** The run is over. `ended`: onEnd was called for it. */
  onClosed: (follow: number, ended: boolean) => void;
  onTitle: (title: string) => void;
}

/** `follow`: 0 for no; another number follows the chat's run (anew). */
export function useRun(chatId: string | null, follow: number, handlers: Handlers) {
  const [live, setLive] = useState<LiveRun | null>(null);
  /** The followed run whose reply is over. */
  const [over, setOver] = useState(0);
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
    let ended = false;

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
        if (s.status !== "running") { // the reply is saved; only its title is still to come
          ended = true;
          setOver(follow);
          if (liveRef.current) h.current.onEnd();
          return;
        }
        pending.current = { thinking: "", text: "" };
        commit({
          runId: s.runId, messageId: s.messageId, phase: s.phase, waiting: s.waiting === true, ahead: s.ahead ?? null, status: s.status,
          thinking: s.thinking, text: s.text, thinkingMs: s.thinkingMs, error: null, steps: s.steps ?? [], rounds: s.rounds ?? [], drafts: s.drafts ?? [],
          progress: progressOf(s.progress),
        });
      });
      es.addEventListener("start", (e) => {
        const d = parse(e as MessageEvent);
        pending.current = { thinking: "", text: "" };
        commit({
          runId: String(d.runId), messageId: String(d.messageId), phase: "waiting", waiting: false, ahead: null, status: "running",
          thinking: "", text: "", thinkingMs: null, error: null, steps: [], rounds: [], drafts: [], progress: progressOf(undefined),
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
      es.addEventListener("progress", (e) => {
        const cur = liveRef.current;
        // The start stays as first known, so that the seconds don't jump.
        if (cur) commit({ ...cur, progress: { ...progressOf(parse(e as MessageEvent)), startedAt: cur.progress.startedAt } });
      });
      es.addEventListener("wait", (e) => {
        flushNow();
        if (!liveRef.current) return;
        const d = parse(e as MessageEvent);
        commit({ ...liveRef.current, waiting: d.on === true, ahead: typeof d.ahead === "number" ? d.ahead : null });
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
          id: String(d.id), name: d.name === "edit" ? "edit" : "write", path: String(d.path ?? ""), title: typeof d.title === "string" ? d.title : old?.title,
          text: (old?.text ?? "").slice(0, Number(d.from) || 0) + String(d.d ?? ""), lines: Number(d.lines) || 0,
          ...(typeof d.added === "number" ? { added: d.added, removed: Number(d.removed) || 0 } : {}),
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
        ended = true;
        setOver(follow);
        h.current.onEnd();
      });
      es.addEventListener("title", (e) => h.current.onTitle(String(parse(e as MessageEvent).title ?? "")));
      const finish = () => {
        done = true;
        es?.close();
        flushNow();
        h.current.onClosed(follow, ended);
      };
      es.addEventListener("closed", finish);
      es.addEventListener("idle", finish);
      es.onerror = () => {
        // The browser retries on its own while the connection is CONNECTING; reopen if it gave up.
        if (es && es.readyState === EventSource.CLOSED && !done) {
          es = null;
          void checkSession(); // the server may have refused it because the session ended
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

  return { live, reset, running: follow > 0 && over !== follow };
}
