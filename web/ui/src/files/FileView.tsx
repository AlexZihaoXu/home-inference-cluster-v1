// A file in the panel (INF-6): its bar (Preview or Code, name, versions, reload, copy, download, close) and
// the file itself. A page runs in the sandboxed frame, a document is set like an answer, a drawing is an image,
// anything else is code. While the model writes the file, its text runs along.

import { MessageResponse } from "@/components/ai-elements/message";
import { useCopy } from "@/components/CopyCode";
import { ScrollFade } from "@/components/ScrollFade";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { FileDraft, FileInfo } from "@/lib/api";
import { separatorLabel } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useSharing, type Sharing } from "@/share/use-share";
import { SandboxFrame, useRunGuard } from "@/widgets/SandboxFrame";
import { pageState } from "@/widgets/state";
import { ArrowLeftIcon, CheckIcon, ChevronDownIcon, CodeXmlIcon, CopyIcon, DownloadIcon, EllipsisIcon, EyeIcon, LibraryIcon, type LucideIcon, RotateCwIcon, Share2Icon, XIcon } from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { Changes } from "./Changes";
import { useFileActions } from "./FileActions";
import { LiveCode } from "./LiveCode";
import { hasPreview, kindOf, langOf, linesLabel, nameOf, type Target, under } from "./model";
import { LABELS } from "./menu";
import { keepText, saveFile, useFileText } from "./text";
import "./files.css";

export interface FileViewProps {
  chatId: string;
  incognito: boolean;
  target: Target;
  file: FileInfo | null;
  /** It's being written right now. */
  draft: FileDraft | null;
  compact: boolean;
  /** A reply is being written: nothing can be restored now. */
  busy: boolean;
  onTarget: (t: Target) => void;
  onRestore: (path: string, version: string) => Promise<boolean>;
  onClose: () => void;
  /** Back to the list of all files. (On a phone the arrow does that.) */
  onList?: () => void;
}

export const ToList = ({ onList, label = "All files" }: { onList?: () => void; label?: string }) => (onList ? <Tool label={label} onClick={onList}><ArrowLeftIcon className="size-4" /></Tool> : null);

