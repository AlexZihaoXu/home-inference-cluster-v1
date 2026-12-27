// The chat view: date separators, user bubbles with edit, answers with thinking and tool steps in the
// order they happened ("Thought for 2 s", "Searched: …", "Read: …"; folded into one line once the
// reply is done), Markdown and sources,
// versions ("< 1/2 >"), the row under answers (Retry, Branch in new chat, stats and details), and
// the composer with the disclaimer. A running reply is followed live and survives a refresh.

import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Message, MessageActions, MessageContent } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { Button } from "@/components/ui/button";
import { api, type Attachment, type FileAction, type FileCardInfo, type FileDraft, type ChatMessage, type SearchAnswer, type ChatSummary, type ChatView, type GivenAnswer, type Source, type Step } from "@/lib/api";
import { needsSeparator, separatorLabel } from "@/lib/time";
import { useRun, type LiveRun } from "@/lib/use-run";
import { useSmoothText } from "@/lib/use-smooth-text";
import { useStable } from "@/lib/use-stable";
import { hidePartialFence } from "@/lib/partial-fence";
import { useApp } from "@/state";
import { ChevronLeftIcon, ChevronRightIcon, FolderIcon, PencilIcon } from "lucide-react";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Face } from "./Face";
import { AnswerActions } from "./AnswerActions";
import { Asked, type Asking, AskingContext, answerTo } from "./Asking";
import { Composer } from "./Composer";
import { ImagePreview } from "./ImagePreview";
import { PanelButton } from "./PanelButton";
import { type PhotoSource, PhotosContext } from "./Photos";
import { askedIn, buildTimeline, foldSummary, groupRows, runsOf, type SummaryPart, type TimelineItem } from "@/lib/timeline";
import { IN_CHAT, sharpen } from "@/lib/tiny";
import { cn } from "@/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { FadeSource } from "@/components/FadeBlock";
import type { ReactNode } from "react";
import { CopyMessageButton } from "./CopyCode";
import { LiveStats } from "./LiveStats";
import { BeforeWriting } from "./BeforeWriting";
import { type SourceIds, SourceIdsContext, type SourceMap, SourcesContext, sourceKey } from "./SourceChip";
import { markersToLinks } from "@/lib/citations";
import { type ChatSearch, ChatSearchContext, SearchCard } from "./ChatSearch";
import { RunPictures } from "./PythonStep";
import { StepRun } from "./StepRun";
import { CAP, FOLD, ROW, RowChevron, SourceList, StepLine, SummaryLine } from "./WebSteps";
import { Later } from "./Later";
import { FileCards, type FilesApi } from "@/files/FileCards";
import { ArtifactCards } from "@/artifacts/ArtifactCards";
import { publishedIn } from "@/artifacts/model";
import { FileActions } from "@/files/FileActions";
import { FileChip } from "@/files/FileChip";
import { FileMenu } from "@/files/FileMenu";
import type { About } from "@/files/menu";
import { ChatFiles } from "@/files/browser/ChatFiles";
import { FilesPanel } from "@/files/FilesPanel";
import { UploadPanel } from "@/files/UploadPanel";
import { FileView, type FileViewProps } from "@/files/FileView";
import { atVersion, cardsOf, hasFiles, nameOf, sameTarget, type Target, withSteps } from "@/files/model";
import { InTopBar, PanelHost } from "@/files/panel-host";
import { useIsMobile } from "@/hooks/use-mobile";
import { loadText, saveFile } from "@/files/text";
import type { PhotoSet } from "@/lib/photos";
import { normalizeMath } from "@/lib/math";
import { loadMath, mathRenderer } from "@/lib/math-loader";
import { prefs } from "@/lib/prefs";
import { Answer } from "@/widgets/Answer";
import { mayHaveWidgets, parseAnswer } from "@/widgets/parse";
import { toMarkdown } from "@/widgets/resolve";
import { widgetState, type WidgetState } from "@/widgets/state";
import { valuesToSend } from "@/widgets/values";

/** Load KaTeX first if a reply in the chat has math, so formulas don't show as source and then jump. */
async function mathFor(v: ChatView) {
  if (mathRenderer()) return;
  const has = v.messages.some((m) => m.role === "assistant" && (m.content.includes("<formula") || normalizeMath(m.content).hasMath || normalizeMath(m.thinking).hasMath));
  if (has) await loadMath().catch(() => {});
}

