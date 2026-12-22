// The chat view: date separators, user bubbles with edit, answers with thinking, tool steps
// ("Searched: …", "Read: …"), Markdown and sources,
// versions ("< 1/2 >"), the row under answers (Retry, Branch in new chat, stats and details), and
// the composer with the disclaimer. A running reply is followed live and survives a refresh.

import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Message, MessageActions, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { Button } from "@/components/ui/button";
import { api, type ChatMessage, type ChatSummary, type ChatView } from "@/lib/api";
import { needsSeparator, separatorLabel } from "@/lib/time";
import { useRun, type LiveRun } from "@/lib/use-run";
import { useSmoothText } from "@/lib/use-smooth-text";
import { useApp } from "@/state";
import { ChevronLeftIcon, ChevronRightIcon, PencilIcon } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnswerActions } from "./AnswerActions";
import { Composer } from "./Composer";
import { segments } from "@/lib/steps";
import { SourceList, StepList } from "./WebSteps";

export function ChatPage({ chatId, onChat }: { chatId: string; onChat: (c: ChatSummary | null) => void }) {
  const { boot, effort, navigate, refreshChats, patchChat, notify, chatVersion } = useApp();
  const [view, setView] = useState<ChatView | null>(null);
  const [missing, setMissing] = useState(false);
  const [follow, setFollow] = useState(false);
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const n = ++loadSeq.current;
    try {
      const v = await api.getChat(chatId);
      if (n !== loadSeq.current) return null;
      setView(v);
      setMissing(false);
      onChat(v.chat);
      return v;
    } catch (err) {
      if (n === loadSeq.current && (err as { status?: number }).status === 404) {
        setMissing(true);
        onChat(null);
      }
      return null;
    }
  }, [chatId, onChat]);

  const { live, reset } = useRun(chatId, follow, {
    onClosed: () => {
      void load().then(() => {
        reset();
        setFollow(false);
      });
      void refreshChats();
    },
    onTitle: (title) => {
      patchChat(chatId, { title });
      setView((v) => (v ? { ...v, chat: { ...v.chat, title } } : v));
      onChat(view ? { ...view.chat, title } : null);
    },
  });

  useEffect(() => {
    setView(null);
    setMissing(false);
    reset();
    setFollow(false);
    void load().then((v) => {
      if (v?.run) setFollow(true);
    });
  }, [chatId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (chatVersion > 0) void load();
  }, [chatVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const running = follow && (!live || live.status === "running");

  const afterStart = async () => {
    await load();
    setFollow(true);
    void refreshChats();
  };

  const onSend = async (text: string, attachments: string[]) => {
    if (!view) return false;
    const last = view.messages[view.messages.length - 1];
    try {
      await api.send(chatId, { text, attachments, parentId: last?.id ?? null, effort });
      await afterStart();
      return true;
    } catch (err) {
      notify((err as Error).message);
      return false;
    }
  };

  const onEdit = async (m: ChatMessage, text: string) => {
    try {
      await api.send(chatId, { text, attachments: [], parentId: m.parentId, effort, edit: true, copyAttachmentsFrom: m.id });
      await afterStart();
      return true;
    } catch (err) {
      notify((err as Error).message);
      return false;
    }
  };

  const onRetry = async (m: ChatMessage) => {
    try {
      await api.retry(chatId, m.id, effort);
      await afterStart();
    } catch (err) {
      notify((err as Error).message);
    }
  };

  const onSwitch = async (id: string) => {
    try {
      const v = await api.switchVersion(chatId, id);
      setView(v);
    } catch (err) {
      notify((err as Error).message);
    }
  };

  const onBranch = async (m: ChatMessage) => {
    try {
      const { chat } = await api.branch(chatId, m.id);
      await refreshChats();
      navigate(`/c/${chat.id}`);
    } catch (err) {
      notify((err as Error).message);
    }
  };

  const onStop = () => {
    api.stop(chatId).catch((err: Error) => notify(err.message));
  };

  if (missing) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-[15px]">This chat doesn't exist, or it was an incognito chat that expired.</p>
        <Button className="rounded-full" onClick={() => navigate("/", true)}>
          New chat
        </Button>
      </div>
    );
  }

  const busy = running || !!view?.messages.some((m) => m.status === "streaming" && live?.messageId === m.id);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Conversation className="thin-scroll">
        <ConversationContent className="mx-auto w-full max-w-[810px] gap-0 px-4 pt-6 pb-10 md:px-6">
          {view?.messages.map((m, i) => {
            const prev = i > 0 ? view.messages[i - 1]! : null;
            const sep = m.role === "user" && needsSeparator(prev?.createdAt ?? null, m.createdAt);
            return (
              <Fragment key={m.id}>
                {sep && (
                  <div className="py-3 text-center text-[13px] text-muted-foreground">{separatorLabel(m.createdAt)}</div>
                )}
                {m.role === "user" ? (
                  <UserMessage m={m} disabled={busy} onEdit={onEdit} onSwitch={onSwitch} />
                ) : (
                  <AssistantMessage
                    m={m}
                    live={live && live.messageId === m.id ? live : null}
                    following={follow}
                    disabled={busy}
                    onRetry={onRetry}
                    onBranch={onBranch}
                    onSwitch={onSwitch}
                  />
                )}
              </Fragment>
            );
          })}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>
      <div className="mx-auto w-full max-w-[810px] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6">
        <p className="px-2 pb-2 text-center text-[12px] text-muted-foreground">
          {boot?.product ?? "This assistant"} can make mistakes. Check important info.
        </p>
        <Composer onSend={onSend} onStop={onStop} running={busy} autoFocus />
      </div>
    </div>
  );
}