export function FileView({ chatId, incognito, target, file, draft, compact, busy, onTarget, onRestore, onClose, onList }: FileViewProps) {
  const { path } = target;
  const actions = useFileActions();
  const preview = hasPreview(path);
  const [code, setCode] = useState(!preview);
  const [reloads, setReloads] = useState(0);
  // An older version stays on screen while the file changes; the current one follows.
  const writing = target.id === null && draft?.name === "write" ? draft : null;
  const last = useRef<string | null>(null);
  if (writing) {
    last.current = writing.text;
    if (preview && code) setCode(false); // done: the preview
  } else if (last.current !== null && !draft && file) {
    // What was just written is what the file holds now, so there's nothing to load.
    if (new TextEncoder().encode(last.current).length === file.size) keepText(file.id, last.current);
    last.current = null;
  }
  const id = target.id ?? file?.id ?? null;
  const { loaded, error, retry } = useFileText(chatId, id);
  const text = loaded?.text ?? null;
  const asCode = !!writing || code || !preview;
  const at = file && id ? file.history.findIndex((h) => h.id === id) + 1 : 0;
  const old = !!file && target.id !== null && target.id !== file.id && at > 0;
  const bar = old || !!file?.deleted;
  const name = nameOf(path);
  const title = draft?.title ?? file?.title;
  const state = draft && target.id === null ? `${draft.name === "edit" ? "Editing" : "Writing"}${draft.lines ? `, ${linesLabel(draft.lines)}` : draft.added || draft.removed ? "" : "…"}` : null;
  const canReload = kindOf(path) === "page" && !asCode;
  const versions = !!file && file.versions && file.history.length > 1 && !state;
  const share = useSharing({ chatId, path, name: title || name, file: state ? null : id, old, deleted: !!file?.deleted, incognito });
  const canSave = !!actions && !incognito && !!file && !file.upload && !file.deleted && !state && !!id;
  const viewSwitch = preview && <ViewSwitch code={asCode} disabled={!!writing} compact={compact} onCode={setCode} />;

  return (
    <div className="file-view" data-compact={compact || undefined}>
      <header className="file-head">
        {compact ? <Tool label="Back" big onClick={onClose}><ArrowLeftIcon className="size-5" /></Tool> : <><ToList onList={onList} />{viewSwitch}</>}
        <div className="file-name">
          <span className="file-name-title" title={path}>{title || name}</span>
          {title && !compact && <Fits>{name}</Fits>}
          {state ? <><span className="file-name-line shimmer-text" role="status">{state}</span><Changes added={draft?.added} removed={draft?.removed} className="file-name-line" /></>
            : versions ? <VersionMenu file={file} at={at} compact={compact} onPick={(v) => onTarget({ path, id: v === file.id ? null : v })} />
            : compact && <span className="file-name-line">{under(path, title)}</span>}
        </div>
        {compact ? (
          <>
            {viewSwitch}
            <More text={text} name={name} reload={canReload ? () => setReloads((n) => n + 1) : null} share={share} items={canSave ? [{ label: LABELS.artifact, Icon: LibraryIcon, onSelect: () => actions!.start({ what: "artifact", file, version: id! }) }] : undefined} />
          </>
        ) : (
          <>
            {canReload && <Tool label="Start again" onClick={() => setReloads((n) => n + 1)}><RotateCwIcon className="size-4" /></Tool>}
            <CopyTool text={text} />
            <Tool label="Download" disabled={text === null || !!writing} onClick={() => text !== null && void saveFile(name, text)}><DownloadIcon className="size-4" /></Tool>
            {share && <Tool label={share.on ? "Shared" : "Share"} disabled={share.disabled} onClick={share.open}><ShareMark on={share.on} /></Tool>}
            <Tool label="Close" onClick={onClose}><XIcon className="size-[18px]" /></Tool>
          </>
        )}
      </header>
      <div className="file-bar" data-open={bar} inert={!bar}>
        <div>
          <OldBar file={file} at={at} deleted={!!file?.deleted} busy={busy} onLatest={() => onTarget({ path, id: null })}
            onRestore={async () => { if (file && id && (await onRestore(path, id))) onTarget({ path, id: null }); }} />
        </div>
      </div>
      {share?.window}
      <div className="file-body">
        {writing ? <LiveCode text={writing.text} language={langOf(path)} />
          : error ? (
            <div className="file-note">
              <p>Couldn&apos;t load this file: {error}</p>
              <Button variant="outline" className="h-9 rounded-full px-4" onClick={retry}>Try again</Button>
            </div>
          ) : text === null ? <div className="file-wait"><span className="pending-dot" aria-label="Loading" /></div>
          : asCode ? <CodeText path={path} text={text} />
          : kindOf(path) === "page" ? <Page key={`${loaded!.id}-${reloads}`} chatId={chatId} incognito={incognito} path={path} id={loaded!.id} html={text} onEscape={compact ? onClose : undefined} onCode={() => setCode(true)} />
          : kindOf(path) === "drawing" ? <Drawing text={text} name={name} />
          : <div className="thin-scroll file-scroll"><div className="file-doc text-content"><MessageResponse>{text}</MessageResponse></div></div>}
      </div>
    </div>
  );
}