export function ChatPage({ chatId, onChat }: { chatId: string; onChat: (c: ChatSummary | null) => void }) {
  const { effort, navigate, refreshChats, patchChat, askBeforeSearch, askBeforeLocation, notify, chatVersion } = useApp();
  const [view, setView] = useState<ChatView | null>(null);
  const [missing, setMissing] = useState(false);
  /** The run being followed: 0 for none, else its number. */
  const [follow, setFollow] = useState(0);
  const followed = useRef(0);
  /** The file in the panel, and whether the list of all files is open (behind it). */
  const [target, setTarget] = useState<Target | null>(null);
  const [fileList, setFileList] = useState(false);
  const mobile = useIsMobile();
  const loadSeq = useRef(0);
  /** The name this chat just got. A load that began before it was saved doesn't know it, and must not take it away. */
  const named = useRef<string | null>(null);

  const load = useCallback(async () => {
    const n = ++loadSeq.current;
    try {
      const v = await api.getChat(chatId);
      await mathFor(v);
      if (n !== loadSeq.current) return null;
      v.chat.title ??= named.current;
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

  /** The saved reply takes the live one's place, unless the next message is already on its way. */
  const settle = async () => {
    const mine = loadSeq.current + 1;
    await load();
    if (loadSeq.current === mine) reset();
  };

  // A chat opens at its end, at once. Later the view glides there when something is added.
  const [landed, setLanded] = useState<string | null>(null);
  const opened = view?.chat.id;
  useEffect(() => {
    if (!opened) return;
    const t = setTimeout(() => setLanded(opened), 600);
    return () => clearTimeout(t);
  }, [opened]);

  const { live, reset, running } = useRun(chatId, follow, {
    onEnd: () => void settle(),
    onClosed: (n, ended) => {
      const over = () => setFollow((f) => (f === n ? 0 : f));
      if (ended) over();
      else void settle().then(over);
      void refreshChats();
    },
    onTitle: (title) => {
      named.current = title;
      patchChat(chatId, { title });
      setView((v) => (v ? { ...v, chat: { ...v.chat, title } } : v));
      onChat(view ? { ...view.chat, title } : null);
    },
  });

  useEffect(() => {
    named.current = null;
    setView(null);
    setMissing(false);
    setTarget(null);
    setFileList(false);
    reset();
    setFollow(0);
    void load().then((v) => {
      if (v?.run) setFollow(++followed.current);
    });
  }, [chatId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (chatVersion > 0) void load();
  }, [chatVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const afterStart = async () => {
    await load();
    reset();
    setFollow(++followed.current);
    void refreshChats();
  };

  // The page renders again with every new letter of a running reply; the messages and the composer don't, as long as
  // what they get stays the same. So their handlers are stable.
  const onSend = useStable(async (text: string, attachments: string[]) => {
    if (!view) return false;
    const last = view.messages[view.messages.length - 1];
    try {
      await api.send(chatId, { text, attachments, parentId: last?.id ?? null, effort, widgets: prefs().widgets, widgetValues: valuesToSend(view.messages, view.chat.incognito) });
      await afterStart();
      return true;
    } catch (err) {
      notify((err as Error).message);
      return false;
    }
  });

  const onEdit = useStable(async (m: ChatMessage, text: string) => {
    if (!view) return false;
    const before = view.messages.slice(0, view.messages.findIndex((x) => x.id === m.id));
    try {
      await api.send(chatId, { text, attachments: [], parentId: m.parentId, effort, edit: true, copyAttachmentsFrom: m.id, widgets: prefs().widgets, widgetValues: valuesToSend(before, view.chat.incognito) });
      await afterStart();
      return true;
    } catch (err) {
      notify((err as Error).message);
      return false;
    }
  });

  const onRetry = useStable(async (m: ChatMessage) => {
    try {
      await api.retry(chatId, m.id, effort, prefs().widgets);
      await afterStart();
    } catch (err) {
      notify((err as Error).message);
    }
  });

  const onSwitch = useStable(async (id: string) => {
    try {
      const v = await api.switchVersion(chatId, id);
      await mathFor(v);
      setView(v);
    } catch (err) {
      notify((err as Error).message);
    }
  });

  const onBranch = useStable(async (m: ChatMessage) => {
    try {
      const { chat } = await api.branch(chatId, m.id);
      await refreshChats();
      navigate(`/c/${chat.id}`);
    } catch (err) {
      notify((err as Error).message);
    }
  });

  const onStop = useStable(() => {
    api.stop(chatId).catch((err: Error) => notify(err.message));
  });

  const searchAllowed = view?.chat.searchAllowed === true;
  const answerSearch = useStable(async (question: string, a: SearchAnswer) => {
    try {
      await api.answerSearch(chatId, question, a);
      if (a !== "chat") return;
      patchChat(chatId, { searchAllowed: true });
      setView((v) => (v ? { ...v, chat: { ...v.chat, searchAllowed: true } } : v));
      onChat(view ? { ...view.chat, searchAllowed: true } : null);
    } catch (err) {
      notify((err as Error).message);
      void load(); // it was answered elsewhere, or it's over
      throw err;
    }
  });
  const search = useMemo<ChatSearch>(
    () => ({ allowed: searchAllowed, answer: answerSearch, askAgain: () => void askBeforeSearch({ id: chatId }), openChat: (id) => navigate(`/c/${id}`) }),
    [searchAllowed, answerSearch, askBeforeSearch, chatId, navigate],
  );

  const giveAnswer = useStable(async (reply: ChatMessage, answer: GivenAnswer, text: string, other: boolean) => {
    if (!view) return false;
    const before = view.messages.slice(0, view.messages.findIndex((x) => x.id === reply.id) + 1);
    try {
      await api.send(chatId, { text, attachments: [], parentId: reply.id, effort, ...(other ? { edit: true } : {}), answer, widgets: prefs().widgets, widgetValues: valuesToSend(before, view.chat.incognito) });
      await afterStart();
      return true;
    } catch (err) {
      // Another page of the chat was quicker: nothing to say.
      if ((err as { status?: number }).status !== 409) notify((err as Error).message);
      else await load();
      return false;
    }
  });
  const locationAllowed = view?.chat.locationAllowed ?? null;
  const asking = useMemo<Asking>(() => ({ allowed: locationAllowed, give: giveAnswer, askAgain: () => void askBeforeLocation({ id: chatId }) }), [locationAllowed, giveAnswer, askBeforeLocation, chatId]);

  // A widget's follow-up button: the same as typing its question.
  const ask = useStable((text: string) => void onSend(text, []));

  const busy = running;
  // Source numbers of the whole chat path: a reply may cite a page found in an earlier one.
  const chatIds = useMemo(() => numberedSources(view?.messages ?? []), [view?.messages]);

  // The chat's files, with what the running reply has done so far.
  const liveSteps = live?.steps;
  const files = useMemo(() => withSteps(view?.files ?? [], liveSteps ?? []), [view?.files, liveSteps]);
  const drafts = live?.drafts ?? NO_DRAFTS;
  // On another branch the file, or that version of it, may not be there.
  const file = target ? (files.find((f) => f.path === target.path) ?? null) : null;
  const draft = target ? (drafts.find((d) => d.path === target.path) ?? null) : null;
  const shown = !view || !target || (!file && !draft) ? null
    : target.id !== null && !file?.history.some((h) => h.id === target.id) ? { path: target.path, id: null } : target;
  const fileAction = useStable(async (action: FileAction, path: string, more: { id?: string; to?: string } = {}) => {
    const last = view?.messages[view.messages.length - 1];
    if (!last) return false;
    try {
      const v = await api.fileAction(chatId, { action, path, ...more, messageId: last.id });
      setView(v);
      if (action === "delete" || action === "remove") setTarget((t) => (t && (t.path === path || t.path.startsWith(`${path}/`)) ? null : t));
      // The file in the panel goes along.
      const to = more.to;
      if (action === "move" && to) setTarget((t) => (t && (t.path === path || t.path.startsWith(`${path}/`)) ? { ...t, path: to + t.path.slice(path.length) } : t));
      return true;
    } catch (err) {
      notify((err as Error).message);
      void load(); // the chat went on elsewhere, or the question was answered there
      return false;
    }
  });
  const toggle = useStable((t: Target) => setTarget(sameTarget(t, shown) ? null : t));
  const closePanel = () => {
    setTarget(null);
    setFileList(false);
  };
  const folders = view?.folders ?? NO_FOLDERS;
  const filesApi = useMemo<FilesApi>(() => ({
    files, folders, shown, toggle,
    download: (id) => {
      const file = files.find((f) => f.id === id || f.history.some((h) => h.id === id));
      const path = file?.path;
      const upload = file && atVersion(file, id).upload;
      if (upload) return void window.location.assign(`/api/attachments/${upload.id}?save`);
      loadText(chatId, id).then((text) => saveFile(nameOf(path ?? "file.txt"), text), (err: Error) => notify(err.message));
    },
    answer: (path, ask, action) => fileAction(action, path, { id: ask }),
    restore: (path, version) => fileAction("restore", path, { id: version }),
    move: (path, to) => fileAction("move", path, { to }),
    remove: (path) => fileAction("remove", path),
    makeFolder: (path) => fileAction("folder", path),
  }), [files, folders, shown, toggle, fileAction, chatId, notify]);
  const there = files.filter((f) => !f.deleted);
  const some = !!view && hasFiles(there, folders);
  const panelOpen = !!shown || (fileList && some);
  // While the panel closes it goes on showing what it showed.
  const listed = useRef(false), below = useRef(false);
  if (panelOpen) {
    listed.current = !shown;
    below.current = fileList;
  }
  const inPanel = useRef<Pick<FileViewProps, "target" | "file" | "draft"> | null>(null);
  if (shown) inPanel.current = { target: shown, file, draft };

  const fileOf = (it: Pick<FileViewProps, "target" | "file" | "draft">, compact: boolean) => {
    const onList = () => {
      setTarget(null);
      setFileList(true);
    };
    // On a phone, a file opened from the list goes back to it.
    const onClose = compact && fileList ? () => setTarget(null) : closePanel;
    const file = it.file && atVersion(it.file, it.target.id);
    return file?.upload && !it.draft ? (
      <UploadPanel key={`${chatId}/${file.upload.id}`} file={file} target={it.target} compact={compact} busy={busy} onTarget={setTarget} onRestore={filesApi.restore} onClose={onClose} onList={onList} />
    ) : (
      <FileView
        key={`${chatId}/${it.target.path}`}
        chatId={chatId}
        incognito={view?.chat.incognito ?? false}
        {...it}
        file={file}
        compact={compact}
        busy={busy}
        onTarget={setTarget}
        onRestore={filesApi.restore}
        onClose={onClose}
        onList={onList}
      />
    );
  };

  if (missing) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <Face mood="sad" className="mb-2 size-[84px]" />
        <p className="text-15">This chat doesn't exist, or it was an incognito chat that expired.</p>
        <Button className="rounded-full" onClick={() => navigate("/", true)}>
          New chat
        </Button>
      </div>
    );
  }

  return (
    <ChatSearchContext.Provider value={search}>
    <AskingContext.Provider value={asking}>
    <FileActions chatId={chatId} incognito={view?.chat.incognito ?? false} api={filesApi} folders={folders} busy={busy}>
    <div className="flex min-h-0 flex-1 flex-col">
      <Conversation resize={landed === chatId ? "smooth" : "instant"}>
        <ConversationContent scrollClassName="thin-scroll" className="mx-auto w-full max-w-[810px] gap-0 px-4 pt-[calc(var(--head)+1.25rem)] pb-10 md:px-6 md:pt-6">
          {view?.messages.map((m, i) => {
            const prev = i > 0 ? view.messages[i - 1]! : null;
            // An answer to the model's question is drawn with the question.
            if (m.role === "user" && prev && answerTo(askedIn(prev.steps ?? []).question?.step, m)) return null;
            const sep = m.role === "user" && needsSeparator(prev?.createdAt ?? null, m.createdAt);
            return (
              <Fragment key={m.id}>
                {sep && (
                  <div className="py-3 text-center text-13 text-muted-foreground">{separatorLabel(m.createdAt)}</div>
                )}
                <Later far={i < view.messages.length - NEAR} text={m.content}>
                  {m.role === "user" ? (
                    <UserMessage m={m} disabled={busy} onEdit={onEdit} onSwitch={onSwitch} files={filesApi} />
                  ) : (
                    <AssistantMessage
                      m={m}
                      chatId={chatId}
                      chatIds={chatIds}
                      live={live && live.messageId === m.id ? live : null}
                      following={follow > 0}
                      last={i === view.messages.length - 1}
                      next={view.messages[i + 1] ?? null}
                      disabled={busy}
                      onRetry={onRetry}
                      onBranch={onBranch}
                      onSwitch={onSwitch}
                      widgets={widgetState(m.id, view.chat.incognito)}
                      ask={busy ? null : ask}
                      files={filesApi}
                    />
                  )}
                </Later>
              </Fragment>
            );
          })}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>
      <div className="mx-auto w-full max-w-[810px] px-2 pb-[max(0.5rem,var(--home))] md:pb-3 md:px-6">
        <p className="beside-writing px-2 pb-2 text-center text-12 text-muted-foreground">AI can make mistakes. Check important info.</p>
        <Composer onSend={onSend} onStop={onStop} running={busy} autoFocus />
      </div>
      <InTopBar>
        <PanelButton
          label="Files" there={some} open={panelOpen} mark={there.length} of={there.length === 1 ? "file" : "files"}
          // On a phone it covers the page, so it isn't a panel at the right, and a single file opens at once.
          icon={mobile ? <FolderIcon className="size-[18px] shrink-0" aria-hidden /> : undefined}
          onClick={() => (panelOpen ? closePanel() : mobile && there.length === 1 ? filesApi.toggle({ path: there[0]!.path, id: null }) : setFileList(true))}
          onList={() => setFileList(true)}
        />
      </InTopBar>
      <PanelHost open={panelOpen} label={shown ? nameOf(shown.path) : "Files"} onClose={closePanel}>
        {(compact, phone) => {
          const it = listed.current ? null : inPanel.current;
          const open = it && fileOf(it, compact);
          if (phone) return <ChatFiles chatId={chatId} api={filesApi} folders={folders} busy={busy} listed={below.current} file={open && { label: nameOf(it.target.path), node: open, show: () => setTarget(it.target) }} onList={() => setTarget(null)} onClose={closePanel} />;
          return open ?? <FilesPanel chatId={chatId} api={filesApi} folders={folders} compact={compact} busy={busy} onClose={closePanel} />;
        }}
      </PanelHost>
    </div>
    </FileActions>
    </AskingContext.Provider>
    </ChatSearchContext.Provider>
  );
}

/** The last messages of a chat are drawn at once when it's opened; those before them a bit later. */
const NEAR = 6;
const NO_DRAFTS: FileDraft[] = [];
const NO_STEPS: Step[] = [];
const NO_CARDS: FileCardInfo[] = [];
const NO_FOLDERS: string[] = [];
const OFFLINE = "The model is offline";

function Versions({ m, onSwitch, disabled }: { m: ChatMessage; onSwitch: (id: string) => void; disabled?: boolean }) {
  const { index, ids } = m.versions;
  if (ids.length < 2) return null;
  return (
    <div className="flex items-center text-13 text-muted-foreground">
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

const UserMessage = memo(function UserMessage({
  m, disabled, onEdit, onSwitch, files,
}: {
  m: ChatMessage;
  files: FilesApi;
  disabled: boolean;
  onEdit: (m: ChatMessage, text: string) => Promise<boolean>;
  onSwitch: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.content);
  const [preview, setPreview] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const pictures = m.attachments.filter((a) => a.mime.startsWith("image/"));
  const others = m.attachments.filter((a) => !a.mime.startsWith("image/"));
  /** Where it is by now among the files: it can have been moved, or deleted. */
  const fileOf = (a: Attachment) => files.files.find((f) => f.upload?.id === a.id && f.id === a.id && !f.deleted);
  const aboutSent = (a: Attachment): About => {
    const file = fileOf(a);
    return file ? { kind: "file", file } : { kind: "sent", id: a.id, picture: a.mime.startsWith("image/") };
  };

  useEffect(() => {
    if (editing && ref.current) {
      ref.current.focus({ preventScroll: true });
      ref.current.style.height = "auto";
      ref.current.style.height = `${Math.min(ref.current.scrollHeight, 400)}px`;
    }
  }, [editing, draft]);

  return (
    <Message from="user" className="pt-2 pb-0">
      {pictures.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {pictures.map((a, i) => (
            <FileMenu key={a.id} about={aboutSent(a)} open={false} onOpen={() => setPreview(i)}>
              <button
                type="button"
                aria-label="Show the image large"
                onClick={() => setPreview(i)}
                className="has-menu rounded-2xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:ring-[3px] data-[state=open]:ring-ring/50"
              >
                <img src={a.url} alt="Attached image" onLoad={(e) => sharpen(e.currentTarget, IN_CHAT)} className="max-h-56 max-w-[min(18rem,70vw)] rounded-2xl border object-cover" />
              </button>
            </FileMenu>
          ))}
          <ImagePreview images={pictures.map((a) => ({ src: a.url, alt: "Attached image", save: `${a.url}?save` }))} at={preview} onAt={setPreview} />
        </div>
      )}
      {others.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {others.map((a) => {
            const now = fileOf(a);
            const target = now && { path: now.path, id: null };
            const open = !!target && sameTarget(files.shown, target);
            const toggle = target && (() => files.toggle(target));
            return <FileMenu key={a.id} about={aboutSent(a)} open={toggle ? open : null} onOpen={toggle}><FileChip path={now?.path ?? a.path ?? "file"} size={a.size ?? 0} upload={a.upload} open={open} onOpen={toggle} /></FileMenu>;
          })}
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
            className="thin-scroll block w-full resize-none bg-transparent px-1 text-content leading-(--answer-leading) outline-none"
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
          {m.content && (
            <CopyMessageButton
              text={m.content}
              side="bottom"
              iconClassName="size-3.5"
              className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 data-[state=delayed-open]:opacity-100 data-[state=instant-open]:opacity-100 [@media(hover:none)]:opacity-100"
            />
          )}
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
});

const AssistantMessage = memo(function AssistantMessage({
  m, chatId, chatIds, live, following, last, next, disabled, onRetry, onBranch, onSwitch, widgets, ask, files,
}: {
  m: ChatMessage;
  chatId: string;
  chatIds: ReadonlyMap<string, Source>;
  live: LiveRun | null;
  following: boolean;
  /** The last message of the chat. */
  last: boolean;
  /** The message after it. */
  next: ChatMessage | null;
  disabled: boolean;
  onRetry: (m: ChatMessage) => void;
  onBranch: (m: ChatMessage) => void;
  onSwitch: (id: string) => void;
  widgets: WidgetState;
  ask: ((text: string) => void) | null;
  files: FilesApi;
}) {
  const fullThinking = live ? live.thinking : m.thinking;
  const fullText = live ? live.text : m.content;
  const thinkingMs = live ? live.thinkingMs : m.thinkingMs;
  const phase = live?.phase ?? (m.status === "streaming" && following ? "waiting" : "ended");
  const status = live ? (live.status === "running" ? "streaming" : live.status) : m.status;
  const error = live?.error ?? m.error;
  const running = !!live && live.status === "running";
  const stepList = live ? live.steps : (m.steps ?? NO_STEPS);
  const { steps: allSteps, question, writing } = useMemo(() => askedIn(stepList), [stepList]);
  const roundList = live ? live.rounds : m.rounds;
  const rounds = roundList && roundList.length ? roundList : null;

  // Smooth streaming: thinking and text are revealed letter by letter, in the order they happened:
  // a round's thinking waits until the text of the round before it has been shown, and a round's
  // text until its thinking has been shown.
  const shownText = useRef(0);
  let thinkLimit = Infinity;
  if (rounds) {
    for (let k = 1; k < rounds.length; k++) {
      if (shownText.current < rounds[k]!.textAt) {
        thinkLimit = rounds[k]!.thinkingAt;
        break;
      }
    }
  }
  const smoothThinking = useSmoothText(fullThinking, running && phase === "thinking", false, thinkLimit);
  let textLimit = Infinity;
  if (rounds) {
    for (let k = 0; k < rounds.length; k++) {
      const end = rounds[k + 1]?.thinkingAt ?? fullThinking.length;
      if (smoothThinking.text.length < end) {
        textLimit = rounds[k]!.textAt;
        break;
      }
    }
  }
  const smoothText = useSmoothText(fullText, running, !rounds && smoothThinking.revealing, textLimit);
  const thinking = smoothThinking.text;
  const text = smoothText.text;
  shownText.current = text.length;
  const revealing = smoothThinking.revealing || smoothText.revealing;
  const streaming = status === "streaming" || revealing;

  const lastRound = rounds ? rounds[rounds.length - 1] : null;
  const thinkingNow = running && phase === "thinking" && (!lastRound || thinkLimit > lastRound.thinkingAt);
  const { items, answer } = buildTimeline({ thinking, text, fullThinking: fullThinking.length, steps: allSteps, rounds, thinkingMs, thinkingNow });
  const lastIndex = rounds ? rounds.length - 1 : 0;
  // A thinking block streams while its round's thinking is still arriving or being revealed.
  const thinkingActive = (it: Extract<TimelineItem, { kind: "thinking" }>) =>
    thinking.length < it.end || (running && phase === "thinking" && it.round === lastIndex);
  // Its turn is over for now, and all that was written is shown.
  const waits = running && live.waiting && !revealing;
  // Its first tokens are still to come: the model reads the chat.
  const reads = running && !live.waiting && phase === "waiting";
  const anyThinking = items.some((it) => it.kind === "thinking" && thinkingActive(it));
  const dot = streaming && !answer.text.trim() && !anyThinking && phase !== "tool";
  // A step that nothing came after yet.
  const end = streaming && !answer.text.trim() ? items.at(-1) : undefined;
  const newest = end?.kind === "steps" ? end.steps.at(-1)!.id : null;
  // Done and fully shown: what came before the answer folds into one line, if tools were used.
  const folded = !streaming && allSteps.length > 0;
  const summary = foldSummary({ thought: items.some((it) => it.kind === "thinking"), thinkingMs, steps: allSteps });
  const sources = !live && !streaming ? (m.sources ?? []) : [];
  const sourceMap = useMemo(() => sourcesOf(m.sources, allSteps), [m.sources, allSteps]);
  // Numbers this reply cites: its own pages first (also while it runs), then earlier ones in the chat.
  const byId = useMemo<SourceIds>(() => {
    const own = numberedSources([{ steps: allSteps, sources: m.sources }]);
    return (id) => own.get(id) ?? chatIds.get(id);
  }, [allSteps, m.sources, chatIds]);
  const latePhotos = useRef(new Map<string, PhotoSet["items"]>());
  const photos = useMemo<PhotoSource>(
    () => ({ chatId, messageId: m.id, saved: m.photos ?? [], found: (s) => latePhotos.current.set(s.query, s.items) }),
    [chatId, m.id, m.photos],
  );
  // Copied: citations as links, widgets as plain text with their current values, not their tags.
  const toCopy = () => markersToLinks(mayHaveWidgets(answer.text) ? toMarkdown(parseAnswer(answer.text, true), widgets, (q) => latePhotos.current.get(q) ?? photos.saved.find((s) => s.query === q)?.items ?? []) : answer.text, byId);
  // Seen while it was written: its file cards fade in. The saved ones replace the live ones in place.
  const wasLive = useRef(false);
  if (live) wasLive.current = true;
  // A file as it was published is the artifact's card, not a second one.
  const published = publishedIn(allSteps);
  const made = live ? cardsOf(allSteps) : (m.files ?? NO_CARDS);
  const cards = published.length ? made.filter((c) => !published.some((p) => p.file === c.id)) : made;
  const thinkingClock = smoothThinking.clock;
  const textClock = smoothText.clock;
  const thinkingFade = useMemo(() => new Map<number, FadeSource>(), [thinkingClock]);
  const fadeFor = (clock: typeof thinkingClock, offset: number, cache: Map<number, FadeSource>): FadeSource | null => {
    if (!clock) return null;
    let f = cache.get(offset);
    if (!f) cache.set(offset, (f = { clock, offset }));
    return f;
  };
  const textFade = useMemo(() => new Map<number, FadeSource>(), [textClock]);

  return (
    <Message from="assistant" className="pt-1 pb-3">
      <SourcesContext.Provider value={sourceMap}>
      <SourceIdsContext.Provider value={byId}>
      <PhotosContext.Provider value={photos}>
      <MessageContent className="relative">
        {items.length > 0 && (
          <ReplySteps folded={folded} summary={summary} className={answer.text.trim() || streaming || question ? "mb-3" : "mb-1"}>
            {runsOf(groupRows(items)).map((run) => {
              const groups = run.groups.map((g) => (
                <div key={g.key} className="flex min-w-0 flex-col gap-0.5">
                  {g.rows.map((r) => {
                    if (r.type === "step") return <StepLine key={r.step.id} step={r.step} live={!!live} newest={r.step.id === newest} />;
                    const it = r.item;
                    if (it.kind === "thinking") {
                      const active = thinkingActive(it);
                      return (
                        <Reasoning key={`${m.id}-${it.key}`} isStreaming={active} durationMs={it.ms} defaultOpen={active}>
                          <ReasoningTrigger />
                          <ReasoningContent fade={fadeFor(thinkingClock, it.offset, thinkingFade)}>{it.text}</ReasoningContent>
                        </Reasoning>
                      );
                    }
                    return (
                      <div key={it.key} className={cn("min-w-0 transition-colors", folded && "text-muted-foreground")}>
                        <Answer text={it.text} streaming={false} fade={fadeFor(textClock, it.offset, textFade)} state={widgets} ask={ask} />
                      </div>
                    );
                  })}
                </div>
              ));
              return run.steps ? <StepRun key={run.key} steps={run.steps} grows={run.steps.at(-1)!.id === newest}>{groups}</StepRun> : groups;
            })}
          </ReplySteps>
        )}
        <SearchCard steps={live?.steps ?? NO_STEPS} />
        <RunPictures steps={allSteps} live={wasLive.current} className={answer.text.trim() || streaming || question ? "mb-3" : "mb-1"} />
        {dot && (
          <div className="relative my-2">
            <div className="pending-dot" data-hides={waits || reads || undefined} aria-label="Writing" />
            <BeforeWriting state={waits ? "waits" : reads ? "reads" : null} ahead={live?.ahead ?? null} />
          </div>
        )}
        {answer.text.trim() && (
          <Answer
            text={streaming ? hidePartialFence(answer.text) : answer.text}
            streaming={streaming}
            fade={fadeFor(textClock, answer.offset, textFade)}
            state={widgets}
            ask={ask}
          />
        )}
        {sources.length > 0 && <SourceList sources={sources} />}
        {writing && !revealing && <StepLine step={writing} live />}
        {question && !streaming && (
          <Asked
            reply={m} step={question.step} view={question.view} next={next} seen={wasLive.current} disabled={disabled}
            versions={next && <Versions m={next} onSwitch={onSwitch} disabled={disabled} />}
          />
        )}
        <FileCards cards={cards} drafts={live?.drafts ?? NO_DRAFTS} live={wasLive.current} busy={disabled} api={files} />
        <ArtifactCards cards={published} live={wasLive.current} />
        {!revealing && !question && <EndNotes m={m} live={live} status={status} error={error} text={text} />}
      </MessageContent>
      </PhotosContext.Provider>
      </SourceIdsContext.Provider>
      </SourcesContext.Provider>
      {streaming && <LiveStats run={live} waits={waits && !dot} />}
      {!streaming && (
        <MessageActions className={cn("-ml-1.5 min-h-7 min-w-0 gap-0.5", wasLive.current && "live-stats-done")}>
          <Versions m={m} onSwitch={onSwitch} disabled={disabled} />
          <AnswerActions
            answer={answer.text}
            toCopy={toCopy}
            m={live ? { ...m, status, thinkingMs, stats: live.stats ?? m.stats, stopReason: live.stopReason ?? m.stopReason } : m}
            disabled={disabled}
            last={last}
            onRetry={onRetry}
            onBranch={onBranch}
          />
        </MessageActions>
      )}
    </Message>
  );
});

/** Everything with a number ("S3") in these messages' steps and sources, by number. */
function numberedSources(messages: ReadonlyArray<Pick<ChatMessage, "steps" | "sources">>): Map<string, Source> {
  const out = new Map<string, Source>();
  const put = (id: string | undefined, s: Source) => {
    if (id && !out.has(id)) out.set(id, { ...s, id });
  };
  for (const m of messages) {
    for (const s of m.sources ?? []) put(s.id, s);
    for (const st of m.steps ?? []) {
      const v = st.view;
      if (v?.kind === "search" && !v.error) for (const r of v.results) put(r.id, r);
      else if (v?.kind === "page" && !v.error) put(v.id, { title: v.title || v.finalUrl || v.url, url: v.finalUrl ?? v.url });
    }
  }
  return out;
}

/**
 * The reply's sources by URL, for the source chips: the saved list once the reply is done, and while it runs
 * the search results and pages read so far (so a link turns into a chip as it streams).
 */
function sourcesOf(saved: Source[] | undefined, steps: Step[]): SourceMap {
  const map = new Map<string, Source>();
  for (const s of saved ?? []) map.set(sourceKey(s.url), s);
  // Once saved, only the reply's own sources: raw results can hold the same page twice (tracking queries).
  if (map.size > 0) return map;
  for (const st of steps) {
    const v = st.view;
    if (v?.kind === "search" && !v.error) {
      for (const r of v.results) if (!map.has(sourceKey(r.url))) map.set(sourceKey(r.url), r);
    } else if (v?.kind === "page" && !v.error && !map.has(sourceKey(v.url))) {
      map.set(sourceKey(v.url), { title: v.title, url: v.url });
    }
  }
  return map;
}

/**
 * Thinking, text between rounds and tool steps, in order. While the reply runs they show as they
 * come; once it's done (and used tools) they fold into one line that opens to the same list. A reply
 * seen live folds with a short height animation; one loaded from history starts folded.
 */
function ReplySteps({ folded, summary, className, children }: { folded: boolean; summary: SummaryPart[]; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(!folded);
  const wasFolded = useRef(folded);
  useEffect(() => {
    if (folded && !wasFolded.current) setOpen(false);
    wasFolded.current = folded;
  }, [folded]);
  return (
    <Collapsible open={folded ? open : true} onOpenChange={setOpen} className={cn("not-prose min-w-0", className)}>
      {folded && (
        <CollapsibleTrigger className={ROW}>
          <SummaryLine parts={summary} />
          <RowChevron />
        </CollapsibleTrigger>
      )}
      <CollapsibleContent className={FOLD}>
        {/* Groups of rows, 10.5 px apart (2 px inside a group). Folded into the summary, the opened list
            sits under it with a line down its left side, like an opened thought, and has the height cap.
            Same elements folded or not, so nothing remounts when the reply folds. */}
        <div className={cn(folded && ["pt-1.5", CAP])}>
          <div className={cn("flex min-w-0 flex-col gap-3", folded && "ml-[7px] border-l-2 border-border pl-4")}>{children}</div>
        </div>
      </CollapsibleContent>
    </Collapsible>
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
      {status === "error" && error?.startsWith("Cut off:") && <p className="text-13 text-muted-foreground">{error} Use Retry below to write it again.</p>}
      {/* The server's own words for a node that can't be reached (llm.ts, NODE_OFFLINE). */}
      {status === "error" && error?.startsWith(OFFLINE) && <p className="text-13 text-muted-foreground">{error}</p>}
      {status === "error" && !error?.startsWith("Cut off:") && !error?.startsWith(OFFLINE) && (
        <p className="text-destructive">The reply failed{error ? `: ${error.trim()}${/[.!?]$/.test(error.trim()) ? "" : "."}` : "."} Use Retry below to try again.</p>
      )}
      {status === "done" && !live && m.stopReason === "length" && (
        <p className="text-13 text-muted-foreground">
          {text
            ? "Cut off: the reply reached the length limit."
            : "Cut off while thinking: the reply reached the length limit before it could answer. Try a lower effort, or Retry."}
        </p>
      )}
      {status === "done" && !live && !text && m.stopReason !== "length" && !m.files?.length && (
        <p className="text-13 text-muted-foreground">The model finished without an answer.</p>
      )}
      {status === "stopped" && <p className="text-13 text-muted-foreground">Stopped</p>}
      {status === "interrupted" && (
        <p className="text-13 text-muted-foreground">Interrupted: the server restarted while this reply was being written.</p>
      )}
    </>
  );
}