function Versions({ m, onSwitch, disabled }: { m: ChatMessage; onSwitch: (id: string) => void; disabled?: boolean }) {
  const { index, ids } = m.versions;
  if (ids.length < 2) return null;
  return (
    <div className="flex items-center text-[13px] text-muted-foreground">
      <Button
        variant="ghost"
        size="icon-sm"
        className="size-7"
        aria-label="Previous version"
        disabled={disabled || index <= 0}
        onClick={() => onSwitch(ids[index - 1]!)}
      >
        <ChevronLeftIcon />
      </Button>
      <span className="min-w-8 text-center tabular-nums">
        {index + 1}/{ids.length}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        className="size-7"
        aria-label="Next version"
        disabled={disabled || index >= ids.length - 1}
        onClick={() => onSwitch(ids[index + 1]!)}
      >
        <ChevronRightIcon />
      </Button>
    </div>
  );
}

function UserMessage({
  m, disabled, onEdit, onSwitch,
}: {
  m: ChatMessage;
  disabled: boolean;
  onEdit: (m: ChatMessage, text: string) => Promise<boolean>;
  onSwitch: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.content);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing && ref.current) {
      ref.current.focus();
      ref.current.style.height = "auto";
      ref.current.style.height = `${Math.min(ref.current.scrollHeight, 400)}px`;
    }
  }, [editing, draft]);

  return (
    <Message from="user" className="pt-2 pb-0">
      {m.attachments.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {m.attachments.map((a) => (
            <a key={a.id} href={a.url} target="_blank" rel="noreferrer">
              <img src={a.url} alt="Attached image" className="max-h-56 max-w-[min(18rem,70vw)] rounded-2xl border object-cover" />
            </a>
          ))}
        </div>
      )}
      {editing ? (
        <div className="w-full rounded-3xl bg-bubble p-3">
          <textarea
            ref={ref}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
            }}
            aria-label="Edit message"
            className="thin-scroll block w-full resize-none bg-transparent px-1 text-content leading-relaxed outline-none"
          />
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="outline" className="h-8 rounded-full bg-card" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button
              className="h-8 rounded-full"
              disabled={saving || (!draft.trim() && m.attachments.length === 0)}
              onClick={async () => {
                setSaving(true);
                const ok = await onEdit(m, draft);
                setSaving(false);
                if (ok) setEditing(false);
              }}
            >
              Send
            </Button>
          </div>
        </div>
      ) : (
        m.content && (
          <MessageContent>
            <div className="whitespace-pre-wrap break-words">{m.content}</div>
          </MessageContent>
        )
      )}
      {!editing && (
        <MessageActions className="min-h-6">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Edit"
            disabled={disabled}
            onClick={() => {
              setDraft(m.content);
              setEditing(true);
            }}
            className="size-7 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
          >
            <PencilIcon className="size-3.5" />
          </Button>
          <Versions m={m} onSwitch={onSwitch} disabled={disabled} />
        </MessageActions>
      )}
    </Message>
  );
}