/** As an image: nothing in it can run or load. */
export const Drawing = ({ text, name }: { text: string; name: string }) => (
  <div className="file-drawing"><img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`} alt={name} /></div>
);

export const ShareMark = ({ on, className = "size-4" }: { on: boolean; className?: string }) => <span className="share-mark" data-on={on || undefined}><Share2Icon className={className} aria-hidden /></span>;

/** What the bar says stays while it folds away. */
export function OldBar({ file, at, deleted, busy, onLatest, onRestore }: { file: FileInfo | null; at: number; deleted: boolean; busy: boolean; onLatest: () => void; onRestore: () => Promise<void> }) {
  const [sending, setSending] = useState(false);
  const now = { text: deleted ? "This file was deleted" : `Version ${at} of ${file?.v ?? at}`, deleted };
  const showing = deleted || (!!file && at > 0 && at < file.v);
  const kept = useRef(now);
  if (showing) kept.current = now;
  const it = kept.current;
  return (
    <div className="file-bar-row">
      <span className="min-w-0 flex-1 truncate">{it.text}</span>
      <Button variant="outline" className="file-bar-button bg-transparent" disabled={busy || sending} onClick={() => { setSending(true); void onRestore().finally(() => setSending(false)); }}>{it.deleted ? "Bring back" : "Restore"}</Button>
      {!it.deleted && <Button variant="ghost" className="file-bar-button" onClick={onLatest}>Latest</Button>}
    </div>
  );
}

/** Small print beside the name in the bar: whole, or not at all. */
export const Fits = ({ title, children }: { title?: string; children: ReactNode }) => <span className="file-name-fits"><span className="file-name-path" title={title}>{children}</span></span>;

export function Tool({ label, onClick, disabled, big, children }: { label: string; onClick: () => void; disabled?: boolean; big?: boolean; children: ReactNode }) {
  const button = (
    <Button variant="ghost" size="icon-sm" className={cn("shrink-0", big ? "size-[44px]" : "size-9 text-muted-foreground hover:text-foreground")} aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </Button>
  );
  if (big) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

export function CopyTool({ text }: { text: string | null }) {
  const [state, copy] = useCopy();
  const [hover, setHover] = useState(false);
  const words = { idle: "Copy", ok: "Copied", fail: "Couldn't copy" }[state];
  const Icon = state === "ok" ? CheckIcon : CopyIcon;
  return (
    <Tooltip open={hover || state !== "idle"} onOpenChange={setHover}>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="size-9 shrink-0 text-muted-foreground hover:text-foreground" aria-label={words} disabled={text === null} onClick={() => text !== null && copy(text)}>
          <Icon className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{words}</TooltipContent>
    </Tooltip>
  );
}

const MORE_ITEM = "min-h-[44px] cursor-pointer gap-3 rounded-xl px-3 text-[15px]";
/** Says that it copied, and then the menu closes. */
function CopyItem({ label, text, onDone }: { label: string; text: string | null; onDone: () => void }) {
  const [state, copy] = useCopy();
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (state !== "ok") return;
    const t = setTimeout(() => done.current(), 700);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <DropdownMenuItem className={MORE_ITEM} disabled={text === null} onSelect={(e) => { e.preventDefault(); if (text !== null) copy(text); }}>
      {state === "ok" ? <CheckIcon /> : <CopyIcon />}{state === "ok" ? "Copied" : state === "fail" ? "Couldn't copy" : label}
    </DropdownMenuItem>
  );
}

/** The phone's menu for what doesn't fit in the bar. `path`: can be copied as well. `save`: its own way to download. */
export function More({ text, name, path, reload, share, save, items }: { text: string | null; name: string; path?: string; reload: (() => void) | null; share?: Sharing | null; save?: () => void; /** What else there is. */ items?: ReadonlyArray<{ label: string; Icon: LucideIcon; red?: boolean; onSelect: () => void }> }) {
  const [open, setOpen] = useState(false);
  const item = MORE_ITEM;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="size-[44px] shrink-0" aria-label="More"><EllipsisIcon className="size-5" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48 rounded-2xl p-1.5" onCloseAutoFocus={(e) => e.preventDefault()}>
        {reload && <DropdownMenuItem className={item} onSelect={reload}><RotateCwIcon />Start again</DropdownMenuItem>}
        <CopyItem label="Copy" text={text} onDone={() => setOpen(false)} />
        {path && <CopyItem label="Copy path" text={path} onDone={() => setOpen(false)} />}
        <DropdownMenuItem className={item} disabled={text === null} onSelect={() => (save ? save() : text !== null && void saveFile(name, text))}><DownloadIcon />Download</DropdownMenuItem>
        {share && <DropdownMenuItem className={item} disabled={share.disabled} onSelect={share.open}><ShareMark on={share.on} />{share.on ? "Shared" : "Share"}</DropdownMenuItem>}
        {items?.map(({ label, Icon, red, onSelect }) => <DropdownMenuItem key={label} className={cn(item, red && "text-destructive focus:text-destructive [&_svg]:!text-destructive")} onSelect={onSelect}><Icon />{label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ViewSwitch({ code, disabled, compact, onCode }: { code: boolean; disabled: boolean; compact: boolean; onCode: (code: boolean) => void }) {
  const parts = [{ on: !code, label: "Preview", Icon: EyeIcon, to: false }, { on: code, label: "Code", Icon: CodeXmlIcon, to: true }];
  return (
    <div role="group" aria-label="View" className="file-switch" data-code={code}>
      <span aria-hidden className="file-switch-knob" />
      {parts.map(({ on, label, Icon, to }) => {
        const button = (
          <button key={label} type="button" aria-label={label} aria-pressed={on} disabled={disabled} onClick={() => onCode(to)}>
            <Icon className="size-4" aria-hidden />
          </button>
        );
        return compact ? button : (
          <Tooltip key={label}>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent side="bottom">{label}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

export function VersionMenu({ file, at, compact, onPick }: { file: FileInfo; at: number; compact: boolean; onPick: (id: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="file-version" aria-label={`Version ${at}, choose another`}>
          {compact ? `Version ${at}` : `v${at}`}
          <ChevronDownIcon className="size-3.5" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[250px] overflow-hidden rounded-2xl p-0" onCloseAutoFocus={(e) => e.preventDefault()}>
        <ScrollFade from="from-popover" className="max-h-[min(50dvh,360px)] p-1.5">
          <div>
            {[...file.history].reverse().map((h, i) => {
              const n = file.history.length - i;
              return (
                <DropdownMenuItem key={h.id} className={cn("cursor-pointer gap-2 rounded-[10px] px-2.5", compact ? "min-h-[48px]" : "py-1.5")} onSelect={() => onPick(h.id)}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] leading-5">Version {n}{h.id === file.id && !file.deleted ? <span className="text-muted-foreground">, current</span> : null}</span>
                    <span className="block truncate text-[13px] leading-[18px] text-muted-foreground">{h.at ? separatorLabel(h.at) : "Just now"}{h.restored ? `, from version ${h.restored}` : ""}</span>
                  </span>
                  <Changes bars added={h.added} removed={h.removed} />
                  {n === at && <CheckIcon className="size-4" />}
                </DropdownMenuItem>
              );
            })}
          </div>
        </ScrollFade>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Page({ chatId, incognito, path, id, html, onEscape, onCode }: { chatId: string; incognito: boolean; path: string; id: string; html: string; onEscape?: () => void; onCode: () => void }) {
  const guard = useRunGuard(`file:${id}`, true, false);
  const [problem, setProblem] = useState<string | null>(null);
  // What the page keeps in localStorage belongs to the file, over all its versions.
  const store = pageState(chatId, path, incognito);
  if (guard.phase !== "run") {
    return (
      <div className="file-note">
        <p>{guard.phase === "stuck" ? "This page stopped responding, so it was closed." : "This page was still running when the app closed. It may have frozen it."}</p>
        <div className="flex gap-2">
          <Button variant="outline" className="h-9 rounded-full px-4" onClick={guard.again}>{guard.phase === "stuck" ? "Start again" : "Run it"}</Button>
          <Button variant="ghost" className="h-9 rounded-full px-4" onClick={onCode}>Show code</Button>
        </div>
      </div>
    );
  }
  return (
    <>
      <SandboxFrame key={guard.turn} page html={html} id={`file:${id}`} title={nameOf(path)} saved={() => store.get("page")} onSave={(d) => store.set("page", d)} onStuck={guard.stuck} onEscape={onEscape} onProblem={(m) => setProblem((first) => first ?? m)} className="file-page" />
      {problem && (
        <div className="file-problem" role="status">
          <span>{problem}</span>
          <Button variant="ghost" size="icon-sm" className="size-8 shrink-0" aria-label="Dismiss" onClick={() => setProblem(null)}><XIcon className="size-4" /></Button>
        </div>
      )}
    </>
  );
}

/** Highlighting a very long text would hold up the page. */
const MAX_COLORED = 120_000;
export const CodeText = memo(function CodeText({ path, text }: { path: string; text: string }) {
  const lang = langOf(path);
  if (!lang || text.length > MAX_COLORED) return <div className="thin-scroll file-scroll file-code" tabIndex={0}><pre className="file-plain">{text}</pre></div>;
  // A fence longer than any in the text.
  const fence = "~".repeat(Math.max(3, ...[...text.matchAll(/~{3,}/g)].map((m) => m[0].length)) + 1);
  return <div className="thin-scroll file-scroll file-code" tabIndex={0}><MessageResponse>{`${fence}${lang} noLineNumbers\n${text.replace(/\n$/, "")}\n${fence}`}</MessageResponse></div>;
});