// While streaming, a code fence arrives a backtick at a time; until all three are in, the last line
// shows as a stray "`" or "``". Hide that line until it becomes a fence (or something else).
function hidePartialFence(text: string) {
  return text.replace(/(^|\n) {0,3}(`{1,2}|~{1,2})$/, "$1");
}

function AssistantMessage({
  m, live, following, disabled, onRetry, onBranch, onSwitch,
}: {
  m: ChatMessage;
  live: LiveRun | null;
  following: boolean;
  disabled: boolean;
  onRetry: (m: ChatMessage) => void;
  onBranch: (m: ChatMessage) => void;
  onSwitch: (id: string) => void;
}) {
  const fullThinking = live ? live.thinking : m.thinking;
  const fullText = live ? live.text : m.content;
  const thinkingMs = live ? live.thinkingMs : m.thinkingMs;
  const phase = live?.phase ?? (m.status === "streaming" && following ? "waiting" : "ended");
  const status = live ? (live.status === "running" ? "streaming" : live.status) : m.status;
  const error = live?.error ?? m.error;
  const running = !!live && live.status === "running";
  // Smooth streaming: thinking and answer are revealed letter by letter; the answer waits until the
  // thinking above it has been shown.
  const smoothThinking = useSmoothText(fullThinking, running && phase === "thinking");
  const smoothText = useSmoothText(fullText, running, smoothThinking.revealing);
  const thinking = smoothThinking.text;
  const text = smoothText.text;
  const revealing = smoothThinking.revealing || smoothText.revealing;
  const isThinking = phase === "thinking" || smoothThinking.revealing;
  const streaming = status === "streaming" || revealing;
  const allSteps = live ? live.steps : (m.steps ?? []);
  // A step shows once the text before it has been revealed.
  const steps = smoothText.revealing ? allSteps.filter((s) => s.at <= text.length) : allSteps;
  const parts = segments(text, steps);
  const lastText = parts[parts.length - 1] as { kind: "text"; text: string }; // segments() always ends with text
  const lastStart = text.length - lastText.text.length;
  const sources = !live && !streaming ? (m.sources ?? []) : [];
  const thinkingFade = useMemo(() => (smoothThinking.clock ? { clock: smoothThinking.clock, offset: 0 } : null), [smoothThinking.clock]);
  const answerClock = smoothText.clock;
  const fadeAt = (offset: number) => (answerClock ? { clock: answerClock, offset } : null);

  return (
    <Message from="assistant" className="pt-1 pb-3">
      <MessageContent>
        {(thinking || isThinking) && (
          <Reasoning key={m.id} isStreaming={isThinking} durationMs={thinkingMs} defaultOpen={isThinking}>
            <ReasoningTrigger />
            <ReasoningContent fade={thinkingFade}>{thinking}</ReasoningContent>
          </Reasoning>
        )}
        {parts.map((p, i) => {
          if (p.kind === "steps") return <StepList key={`s${p.steps[0]!.id}`} steps={p.steps} />;
          if (p === lastText || !p.text.trim()) return null;
          const offset = parts.slice(0, i).reduce((n, q) => n + (q.kind === "text" ? q.text.length : 0), 0);
          return (
            <MessageResponse key={`t${i}`} fade={fadeAt(offset)}>
              {p.text}
            </MessageResponse>
          );
        })}
        {streaming && !lastText.text.trim() && !isThinking && phase !== "tool" && <div className="pending-dot my-2" aria-label="Writing" />}
        {lastText.text.trim() && (
          <MessageResponse isAnimating={streaming} fade={fadeAt(lastStart)}>
            {streaming ? hidePartialFence(lastText.text) : lastText.text}
          </MessageResponse>
        )}
        {sources.length > 0 && <SourceList sources={sources} />}
        {!revealing && <EndNotes m={m} live={live} status={status} error={error} text={text} />}
      </MessageContent>
      {!streaming && (
        <MessageActions className="-ml-1.5 min-h-7 min-w-0 gap-0.5">
          <Versions m={m} onSwitch={onSwitch} disabled={disabled} />
          <AnswerActions
            m={live ? { ...m, status, thinkingMs, stats: live.stats ?? m.stats, stopReason: live.stopReason ?? m.stopReason } : m}
            disabled={disabled}
            onRetry={onRetry}
            onBranch={onBranch}
          />
        </MessageActions>
      )}
    </Message>
  );
}

/** Notes under an answer (error, length limit, empty, stopped, interrupted), shown once it's revealed. */
function EndNotes({
  m, live, status, error, text,
}: {
  m: ChatMessage;
  live: LiveRun | null;
  status: string;
  error: string | null | undefined;
  text: string;
}) {
  return (
    <>
      {status === "error" && (
        <p className="text-destructive">The reply failed{error ? `: ${error.trim()}${/[.!?]$/.test(error.trim()) ? "" : "."}` : "."} Use Retry below to try again.</p>
      )}
      {status === "done" && !live && m.stopReason === "length" && (
        <p className="text-[13px] text-muted-foreground">
          {text
            ? "Cut off: the reply reached the length limit."
            : "Cut off while thinking: the reply reached the length limit before it could answer. Try a lower effort, or Retry."}
        </p>
      )}
      {status === "done" && !live && !text && m.stopReason !== "length" && (
        <p className="text-[13px] text-muted-foreground">The model finished without an answer.</p>
      )}
      {status === "stopped" && <p className="text-[13px] text-muted-foreground">Stopped</p>}
      {status === "interrupted" && (
        <p className="text-[13px] text-muted-foreground">Interrupted: the server restarted while this reply was being written.</p>
      )}
    </>
  );
}
